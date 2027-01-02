import { createPrivateKey } from 'node:crypto';

import { GmailMailbox, GmailMailDrop } from '@saha-textile/adapters-mail-gmail';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
	installGatewayRedirect,
	mailSettingsFor,
	startGatewaySimulator,
	TEST_CONTACT_ADDRESS,
	type RunningSimulator,
} from '../src/index.ts';
import { control } from './support.ts';

/** The real Gmail adapter with the test API's settings, as one API copy has it, reaching the simulator only. */
const newCopy = () => {
	const env = mailSettingsFor('https://localhost:4000', 'https://localhost:4300');
	return new GmailMailbox({
		clientId: env['GOOGLE_MAIL_CLIENT_ID'] as string,
		clientSecret: env['GOOGLE_MAIL_CLIENT_SECRET'] as string,
		redirectUri: env['GOOGLE_MAIL_REDIRECT_URI'] as string,
		domain: env['MAILBOX_DOMAIN'] as string,
	});
};
const ADDRESS = 'contact@saha-textile.test';
const mail = (messageId: string) => ({
	fromName: 'Rina Sen',
	fromAddress: 'rina@example.test',
	to: ADDRESS,
	replyTo: 'rina@example.test',
	subject: 'Contact Us: a saree',
	text: 'Is the blue one in stock?',
	messageId,
	writtenAt: '2026-11-09T10:00:00.000Z',
});
/** The real add-only adapter with the test API's settings. */
const newDrop = () => {
	const env = mailSettingsFor('https://localhost:4000', 'https://localhost:4300');
	const file = JSON.parse(Buffer.from(env['GOOGLE_CONTACT_MAIL_KEY'] as string, 'base64').toString('utf8'));
	return new GmailMailDrop({
		key: {
			email: file.client_email,
			keyId: file.private_key_id,
			privateKey: createPrivateKey(file.private_key as string),
		},
		address: env['CONTACT_MAIL_ADDRESS'] as string,
	});
};

