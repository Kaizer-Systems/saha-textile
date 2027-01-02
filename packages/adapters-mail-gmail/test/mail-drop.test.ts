import { generateKeyPairSync, verify } from 'node:crypto';
import { inspect } from 'node:util';

import { MailDropRefused, type ImportedMail } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GmailApiError, GmailMailDrop } from '../src/index.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const TOKEN = /oauth2\.googleapis\.com\/token/;
const IMPORT = /messages\/import/;

const mail: ImportedMail = {
	fromName: 'Rina',
	fromAddress: 'rina@x.test',
	to: 'care@shop.test',
	replyTo: 'rina@x.test',
	subject: 'Contact Us: Blouse size',
	text: 'Hello',
	messageId: '<contact_1@sahatextile.com>',
	writtenAt: '2026-11-09T10:00:00.000Z',
};

/** A drop whose Google answers each call with the next of these, the last one from then on. */
const make = (answers: { token?: Array<() => Response>; import?: Array<() => Response> } = {}) => {
	const calls: Array<{ url: string; init: RequestInit }> = [];
	let clock = Date.parse('2027-01-02T12:00:00.000Z');
	let issued = 0;
	const next = (given: Array<() => Response> | undefined, other: () => Response) =>
		given?.length ? (given.length > 1 ? given.shift()! : given[0]!)() : other();
	const drop = new GmailMailDrop({
		key: { email: 'contact@project.iam.gserviceaccount.com', keyId: 'key-1', privateKey },
		address: 'wecare@shop.test',
		now: () => clock,
		fetch: async (input, init = {}) => {
			const url = String(input);
			calls.push({ url, init });
			if (TOKEN.test(url))
				return next(answers.token, () => json({ access_token: `at-${++issued}`, expires_in: 3599 }));
			return next(answers.import, () => json({ id: 'gm-1', threadId: 't-1' }));
		},
	});
	const made = (kind: RegExp) => calls.filter(({ url }) => kind.test(url));
	return { drop, made, later: (ms: number) => void (clock += ms) };
};
const bearer = (call?: { init: RequestInit }) => (call?.init.headers as Record<string, string>).Authorization;
const refusal = (drop: GmailMailDrop) =>
	drop.place('care@shop.test', mail).then(
		() => 'placed',
		(error: unknown) => error,
	);

