import { type IncomingHttpHeaders, createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { LOGINS, PIN, accessTeam, sampleQuestions, tempFolder } from '../test/kit.js';
import { ACCESS_HEADER, AccessCheck } from './access.js';
import { Door, GUEST_PAGE, UNKNOWN_LIMIT } from './door.js';
import { EventHub } from './events.js';
import { IDLE_MS, LOCK_MS, LoginsStore, MACHINE_MS } from './logins-store.js';
import { createHandler } from './server.js';
import type { Settings } from './settings.js';
import { AnswersStore } from './store.js';
import { loadWordCode } from './word-export.js';

const HOST = 'docs.example.test';
const CHECK = 'link-check.access';
const team = accessTeam();
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
	await Promise.all(closing.splice(0).map((close) => close()));
});

interface Reply {
	status: number;
	headers: IncomingHttpHeaders;
	json: () => Record<string, unknown>;
}

/** The program behind Access (`access`), or on the Mac; `at` moves its clock. */
async function portal({ access = true, logins = LOGINS } = {}) {
	const folder = tempFolder();
	const store = LoginsStore.open(folder.dir);
	store.match(logins);
	const answers = AnswersStore.open(folder.dir);
	const clock = { now: Date.parse('2026-12-25T15:00:00.000Z') };
	const now = () => new Date(clock.now);
	const settings: Settings = {
		dataDir: folder.dir,
		questionsFile: '',
		host: '127.0.0.1',
		port: 0,
		access: access ? { team: 'saha-textile', aud: 'portal-aud' } : null,
		logins: null,
		linkCheck: access ? CHECK : null,
		allowLocal: !access,
		devOrigin: null,
	};
	const check =
		settings.access === null
			? null
			: new AccessCheck(settings.access, async () => new Response(JSON.stringify(team.certs)));
	const handler = createHandler({
		settings,
		door: new Door({ settings, logins: store, access: check, now }),
		logins: store,
		questionnaire: { questions: await sampleQuestions(), store: answers },
		hub: new EventHub(),
		word: () => loadWordCode(),
		now,
		log: () => undefined,
	});
	const server = createServer((req, res) => void handler(req, res));
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
	const { port } = server.address() as AddressInfo;
	closing.push(async () => {
		server.closeAllConnections();
		await new Promise<void>((done) => server.close(() => done()));
		store.close();
		answers.close();
		folder.remove();
	});

	/** A browser: it keeps the session cookie it is given, and comes in as `visitor` through Access. */
	const browser = (visitor = 'dev@example.test', extra: Record<string, string> = {}) => {
		const jar = new Map<string, string>();
		const through = access
			? {
					host: HOST,
					'cf-connecting-ip': '203.0.113.7',
					[ACCESS_HEADER]: team.token({
						iss: 'https://saha-textile.cloudflareaccess.com',
						aud: 'portal-aud',
						exp: Date.now() / 1000 + 600,
						...(visitor.includes('@') ? { email: visitor } : { common_name: visitor }),
					}),
				}
			: { host: `127.0.0.1:${port}` };
		const send = (path: string, headers: Record<string, string> = {}, body?: unknown): Promise<Reply> =>
			new Promise((done, fail) => {
				const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
				const req = request(
					{
						host: '127.0.0.1',
						port,
						path,
						method: body === undefined ? 'GET' : 'POST',
						agent: false,
						headers: {
							...through,
							...(cookie === '' ? {} : { cookie }),
							...(body === undefined
								? {}
								: { 'content-type': 'application/json', 'x-portal-request': 'identity-loom' }),
							...extra,
							...headers,
						},
					},
					(res) => {
						let text = '';
						res.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
						res.on('end', () => {
							for (const line of res.headers['set-cookie'] ?? []) {
								const [name = '', value = ''] = line.split(';', 1).join('').split('=');
								if (value === '') jar.delete(name);
								else jar.set(name, value);
							}
							done({ status: res.statusCode ?? 0, headers: res.headers, json: () => JSON.parse(text) });
						});
					},
				);
				req.on('error', fail);
				req.end(body === undefined ? undefined : JSON.stringify(body));
			});
		return {
			jar,
			send,
			find: (id: string) => send('/__portal/find', {}, { id }),
			enter: (id: string, pin = PIN) => send('/__portal/enter', {}, { id, pin }),
			who: async () => (await send('/__portal/who')).json(),
			check: async (uri: string) => (await send('/__portal/check', { 'x-portal-uri': uri })).status,
		};
	};
	return { browser, clock, store };
}