describe('the stand-in Gmail', () => {
	let simulator: RunningSimulator;
	let uninstall = () => {};
	beforeEach(async () => {
		simulator = await startGatewaySimulator({ port: 0 });
		uninstall = installGatewayRedirect(simulator.address).uninstall;
	});
	afterEach(async () => {
		uninstall();
		await simulator.close();
	});

	it('signs a mailbox in for the real adapter, with its address and its main sending address', async () => {
		const gmail = newCopy();
		const grant = await gmail.completeSignIn(ADDRESS);
		expect(grant).toMatchObject({ address: ADDRESS, refreshToken: `refresh:${ADDRESS}` });
		expect(await gmail.listSendAs(grant)).toEqual([
			{ address: ADDRESS, displayName: '', signature: '', isPrimary: true },
		]);
		await expect(gmail.completeSignIn('someone@example.test')).rejects.toMatchObject({ status: 403 });
		await expect(gmail.revoke(grant)).resolves.toBeUndefined();
	});

	it('places a message each time it is asked, and finds it from another copy by its Message-ID', async () => {
		const [one, two] = [newCopy(), newCopy()];
		const { refreshToken } = await one.completeSignIn(ADDRESS);
		const credentials = { address: ADDRESS, refreshToken };
		expect(await two.findByMessageId(credentials, '<contact_1@sahatextile.com>')).toBeNull();
		const first = await one.importMessage(credentials, mail('<contact_1@sahatextile.com>'));
		expect(await two.findByMessageId(credentials, '<contact_1@sahatextile.com>')).toEqual({
			id: first.id,
			threadId: first.id,
		});
		// As Gmail does, a second import of the same Message-ID is a second message: what a race must never cause.
		const again = await two.importMessage(credentials, mail('<contact_1@sahatextile.com>'));
		expect(again.id).not.toBe(first.id);
		expect(simulator.store.state.mail.map(({ mailbox, messageId }) => [mailbox, messageId])).toEqual([
			[ADDRESS, '<contact_1@sahatextile.com>'],
			[ADDRESS, '<contact_1@sahatextile.com>'],
		]);
		const { body } = await control(simulator, '/simulator/state', undefined, 'GET');
		expect(body['mail']).toHaveLength(2);
		const log = simulator.store.state.log.filter((entry) => entry.gateway === 'gmail');
		expect(log.map((entry) => entry.operation)).toEqual(['importMessage', 'importMessage']);
	});

	it('lets the add-only key place mail in any mailbox, and nothing else', async () => {
		const drop = newDrop();
		expect(drop.address).toBe(TEST_CONTACT_ADDRESS);
		const { id } = await drop.place(ADDRESS, mail('<contact_4@sahatextile.com>'));
		await drop.place(drop.address, mail('<contact_5@sahatextile.com>'));
		expect(simulator.store.state.mail.map((row) => [row.mailbox, row.messageId])).toEqual([
			[ADDRESS, '<contact_4@sahatextile.com>'],
			[TEST_CONTACT_ADDRESS, '<contact_5@sahatextile.com>'],
		]);
		expect(simulator.store.state.mail[0]?.id).toBe(id);
		const look = await fetch(`${simulator.address}/gmail/v1/users/me/messages`, {
			headers: { authorization: `Bearer add-only:${ADDRESS}` },
		});
		expect(look.status).toBe(403);
		// A request for any other right, or none at all, is refused.
		const signIn = (assertion: string) =>
			fetch(`${simulator.address}/token`, {
				method: 'POST',
				body: new URLSearchParams({
					grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
					...(assertion ? { assertion } : {}),
				}),
			});
		const claims = (value: object) => `h.${Buffer.from(JSON.stringify(value)).toString('base64url')}.s`;
		for (const assertion of ['', 'h', claims({ iss: 'a', sub: ADDRESS, scope: 'https://mail.google.com/' })])
			expect(await (await signIn(assertion)).json()).toEqual({ error: 'unauthorized_client' });
	});

	it('loses an answer after placing the message, or refuses the call, when a test asks for it', async () => {
		const gmail = newCopy();
		const { refreshToken } = await gmail.completeSignIn(ADDRESS);
		const credentials = { address: ADDRESS, refreshToken };
		const fault = (body: Record<string, unknown>) =>
			control(simulator, '/simulator/faults', { gateway: 'gmail', operation: 'importMessage', ...body });
		expect((await fault({ loseAnswer: true, delayMs: 5 })).status).toBe(201);
		await expect(gmail.importMessage(credentials, mail('<contact_2@sahatextile.com>'))).rejects.toMatchObject({
			status: 502,
		});
		expect(simulator.store.state.mail).toHaveLength(1);
		await fault({ status: 503 });
		await expect(gmail.importMessage(credentials, mail('<contact_3@sahatextile.com>'))).rejects.toMatchObject({
			status: 503,
		});
		expect(simulator.store.state.mail).toHaveLength(1);
		expect((await fault({ operation: 'refund' })).body['error']).toContain('operation must be * or one of token');
	});

	it('refuses what Google refuses: no token, an unknown grant, an import without a message', async () => {
		const call = (path: string, init: RequestInit = {}) => fetch(`${simulator.address}${path}`, init);
		const token = (body: string) => call('/token', { method: 'POST', body });
		expect((await token('grant_type=refresh_token')).status).toBe(400);
		expect((await token('grant_type=refresh_token&refresh_token=other')).status).toBe(400);
		expect((await call('/gmail/v1/users/me/profile')).status).toBe(401);
		const headers = { authorization: `Bearer access:${ADDRESS}` };
		const importOf = (body: string) =>
			call('/gmail/v1/users/me/messages/import', { method: 'POST', headers, body });
		expect((await importOf('{}')).status).toBe(400);
		expect((await importOf('[]')).status).toBe(400);
		// A message without a Message-ID is placed too; a list without a search finds nothing.
		const raw = Buffer.from('Subject: hello\r\n\r\nhi').toString('base64url');
		expect((await importOf(JSON.stringify({ raw }))).status).toBe(200);
		expect(simulator.store.state.mail[0]?.messageId).toBe('');
		const list = await call('/gmail/v1/users/me/messages', { headers });
		expect(await list.json()).toEqual({ messages: [] });
		expect((await call('/gmail/v1/users/me/labels', { headers })).status).toBe(404);
	});
});