describe('GmailMailDrop', () => {
	afterEach(() => vi.unstubAllGlobals());

	it("asks Google with Node's own fetch and the clock of the server", async () => {
		const asked = vi.fn(async (input: unknown) =>
			TOKEN.test(String(input)) ? json({ access_token: 'at-1', expires_in: 3599 }) : json({ id: 'gm-1' }),
		);
		vi.stubGlobal('fetch', asked);
		const key = { email: 'contact@project.iam.gserviceaccount.com', keyId: 'key-1', privateKey };
		const drop = new GmailMailDrop({ key, address: 'wecare@shop.test' });
		expect(await drop.place('care@shop.test', mail)).toEqual({ id: 'gm-1' });
		expect(asked).toHaveBeenCalledTimes(2);
	});

	it('signs in for the one mailbox with the add-only right, and places the mail in its Inbox, unread', async () => {
		const { drop, made } = make();
		expect(drop.address).toBe('wecare@shop.test');
		expect(await drop.place('care@shop.test', mail)).toEqual({ id: 'gm-1' });

		const [signIn] = made(TOKEN);
		const form = new URLSearchParams(String(signIn?.init.body));
		expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
		const [head = '', claims = '', signature = ''] = (form.get('assertion') ?? '').split('.');
		const read = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
		expect(read(head)).toEqual({ alg: 'RS256', typ: 'JWT', kid: 'key-1' });
		const issuedAt = Date.parse('2027-01-02T12:00:00.000Z') / 1000;
		expect(read(claims)).toEqual({
			iss: 'contact@project.iam.gserviceaccount.com',
			sub: 'care@shop.test',
			scope: 'https://www.googleapis.com/auth/gmail.insert',
			aud: 'https://oauth2.googleapis.com/token',
			iat: issuedAt,
			exp: issuedAt + 3600,
		});
		expect(verify('sha256', Buffer.from(`${head}.${claims}`), publicKey, Buffer.from(signature, 'base64url'))).toBe(
			true,
		);
		expect(signIn?.init.signal).toBeInstanceOf(AbortSignal);

		const [placed] = made(IMPORT);
		expect(placed?.url).toBe(
			'https://gmail.googleapis.com/gmail/v1/users/me/messages/import?neverMarkSpam=true&internalDateSource=receivedTime',
		);
		expect(placed?.init.method).toBe('POST');
		expect(placed?.init.signal).toBeInstanceOf(AbortSignal);
		expect(bearer(placed)).toBe('Bearer at-1');
		const body = JSON.parse(String(placed?.init.body)) as { raw: string; labelIds: string[] };
		expect(body.labelIds).toEqual(['INBOX', 'UNREAD']);
		const message = Buffer.from(body.raw, 'base64url').toString('utf8');
		expect(message).toContain('From: "Rina" <rina@x.test>');
		expect(message).toContain('Message-ID: <contact_1@sahatextile.com>');
		expect(message).toContain('Date: Mon, 09 Nov 2026 10:00:00 GMT');
	});

	it('keeps a sign-in for its own mailbox until shortly before it ends', async () => {
		const { drop, made, later } = make();
		await drop.place('care@shop.test', mail);
		await drop.place('care@shop.test', mail);
		expect(made(TOKEN)).toHaveLength(1);
		await drop.place('orders@shop.test', mail);
		expect(made(TOKEN)).toHaveLength(2);
		later(3_599_000 - 59_000);
		await drop.place('care@shop.test', mail);
		expect(made(TOKEN)).toHaveLength(3);
		expect(made(IMPORT).map(bearer)).toEqual(['Bearer at-1', 'Bearer at-1', 'Bearer at-2', 'Bearer at-3']);
	});

	it('signs in once more when Google no longer knows the token, and is refused when it says so again', async () => {
		const once = make({ import: [() => json({}, 401), () => json({ id: 'gm-2' })] });
		expect(await once.drop.place('care@shop.test', mail)).toEqual({ id: 'gm-2' });
		expect(once.made(IMPORT).map(bearer)).toEqual(['Bearer at-1', 'Bearer at-2']);

		const twice = make({ import: [() => json({}, 401)] });
		expect(await refusal(twice.drop)).toMatchObject({ name: 'MailDropRefused', reason: '401' });
		expect(twice.made(IMPORT)).toHaveLength(2);
	});

	it("says a refused sign-in or right with Google's short word alone", async () => {
		const reason = async (answers: Parameters<typeof make>[0]) => {
			const error = await refusal(make(answers).drop);
			expect(error).toBeInstanceOf(MailDropRefused);
			return (error as MailDropRefused).reason;
		};
		const refusedWith = {
			error: 'unauthorized_client',
			error_description: 'Client is unauthorized for care@shop.test',
		};
		expect(await reason({ token: [() => json(refusedWith, 401)] })).toBe('unauthorized_client');
		expect(await reason({ token: [() => json({ error: 'a sentence with care@shop.test' }, 400)] })).toBe('400');
		expect(await reason({ token: [() => new Response('<html>', { status: 403 })] })).toBe('403');
		const api = (word: string) => json({ error: { code: 403, errors: [{ reason: word, message: 'x' }] } }, 403);
		expect(await reason({ import: [() => api('accessNotConfigured')] })).toBe('accessNotConfigured');
	});

	it('is not sure, and says only the status, when Google is busy or out of order', async () => {
		const status = async (answers: Parameters<typeof make>[0]) => {
			const error = await refusal(make(answers).drop);
			expect(error).toBeInstanceOf(GmailApiError);
			return (error as GmailApiError).status;
		};
		expect(await status({ token: [() => json({}, 503)] })).toBe(503);
		expect(await status({ token: [() => json({}, 429)] })).toBe(429);
		expect(await status({ import: [() => json({}, 500)] })).toBe(500);
		expect(await status({ import: [() => json({}, 429)] })).toBe(429);
		const busy = { error: { errors: [{ reason: 'userRateLimitExceeded' }] } };
		expect(await status({ import: [() => json(busy, 403)] })).toBe(403);
	});

	it('never fails once Gmail has taken the mail, whatever its answer says', async () => {
		expect(await make({ import: [() => new Response('odd')] }).drop.place('care@shop.test', mail)).toEqual({
			id: null,
		});
		expect(await make({ import: [() => json({})] }).drop.place('care@shop.test', mail)).toEqual({ id: null });
	});

	it('shows no key when it is printed', () => {
		const printed = inspect(make().drop, { depth: 10 }) + JSON.stringify(make().drop);
		expect(printed).not.toContain('PRIVATE KEY');
		expect(printed).toContain('PrivateKeyObject');
	});
});
