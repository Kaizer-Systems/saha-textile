import { type IncomingHttpHeaders, type ServerResponse, createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { LOGINS, PIN, accessTeam, emptyContent, sampleBoxes, sampleQuestions, tempFolder } from '../test/kit.js';
import { ACCESS_HEADER, AccessCheck } from './access.js';
import { Door } from './door.js';
import { EventHub } from './events.js';
import { BODY_LIMIT } from './http.js';
import { LoginsStore } from './logins-store.js';
import { type QuestionsFile } from './questions.js';
import { IMPORT_LIMIT, createHandler } from './server.js';
import type { Settings } from './settings.js';
import { AnswersStore } from './store.js';
import { type WordAnswer, type WordCode, type WordQuestionnaire, loadWordCode } from './word-export.js';

const NOW = new Date('2026-12-23T08:00:00.000Z');
const DEV_ORIGIN = 'http://localhost:3215';
const TUNNEL_HOST = 'docs.example.test';
const team = accessTeam();

interface Reply {
	status: number;
	headers: IncomingHttpHeaders;
	text: string;
	json: () => Record<string, unknown>;
}

interface App {
	port: number;
	store: AnswersStore;
	logins: LoginsStore;
	/** Each made-up login's open session, as its browser's cookie. */
	cookies: Map<string, string>;
	questions: QuestionsFile;
	logs: string[];
	close: () => Promise<void>;
}

const running: App[] = [];
afterEach(async () => {
	await Promise.all(running.splice(0).map((app) => app.close()));
});

/** The program on a free port: this computer is the developer; the tunnel brings the owner and the CA, signed in. */
async function app(
	over: {
		settings?: Partial<Settings>;
		word?: () => Promise<WordCode>;
		hub?: EventHub;
		closed?: boolean;
	} = {},
): Promise<App> {
	const folder = tempFolder();
	const store = AnswersStore.open(join(folder.dir, 'data'));
	const logins = LoginsStore.open(join(folder.dir, 'data'));
	logins.match(LOGINS);
	const questions = await sampleQuestions();
	const logs: string[] = [];
	const settings: Settings = {
		dataDir: folder.dir,
		questionsFile: '',
		host: '127.0.0.1',
		port: 0,
		access: { team: 'saha-textile', aud: 'portal-aud' },
		logins: null,
		linkCheck: null,
		allowLocal: true,
		devOrigin: DEV_ORIGIN,
		...over.settings,
	};
	const hub = over.hub ?? new EventHub(20);
	const access =
		settings.access === null
			? null
			: new AccessCheck(settings.access, async () => new Response(JSON.stringify(team.certs)));
	const door = new Door({ settings, logins, access, now: () => NOW });
	const cookies = new Map<string, string>();
	for (const { id, role } of LOGINS) {
		const entered = logins.enter(id, PIN, NOW.getTime(), null);
		if (entered.kind === 'open') cookies.set(role, `theme=dark; ${door.cookie}=${entered.token}`);
	}
	const handler = createHandler({
		settings,
		door,
		logins,
		questionnaire: over.closed === true ? null : { questions, store },
		hub,
		word: over.word ?? (() => loadWordCode()),
		now: () => NOW,
		log: (line) => logs.push(line),
	});
	const server = createServer((req, res) => void handler(req, res));
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
	const made: App = {
		port: (server.address() as AddressInfo).port,
		store,
		logins,
		cookies,
		questions,
		logs,
		close: async () => {
			hub.closeAll();
			server.closeAllConnections();
			await new Promise<void>((done) => server.close(() => done()));
			store.close();
			logins.close();
			folder.remove();
		},
	};
	running.push(made);
	return made;
}

/** The headers as a browser sends them: `cookie: 'owner'` stands for the owner's open session in this app. */
function sent(target: App, headers: Record<string, string>): Record<string, string> {
	const session = target.cookies.get(`${headers['cookie']}`);
	return { host: `127.0.0.1:${target.port}`, ...headers, ...(session === undefined ? {} : { cookie: session }) };
}

/** A request to the app, with any Host and headers. */
function call(
	target: App,
	path: string,
	options: { method?: string; headers?: Record<string, string>; body?: string | Buffer[] } = {},
): Promise<Reply> {
	return new Promise((done, fail) => {
		const req = request(
			{
				host: '127.0.0.1',
				port: target.port,
				path,
				method: options.method ?? 'GET',
				headers: sent(target, options.headers ?? {}),
				agent: false,
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on('data', (chunk: Buffer) => chunks.push(chunk));
				res.on('end', () => {
					const text = Buffer.concat(chunks).toString('utf8');
					done({ status: res.statusCode ?? 0, headers: res.headers, text, json: () => JSON.parse(text) });
				});
			},
		);
		req.on('error', fail);
		if (Array.isArray(options.body)) for (const chunk of options.body) req.write(chunk);
		else if (options.body !== undefined) req.write(options.body);
		req.end();
	});
}

const POST_HEADERS = { 'content-type': 'application/json', 'x-portal-answers': '1' };

/** A POST as the page sends it, from this computer (the developer) unless `headers` say otherwise. */
function post(target: App, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Reply> {
	return call(target, path, { method: 'POST', headers: { ...POST_HEADERS, ...headers }, body: JSON.stringify(body) });
}

/** The headers of a request through the tunnel, signed in through Access as `email`. */
function tunnel(email: string): Record<string, string> {
	const token = team.token({
		iss: 'https://saha-textile.cloudflareaccess.com',
		aud: 'portal-aud',
		exp: Date.now() / 1000 + 600,
		email,
	});
	return { host: TUNNEL_HOST, 'cf-ray': 'ray', [ACCESS_HEADER]: token, origin: `https://${TUNNEL_HOST}` };
}
const AS_OWNER = { ...tunnel('Owner@Example.test'), cookie: 'owner' };
const AS_CA = { ...tunnel('ca@example.test'), cookie: 'ca' };

function hashOf(target: App, qkey: string): string {
	const question = target.questions.questions[qkey];
	if (question === undefined) throw new Error(`no ${qkey}`);
	return question.hash;
}

function answerBody(target: App, qkey: string, over: Record<string, unknown> = {}) {
	return {
		qkey,
		baseRev: null,
		ticked: [],
		note: '',
		status: null,
		statusNote: '',
		cells: {},
		qhash: hashOf(target, qkey),
		...over,
	};
}

/** An open event stream: every event and comment line it has received so far. */
function stream(target: App, headers: Record<string, string> = {}) {
	const events: { event: string; data: unknown }[] = [];
	const lines: string[] = [];
	let buffer = '';
	let over = false;
	const req = request({
		host: '127.0.0.1',
		port: target.port,
		path: '/live/events',
		headers: sent(target, headers),
		agent: false,
	});
	const opened = new Promise<IncomingHttpHeaders>((done) => {
		req.on('response', (res) => {
			res.on('data', (chunk: Buffer) => {
				buffer += chunk.toString('utf8');
				let end = buffer.indexOf('\n\n');
				while (end >= 0) {
					const block = buffer.slice(0, end);
					buffer = buffer.slice(end + 2);
					lines.push(block);
					const event = /^event: (.*)$/m.exec(block)?.[1];
					const data = /^data: (.*)$/m.exec(block)?.[1];
					if (event !== undefined && data !== undefined) events.push({ event, data: JSON.parse(data) });
					end = buffer.indexOf('\n\n');
				}
			});
			res.on('end', () => {
				over = true;
			});
			done(res.headers);
		});
	});
	req.on('error', () => undefined);
	req.end();
	return {
		ended: () => over,
		events,
		lines,
		opened,
		close: () => req.destroy(),
		/** Waits until an event or line matches. */
		until: async (check: () => boolean) => {
			for (let tries = 0; tries < 200 && !check(); tries++) await new Promise((done) => setTimeout(done, 5));
			expect(check()).toBe(true);
		},
	};
}

describe('who may ask', () => {
	it('answers the health check to anyone, never cached', async () => {
		const target = await app();
		const health = await call(target, '/live/health', { headers: { host: TUNNEL_HOST } });
		expect(health.status).toBe(200);
		expect(health.text).toBe('ok');
		expect(health.headers['cache-control']).toBe('no-store');
	});

	it('takes the portal’s sign-in, behind Access or on this computer, and this computer itself as the developer', async () => {
		const target = await app();
		const me = async (headers: Record<string, string> = {}) => (await call(target, '/live/me', { headers })).json();
		expect(await me()).toEqual({ role: 'developer', label: 'the developer', who: '' });
		const signedIn = { role: 'developer', label: 'the developer', who: 'dev' };
		expect(await me({ ...tunnel('dev@example.test'), cookie: 'developer' })).toEqual(signedIn);
		const mac = await app({ settings: { access: null } });
		expect((await call(mac, '/live/me', { headers: { cookie: 'developer' } })).json()).toEqual(signedIn);
		expect(await me(AS_OWNER)).toEqual({ role: 'owner', label: 'the owner', who: 'owner@example.test' });
		expect(await me(AS_CA)).toEqual({ role: 'ca', label: 'the CA', who: 'ca@example.test' });
	});

	it('refuses no sign-in, a sign-in that is not valid, and a session behind someone else’s Access sign-in', async () => {
		const target = await app();
		const signedOut = await call(target, '/live/me', { headers: { host: TUNNEL_HOST } });
		expect(signedOut.status).toBe(401);
		expect(signedOut.json()).toMatchObject({ error: 'signed_out' });
		const forged = await call(target, '/live/me', { headers: { ...AS_OWNER, [ACCESS_HEADER]: 'a.b.c' } });
		expect(forged.status).toBe(401);
		expect(forged.json()).toMatchObject({ error: 'sign_in_invalid' });
		const noSession = await call(target, '/live/me', { headers: tunnel('owner@example.test') });
		expect(noSession.status).toBe(401);
		const swapped = await call(target, '/live/me', { headers: { ...AS_CA, cookie: 'owner' } });
		expect(swapped.status).toBe(401);
		const stranger = await call(target, '/live/me', {
			headers: { ...tunnel('stranger@example.test'), cookie: 'owner' },
		});
		expect(stranger.json()).toMatchObject({ error: 'signed_out' });
		expect(stranger.text).not.toMatch(/stranger/);
	});

	it('refuses everyone but the health check with Access off and this computer not allowed', async () => {
		const target = await app({ settings: { access: null, allowLocal: false } });
		expect((await call(target, '/live/me')).status).toBe(401);
		expect((await call(target, '/live/health')).status).toBe(200);
	});

	it('keeps the sign-in working while the questionnaire is closed, and says so', async () => {
		const target = await app({ closed: true });
		expect((await call(target, '/live/health')).status).toBe(200);
		expect((await call(target, '/__portal/who', { headers: { cookie: 'developer' } })).json()).toMatchObject({
			state: 'open',
		});
		const closed = await call(target, '/live/state');
		expect(closed.status).toBe(503);
		expect(closed.json()).toMatchObject({ error: 'closed' });
	});

	it('answers an unknown address and a wrong method', async () => {
		const target = await app();
		expect((await call(target, '/live/nothing')).json()).toMatchObject({ error: 'not_found' });
		const wrong = await call(target, '/live/me', { method: 'DELETE' });
		expect(wrong.status).toBe(405);
		expect((await call(target, '/live/answers')).status).toBe(405);
	});

	it('gives the portal’s dev server CORS, preflight included, and nobody else', async () => {
		const target = await app();
		const preflight = await call(target, '/live/answers', { method: 'OPTIONS', headers: { origin: DEV_ORIGIN } });
		expect(preflight.status).toBe(204);
		expect(preflight.headers['access-control-allow-origin']).toBe(DEV_ORIGIN);
		expect(preflight.headers['access-control-allow-headers']).toBe('content-type, x-portal-answers');
		const other = await call(target, '/live/answers', {
			method: 'OPTIONS',
			headers: { origin: 'https://evil.test' },
		});
		expect(other.status).toBe(403);
		expect(other.headers['access-control-allow-origin']).toBeUndefined();
		const me = await call(target, '/live/me', { headers: { origin: DEV_ORIGIN } });
		expect(me.headers['access-control-allow-origin']).toBe(DEV_ORIGIN);
		expect(me.headers.vary).toBe('Origin');
	});
});

describe('what a change must carry', () => {
	it('refuses a body that is not JSON, the missing header, another site, and anything over 64 KB', async () => {
		const target = await app();
		const body = JSON.stringify(answerBody(target, 'r2:A1.1'));
		const send = (headers: Record<string, string>, payload: string | Buffer[] = body) =>
			call(target, '/live/answers', { method: 'POST', headers, body: payload });
		expect((await send({ 'x-portal-answers': '1' })).json()).toMatchObject({ error: 'content_type' });
		expect((await send({ 'content-type': 'text/plain', 'x-portal-answers': '1' })).status).toBe(415);
		expect((await send({ 'content-type': 'application/json' })).json()).toMatchObject({ error: 'header' });
		expect((await send({ ...POST_HEADERS, origin: 'https://evil.test' })).json()).toMatchObject({
			error: 'origin',
		});
		expect((await send({ ...POST_HEADERS, origin: 'null' })).status).toBe(403);
		const big = Array.from({ length: 20 }, () => Buffer.alloc(BODY_LIMIT / 10, 32));
		expect((await send(POST_HEADERS, big)).json()).toMatchObject({ error: 'too_large' });
		expect((await send(POST_HEADERS, '{not json')).json()).toMatchObject({ error: 'bad_json' });
		const invalid = await send(POST_HEADERS, JSON.stringify({ qkey: 'r2:A1.1' }));
		expect(invalid.status).toBe(400);
		expect(invalid.json()).toMatchObject({ error: 'invalid' });
		const fine = await send({
			'content-type': 'Application/JSON; charset=utf-8',
			'x-portal-answers': '1',
			origin: `http://127.0.0.1:${target.port}`,
		});
		expect(fine.status).toBe(200);
		expect(
			(await post(target, '/live/answers', answerBody(target, 'r2:A1.2'), { origin: DEV_ORIGIN })).status,
		).toBe(200);
	});
});

describe('answers', () => {
	it('saves an answer, pushes it live, and refuses a stale revision with the current answer', async () => {
		const target = await app();
		const live = stream(target, AS_CA);
		await live.opened;
		const saved = await post(
			target,
			'/live/answers',
			answerBody(target, 'r2:A1.1', { ticked: ['b'], note: 'Gift cards', status: 'final' }),
			AS_OWNER,
		);
		expect(saved.status).toBe(200);
		expect(saved.json()).toMatchObject({
			answer: { qkey: 'r2:A1.1', rev: 1, by: 'owner', who: 'owner@example.test', from: null },
		});
		await live.until(() => live.events.some((event) => event.event === 'answer'));
		expect(live.events.find((event) => event.event === 'answer')?.data).toMatchObject({
			seq: 1,
			answer: { rev: 1 },
		});
		const stale = await post(target, '/live/answers', answerBody(target, 'r2:A1.1', { ticked: ['a'] }), AS_CA);
		expect(stale.status).toBe(409);
		expect(stale.json()).toMatchObject({ error: 'conflict', current: { rev: 1, ticked: ['b'] } });
		const state = (await call(target, '/live/state', { headers: AS_CA })).json();
		expect(state).toMatchObject({
			seq: 1,
			answers: { 'r2:A1.1': { rev: 1, by: 'owner' } },
			history: { 'r2:A1.1': 1 },
			comments: {},
			rewritten: [],
			here: ['ca'],
		});
		live.close();
	});

	it('refuses an unknown question, a choice it does not offer, a cell it lacks, and reworded words', async () => {
		const target = await app();
		const refuse = async (body: unknown) => (await post(target, '/live/answers', body)).json();
		expect(await refuse(answerBody(target, 'r2:A1.1', { qkey: 'r2:Z9' }))).toMatchObject({ error: 'no_question' });
		expect(await refuse(answerBody(target, 'r2:A1.2', { ticked: ['ia', 'ib'] }))).toMatchObject({
			error: 'invalid',
			message: 'only one option may be ticked in part (i)',
		});
		expect(await refuse(answerBody(target, 'r2:B1.1', { cells: { t5r5c5: 'x' } }))).toMatchObject({
			error: 'invalid',
		});
		expect(await refuse(answerBody(target, 'r2:A1.1', { qhash: 'older-words' }))).toMatchObject({
			error: 'reworded',
		});
		expect(target.store.seq()).toBe(0);
	});

	it('undoes the person’s own last save only', async () => {
		const target = await app();
		await post(target, '/live/answers', answerBody(target, 'r2:A1.1', { ticked: ['a'] }), AS_OWNER);
		expect((await post(target, '/live/answers/undo', { qkey: 'r2:A1.1', rev: 1 }, AS_CA)).json()).toMatchObject({
			error: 'not_undoable',
		});
		expect((await post(target, '/live/answers/undo', { qkey: 'r2:A1.1', rev: 4 }, AS_OWNER)).json()).toMatchObject({
			error: 'conflict',
			current: { rev: 1 },
		});
		expect((await post(target, '/live/answers/undo', { qkey: 'r2:Z9', rev: 1 }, AS_OWNER)).status).toBe(404);
		const undone = await post(target, '/live/answers/undo', { qkey: 'r2:A1.1', rev: 1 }, AS_OWNER);
		expect(undone.json()).toMatchObject({ answer: { rev: 2, ticked: [], qhash: hashOf(target, 'r2:A1.1') } });
		const history = (await call(target, '/live/history?qkey=r2:A1.1')).json();
		expect(history).toMatchObject([
			{ rev: 2, action: 'undo', by: 'owner', who: 'owner@example.test', at: NOW.toISOString() },
			{ rev: 1, action: 'save', by: 'owner', who: 'owner@example.test', at: NOW.toISOString() },
		]);
		expect((await call(target, '/live/history')).status).toBe(404);
		expect((await call(target, '/live/history?qkey=r2:Z9')).json()).toMatchObject({ error: 'no_question' });
	});
});

describe('comments', () => {
	it('adds comments and replies, resolves them once, and pushes the counts live', async () => {
		const target = await app();
		const live = stream(target);
		await live.opened;
		const added = await post(target, '/live/comments', { qkey: 'r2:A1.1', text: '  Why (b)?  ' }, AS_CA);
		expect(added.json()).toMatchObject({ comment: { id: 1, replyTo: null, text: 'Why (b)?', by: 'ca' } });
		const reply = await post(
			target,
			'/live/comments',
			{ qkey: 'r2:A1.1', text: 'Gift cards.', replyTo: 1 },
			AS_OWNER,
		);
		expect(reply.json()).toMatchObject({ comment: { id: 2, replyTo: 1 } });
		expect((await post(target, '/live/comments', { qkey: 'r2:B1.1', text: 'x', replyTo: 1 })).json()).toMatchObject(
			{
				error: 'no_comment',
			},
		);
		expect((await post(target, '/live/comments', { qkey: 'r2:Z9', text: 'x' })).status).toBe(404);
		expect((await post(target, '/live/comments', { qkey: 'r2:A1.1', text: '   ' })).status).toBe(400);
		const resolved = await post(target, '/live/comments/resolve', { id: 1 });
		expect(resolved.json()).toMatchObject({
			comment: { id: 1, resolved: { by: 'developer', who: '', at: NOW.toISOString() } },
		});
		await live.until(() => live.events.filter((event) => event.event === 'comment').length === 3);
		expect(live.events.filter((event) => event.event === 'comment').map((event) => event.data)).toEqual([
			{ seq: 1, qkey: 'r2:A1.1', counts: { total: 1, open: 1 } },
			{ seq: 2, qkey: 'r2:A1.1', counts: { total: 2, open: 2 } },
			{ seq: 3, qkey: 'r2:A1.1', counts: { total: 2, open: 1 } },
		]);
		expect((await post(target, '/live/comments/resolve', { id: 1 }, AS_OWNER)).json()).toMatchObject({
			comment: { resolved: { by: 'developer' } },
		});
		expect((await post(target, '/live/comments/resolve', { id: 9 })).json()).toMatchObject({ error: 'no_comment' });
		const comments = (await call(target, '/live/comments?qkey=r2:A1.1', { headers: AS_CA })).json();
		expect(comments).toMatchObject([{ id: 1 }, { id: 2 }]);
		expect((await call(target, '/live/comments')).status).toBe(404);
		expect(live.events.filter((event) => event.event === 'comment')).toHaveLength(3);
		live.close();
	});
});

describe('the live stream', () => {
	it('tells everyone who is here as people come and go, and keeps the stream open with comment lines', async () => {
		const target = await app();
		const developer = stream(target);
		const headers = await developer.opened;
		expect(headers['content-type']).toBe('text/event-stream; charset=utf-8');
		expect(headers['cache-control']).toBe('no-store');
		const owner = stream(target, AS_OWNER);
		await owner.opened;
		await developer.until(() =>
			developer.events.some((event) => JSON.stringify(event.data) === '{"here":["developer","owner"]}'),
		);
		owner.close();
		await developer.until(
			() =>
				JSON.stringify(developer.events.filter((event) => event.event === 'here').at(-1)?.data) ===
				'{"here":["developer"]}',
		);
		await developer.until(() => developer.lines.includes(': ping'));
		developer.close();
	});
});

describe('a stream whose sign-in ends', () => {
	it('is ended at the next ping', async () => {
		const target = await app();
		const live = stream(target, AS_CA);
		await live.opened;
		await live.until(() => live.lines.includes(': ping'));
		target.logins.end(`${target.cookies.get('ca')?.split('=').at(-1)}`);
		await live.until(() => live.ended());
	});
});

describe('downloads', () => {
	it('gives the developer every round’s answers, history and comments as JSON, and nobody else', async () => {
		const target = await app();
		await post(target, '/live/answers', answerBody(target, 'r2:A1.1', { ticked: ['b'] }), AS_OWNER);
		await post(target, '/live/answers', answerBody(target, 'r4:W1.4', { ticked: ['a'] }), AS_CA);
		await post(target, '/live/comments', { qkey: 'r4:W1.4', text: 'Agreed.' }, AS_OWNER);
		expect((await call(target, '/live/download.json', { headers: AS_OWNER })).json()).toMatchObject({
			error: 'developer_only',
		});
		const file = await call(target, '/live/download.json');
		expect(file.headers['content-disposition']).toBe(
			'attachment; filename="saha-textile-ca-answers-2026-12-23.json"',
		);
		const body = file.json();
		expect(body).toMatchObject({ exportedAt: NOW.toISOString(), seq: 3 });
		expect(body['rounds']).toMatchObject([
			{ key: 'r2', answers: { 'r2:A1.1': { by: 'owner' } }, history: { 'r2:A1.1': [{ rev: 1 }] }, comments: {} },
			{ key: 'r4', answers: { 'r4:W1.4': { by: 'ca' } }, comments: { 'r4:W1.4': [{ text: 'Agreed.' }] } },
		]);
		expect(file.text).not.toMatch(/by_email|"email"/);
	});

	it('gives the developer a round’s Word form with its answers filled in', async () => {
		const target = await app();
		await post(target, '/live/answers', answerBody(target, 'r2:B1.1', { cells: { t0r0c1: '5007' } }), AS_OWNER);
		expect((await call(target, '/live/download.docx?round=r2', { headers: AS_CA })).status).toBe(403);
		expect((await call(target, '/live/download.docx?round=r9')).json()).toMatchObject({
			error: 'invalid',
			message: 'round is one of r2, r4.',
		});
		const file = await call(target, '/live/download.docx?round=r2');
		expect(file.status).toBe(200);
		expect(file.headers['content-type']).toBe(
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		);
		expect(file.headers['content-disposition']).toBe(
			'attachment; filename="saha-textile-ca-answers-r2-2026-12-23.docx"',
		);
		expect(file.text.startsWith('PK')).toBe(true);
	});

	it('takes answers to a follow-up box, and prints the boxes after their questions in the Word form', async () => {
		const printed: { questionnaire: WordQuestionnaire; answers: Record<string, WordAnswer> }[] = [];
		const word = async (): Promise<WordCode> => ({
			buildWord: (questionnaire, { answers }) => {
				printed.push({ questionnaire, answers });
				return new Uint8Array();
			},
		});
		const target = await app({ word });
		const [, box] = await sampleBoxes();
		if (box === undefined) throw new Error('no sample box');
		const body = { ...emptyContent(box.hash), qkey: box.key, baseRev: null, ticked: ['b'], note: 'By hand.' };
		expect((await post(target, '/live/answers', body, AS_CA)).json()).toMatchObject({ error: 'no_question' });
		target.store.setBoxes([box], NOW.toISOString());
		expect((await call(target, '/live/state', { headers: AS_CA })).json()).toMatchObject({ boxes: [box] });
		expect((await post(target, '/live/answers', body, AS_CA)).status).toBe(200);
		expect((await call(target, '/live/download.docx?round=r2')).status).toBe(200);
		const [form] = printed;
		expect(form?.questionnaire.sections[1]?.items).toMatchObject([
			{ kind: 'question', id: 'B1.1' },
			{ kind: 'question', id: 'Follow-up to B1.1', text: 'Which codes?' },
			{ kind: 'question', id: 'B6.4' },
		]);
		expect(form?.answers['Follow-up to B1.1']).toMatchObject({ ticked: ['b'], note: 'By hand.' });
	});
});

describe('moving answers to the server', () => {
	/** The Mac's answers, as its JSON download. */
	async function macDownload(): Promise<Record<string, unknown>> {
		const mac = await app();
		await post(mac, '/live/answers', answerBody(mac, 'r2:A1.1', { ticked: ['b'] }), AS_OWNER);
		await post(mac, '/live/answers', answerBody(mac, 'r2:A1.1', { baseRev: 1, ticked: ['a'] }), AS_CA);
		await post(mac, '/live/comments', { qkey: 'r2:A1.1', text: 'Why?' }, AS_CA);
		await post(mac, '/live/comments', { qkey: 'r2:A1.1', text: 'Because.', replyTo: 1 }, AS_OWNER);
		await post(mac, '/live/comments/resolve', { id: 1 });
		return (await call(mac, '/live/download.json')).json();
	}

	it('restores the developer’s download into an empty server as it was, once', async () => {
		const download = await macDownload();
		const server = await app();
		expect((await post(server, '/live/import', download, AS_OWNER)).json()).toMatchObject({
			error: 'developer_only',
		});
		// Without a browser there is no session: Cloudflare's own sign-in alone, and only a developer's.
		for (const email of ['ca@example.test', 'stranger@example.test'])
			expect((await post(server, '/live/import', download, tunnel(email))).status).toBe(401);
		expect((await call(server, '/live/state', { headers: tunnel('dev@example.test') })).status).toBe(401);
		const imported = await post(server, '/live/import', download, tunnel('dev@example.test'));
		expect(imported.status).toBe(200);
		expect(imported.json()).toEqual({ imported: { answers: 1, history: 2, comments: 2 } });
		const again = (await call(server, '/live/download.json')).json();
		expect({ ...again, exportedAt: null }).toEqual({ ...download, exportedAt: null });
		const twice = await post(server, '/live/import', download);
		expect(twice.status).toBe(409);
		expect(twice.json()).toMatchObject({ error: 'not_empty' });
	});

	it('refuses questions the page does not hold, a file that does not hold together, and nothing is written', async () => {
		const download = await macDownload();
		const server = await app();
		const rounds = download['rounds'] as {
			answers: Record<string, unknown>;
			comments: Record<string, unknown[]>;
		}[];
		const first = rounds[0];
		if (first === undefined) throw new Error('no round');
		const unknown = await post(server, '/live/import', {
			...download,
			rounds: [{ ...first, answers: { ...first.answers, 'r2:Z9': first.answers['r2:A1.1'] } }],
		});
		expect(unknown.status).toBe(404);
		expect(unknown.json()).toMatchObject({ error: 'no_question', message: expect.stringContaining('r2:Z9') });
		const stray = await post(server, '/live/import', {
			...download,
			rounds: [
				{
					...first,
					comments: {
						'r2:A1.1': first.comments['r2:A1.1']?.slice(0, 1),
						'r2:A1.2': first.comments['r2:A1.1']?.slice(1),
					},
				},
			],
		});
		expect(stray.json()).toMatchObject({ error: 'invalid', message: expect.stringContaining('comment') });
		expect((await post(server, '/live/import', { rounds: 'none' })).status).toBe(400);
		expect(server.store.state()).toMatchObject({ seq: 0, answers: {}, history: {}, comments: {} });
	});

	it('takes a whole answers file of up to 5 MB on this address only', async () => {
		const server = await app();
		const big = {
			exportedAt: 'x',
			seq: 0,
			rounds: [
				{
					key: 'r2',
					title: 't',
					answers: {},
					history: {},
					comments: {
						'r2:A1.1': [
							{
								id: 1,
								replyTo: null,
								text: 'x'.repeat(BODY_LIMIT * 2),
								by: 'ca',
								at: 'x',
								resolved: null,
							},
						],
					},
				},
			],
		};
		expect((await post(server, '/live/import', big)).json()).toEqual({
			imported: { answers: 0, history: 0, comments: 1 },
		});
		const tooBig = await post(server, '/live/import', { pad: 'x'.repeat(IMPORT_LIMIT) });
		expect(tooBig.json()).toEqual({ error: 'too_large', message: 'The body is larger than 5120 KB.' });
		const answer = await post(
			server,
			'/live/answers',
			answerBody(server, 'r2:A1.1', { note: 'x'.repeat(BODY_LIMIT) }),
		);
		expect(answer.json()).toMatchObject({ error: 'too_large', message: 'The body is larger than 64 KB.' });
	});
});

describe('when something goes wrong', () => {
	it('answers a plain 500 and logs what failed, never the request’s sign-in', async () => {
		const target = await app({ word: () => Promise.reject(new Error('word.mjs is missing')) });
		const failed = await call(target, '/live/download.docx?round=r2');
		expect(failed.status).toBe(500);
		expect(failed.json()).toEqual({ error: 'internal', message: 'Something went wrong. Try again.' });
		expect(target.logs).toEqual(['Portal answers: GET /live/download.docx failed: word.mjs is missing']);
	});

	it('ends a reply already under way', async () => {
		class BrokenHub extends EventHub {
			override open(res: ServerResponse): void {
				res.writeHead(200, { 'content-type': 'text/event-stream' });
				throw 'the stream broke';
			}
		}
		const target = await app({ hub: new BrokenHub() });
		const broken = await call(target, '/live/events');
		expect(broken.status).toBe(200);
		expect(broken.text).toBe('');
		expect(target.logs).toEqual(['Portal answers: GET /live/events failed: the stream broke']);
	});
});