describe('signing in', () => {
	it('finds the login, takes its PIN, and gives a cookie page scripts cannot read', async () => {
		const { browser } = await portal();
		const person = browser();
		expect(await person.who()).toEqual({ state: 'out', nobody: false });
		expect(await person.check('/')).toBe(401);
		expect((await person.find(' Dev ')).json()).toEqual({ id: 'dev', name: 'Dev Person', until: null });
		const entered = await person.enter('dev@example.test');
		expect(entered.status).toBe(200);
		expect(entered.headers['set-cookie']).toEqual([
			expect.stringMatching(/^__Host-st_portal_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Secure$/),
			'st_portal_view=; Path=/; SameSite=Lax; Secure; Max-Age=0',
		]);
		expect(await person.check('/anything/at/all.js')).toBe(204);
		expect(await person.who()).toEqual({
			state: 'open',
			login: { id: 'dev', name: 'Dev Person', role: 'developer' },
			idleLeft: IDLE_MS,
			until: null,
		});
	});

	it('uses a plain cookie on the Mac, where there is no HTTPS, and says when nobody was added yet', async () => {
		const { browser } = await portal({ access: false });
		const person = browser();
		expect((await person.enter('dev')).headers['set-cookie']?.[0]).toMatch(
			/^st_portal_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax$/,
		);
		expect(await person.check('/')).toBe(204);
		const empty = await portal({ access: false, logins: [] });
		expect(await empty.browser().who()).toEqual({ state: 'out', nobody: true });
	});

	it('refuses a wrong PIN with the tries left, then closes the login', async () => {
		const { browser, clock } = await portal();
		const person = browser();
		const wrong = await person.enter('dev', '000000');
		expect(wrong.status).toBe(401);
		expect(wrong.json()).toMatchObject({ error: 'wrong_pin', left: 4 });
		for (let i = 0; i < 3; i++) await person.enter('dev', '000000');
		const shut = await person.enter('dev', '000000');
		expect(shut.status).toBe(423);
		expect(shut.json()).toMatchObject({ error: 'locked', until: clock.now + LOCK_MS });
		expect((await person.find('dev')).json()).toMatchObject({ until: clock.now + LOCK_MS });
		clock.now += LOCK_MS;
		expect((await person.enter('dev')).status).toBe(200);
	});

	it('makes an address wait after ten unknown IDs in a minute, and nobody else', async () => {
		const { browser, clock } = await portal();
		const guesser = browser();
		for (let i = 0; i < UNKNOWN_LIMIT; i++) {
			const reply = await guesser.find(`nobody${i}`);
			expect(reply.status).toBe(404);
			expect(reply.json()).toMatchObject({ error: 'unknown' });
			clock.now += 1000;
		}
		expect((await guesser.find('dev')).json()).toMatchObject({
			error: 'slow',
			message: 'Too many tries. Wait a minute.',
		});
		expect((await guesser.enter('dev')).status).toBe(429);
		expect((await browser('dev@example.test', { 'cf-connecting-ip': '203.0.113.8' }).find('dev')).status).toBe(200);
		clock.now += 51_000;
		expect((await guesser.find('dev')).status).toBe(200);
		clock.now += 60_000;
		expect((await guesser.find('nobody')).status).toBe(404);
	});

	it('takes changes only from the portal’s own pages', async () => {
		const { browser } = await portal();
		const person = browser();
		const send = (headers: Record<string, string>) => person.send('/__portal/find', headers, { id: 'dev' });
		expect((await send({ 'x-portal-request': 'other' })).json()).toMatchObject({ error: 'header' });
		expect((await send({ origin: 'https://evil.test' })).json()).toMatchObject({ error: 'origin' });
		expect((await send({ origin: `https://${HOST}` })).status).toBe(200);
		expect((await person.send('/__portal/nothing')).status).toBe(404);
		expect((await person.send('/__portal/lock')).status).toBe(404);
	});
});

describe('behind Cloudflare Access', () => {
	it('lets an owner or a CA use their own login only, and an unlisted email a developer’s only', async () => {
		const { browser } = await portal();
		const ca = browser('CA@Example.test');
		expect((await ca.find('owner@example.test')).status).toBe(404);
		expect((await ca.enter('owner@example.test')).status).toBe(404);
		expect((await ca.enter('dev')).status).toBe(404);
		expect((await ca.enter('ca@example.test')).status).toBe(200);
		const unlisted = browser('new-address@example.test');
		expect((await unlisted.enter('ca@example.test')).status).toBe(404);
		expect((await unlisted.enter('dev')).status).toBe(200);
		expect((await browser().enter('ca@example.test')).status).toBe(200);
	});

	it('refuses a sign-in without its token, or with one that is not valid', async () => {
		const { browser } = await portal();
		expect((await browser('dev@example.test', { [ACCESS_HEADER]: '' }).find('dev')).json()).toMatchObject({
			error: 'signed_out',
		});
		expect((await browser('dev@example.test', { [ACCESS_HEADER]: 'a.b.c' }).find('dev')).json()).toMatchObject({
			error: 'sign_in_invalid',
		});
	});
});

describe('what an owner or a CA may open', () => {
	it('is the questions page and what it is made of; every other address answers 403', async () => {
		const { browser } = await portal();
		const owner = browser('owner@example.test');
		const entered = await owner.enter('owner@example.test');
		expect(entered.headers['set-cookie']?.[1]).toBe('st_portal_view=guest; Path=/; SameSite=Lax; Secure');
		for (const uri of [
			GUEST_PAGE,
			`${GUEST_PAGE}/`,
			`${GUEST_PAGE}?q=1`,
			'/assets/js/main.js',
			'/img/logo.svg',
			'/favicon.ico',
		])
			expect(await owner.check(uri)).toBe(204);
		for (const uri of [
			'/',
			'/storybook/',
			'/engineering-live-context/',
			'/guides/index.json',
			'/portal-build.json',
		])
			expect(await owner.check(uri)).toBe(403);
		for (const uri of ['/assets/../storybook/index.html', '/img/%2e%2e%2ftypedoc/index.html'])
			expect(await owner.check(uri)).toBe(403);
	});
});

describe('fifteen minutes without use', () => {
	it('locks at the picture and PIN, and the PIN opens it again', async () => {
		const { browser, clock } = await portal();
		const person = browser();
		await person.enter('dev');
		clock.now += IDLE_MS - 1000;
		expect(await person.check('/__portal/events')).toBe(204);
		expect(await person.check('/live/state')).toBe(204);
		clock.now += 1000;
		expect(await person.check('/')).toBe(401);
		expect(await person.who()).toMatchObject({ state: 'locked', login: { id: 'dev' }, idleLeft: 0 });
		expect((await person.send('/__portal/alive', {}, {})).status).toBe(401);
		expect((await person.enter('dev')).status).toBe(200);
		expect(await person.check('/')).toBe(204);
	});

	it('starts again with every page, file, and sign of use', async () => {
		const { browser, clock } = await portal();
		const person = browser();
		await person.enter('dev');
		clock.now += IDLE_MS - 1000;
		expect(await person.check('/a/page')).toBe(204);
		clock.now += IDLE_MS - 1000;
		expect((await person.send('/__portal/alive', {}, {})).status).toBe(200);
		clock.now += IDLE_MS - 1000;
		expect(await person.check('/')).toBe(204);
	});
});

describe('the lock button', () => {
	it('ends the session and takes the cookies away', async () => {
		const { browser } = await portal();
		const person = browser('owner@example.test');
		await person.enter('owner@example.test');
		const token = `${person.jar.get('__Host-st_portal_session')}`;
		const locked = await person.send('/__portal/lock', {}, {});
		expect(locked.headers['set-cookie']).toEqual([
			'__Host-st_portal_session=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0',
			'st_portal_view=; Path=/; SameSite=Lax; Secure; Max-Age=0',
		]);
		person.jar.set('__Host-st_portal_session', token);
		expect(await person.check(GUEST_PAGE)).toBe(401);
		expect((await browser().send('/__portal/lock', {}, {})).status).toBe(200);
	});
});

describe('the release check', () => {
	it('opens ten minutes for itself with its own service token, never the questionnaire', async () => {
		const { browser, clock } = await portal();
		const machine = browser(CHECK);
		expect(await machine.check('/')).toBe(401);
		expect((await machine.send('/__portal/machine', {}, {})).status).toBe(200);
		expect(await machine.check('/portal-build.json')).toBe(204);
		expect(await machine.who()).toEqual({ state: 'out', nobody: false });
		expect((await machine.send('/live/state')).status).toBe(401);
		clock.now += MACHINE_MS;
		expect(await machine.check('/')).toBe(401);
	});

	it('is refused to people, to other service tokens, and on the Mac', async () => {
		const { browser } = await portal();
		for (const visitor of ['dev@example.test', 'other-token.access'])
			expect((await browser(visitor).send('/__portal/machine', {}, {})).status).toBe(403);
		const mac = await portal({ access: false });
		expect((await mac.browser().send('/__portal/machine', {}, {})).status).toBe(403);
	});
});
