import { writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LOGINS, PIN, accessTeam, tempFolder, writeSampleQuestions } from '../test/kit.js';
import { packLogins } from './logins.js';
import { type Program, program as realProgram, serve, start, startIfMain } from './main.js';
import { type Settings, readSettings } from './settings.js';

let folder: ReturnType<typeof tempFolder>;
let questionsFile = '';
beforeEach(async () => {
	folder = tempFolder();
	questionsFile = await writeSampleQuestions(folder.dir);
});
afterEach(() => {
	vi.restoreAllMocks();
	folder.remove();
});

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
	const probe = createServer();
	await new Promise<void>((done) => probe.listen(0, '127.0.0.1', () => done()));
	const { port } = probe.address() as AddressInfo;
	await new Promise<void>((done) => probe.close(() => done()));
	return port;
}

function macSettings(over: Record<string, string> = {}): Settings {
	return readSettings({
		PORTAL_ANSWERS_DATA_DIR: join(folder.dir, 'data'),
		PORTAL_ANSWERS_QUESTIONS: questionsFile,
		PORTAL_ANSWERS_ALLOW_LOCAL: '1',
		PORTAL_ANSWERS_PORT: '0',
		...over,
	});
}

function portOf(running: { server: { address(): unknown } }): number {
	return (running.server.address() as AddressInfo).port;
}

describe('start', () => {
	it('serves /live/ on the Mac, with the Word form builder of the repo, and stops', async () => {
		const logs: string[] = [];
		const running = await start(macSettings(), { log: (line) => logs.push(line) });
		const base = `http://127.0.0.1:${portOf(running)}`;
		expect(await (await fetch(`${base}/live/health`)).text()).toBe('ok');
		expect(await (await fetch(`${base}/live/me`)).json()).toEqual({
			role: 'developer',
			label: 'the developer',
			who: '',
		});
		const word = await fetch(`${base}/live/download.docx?round=r4`);
		expect(word.status).toBe(200);
		expect(logs).toEqual([
			"The portal's sign-in and questionnaire answer on http://127.0.0.1:0 (0 logins, 5 questions, Cloudflare Access off)",
			'Nobody can sign in yet. Add the first login on your Mac: pnpm portal:logins add',
		]);
		await running.stop();
	});

	it('checks Cloudflare Access when it is set, and logs to the console by default', async () => {
		const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
		const team = accessTeam();
		const running = await start(
			readSettings({
				PORTAL_ANSWERS_DATA_DIR: join(folder.dir, 'data'),
				PORTAL_ANSWERS_QUESTIONS: questionsFile,
				PORTAL_ANSWERS_PORT: '0',
				PORTAL_ACCESS_TEAM: 'saha-textile',
				PORTAL_ACCESS_AUD: 'portal-aud',
				PORTAL_LOGINS: packLogins(LOGINS),
			}),
			{
				fetch: async () => new Response(JSON.stringify(team.certs)),
				word: () => Promise.reject(new Error('unused')),
			},
		);
		const base = `http://127.0.0.1:${portOf(running)}`;
		expect((await fetch(`${base}/live/me`)).status).toBe(401);
		const token = team.token({
			iss: 'https://saha-textile.cloudflareaccess.com',
			aud: 'portal-aud',
			exp: Date.now() / 1000 + 60,
			email: 'ca@example.test',
		});
		const headers = { 'cf-access-jwt-assertion': token };
		const entered = await fetch(`${base}/__portal/enter`, {
			method: 'POST',
			headers: { ...headers, 'content-type': 'application/json', 'x-portal-request': 'identity-loom' },
			body: JSON.stringify({ id: 'ca@example.test', pin: PIN }),
		});
		const cookie = `${entered.headers.getSetCookie()[0]?.split(';')[0]}`;
		expect(await (await fetch(`${base}/live/me`, { headers: { ...headers, cookie } })).json()).toEqual({
			role: 'ca',
			label: 'the CA',
			who: 'ca@example.test',
		});
		expect(said).toHaveBeenCalledWith(expect.stringContaining('(3 logins, 5 questions, Cloudflare Access on)'));
		await running.stop();
	});

	it('signs people in while the questions file is broken, with only the questionnaire closed', async () => {
		writeFileSync(questionsFile, 'not json');
		const logs: string[] = [];
		const running = await start(macSettings({ PORTAL_LOGINS: packLogins(LOGINS) }), {
			log: (line) => logs.push(line),
		});
		const base = `http://127.0.0.1:${portOf(running)}`;
		expect((await fetch(`${base}/live/me`)).status).toBe(503);
		expect(await (await fetch(`${base}/__portal/who`)).json()).toEqual({ state: 'out', nobody: false });
		expect(logs[0]).toMatch(/^The questionnaire is closed: /);
		await running.stop();
	});

	it('refuses a port in use, and leaves its files closed', async () => {
		const first = await start(macSettings(), { log: () => undefined });
		const port = String(portOf(first));
		await expect(start(macSettings({ PORTAL_ANSWERS_PORT: port }), { log: () => undefined })).rejects.toThrow();
		await first.stop();
		const again = await start(macSettings({ PORTAL_ANSWERS_PORT: String(await freePort()) }), {
			log: () => undefined,
		});
		await again.stop();
	});
});

/** A program that records what it is asked to do. */
function recordingProgram(starts: Program['start'] = async () => ({ stop: async () => undefined })) {
	const said: string[] = [];
	const exits: number[] = [];
	const signals = new Map<string, () => void>();
	const run: Program = {
		start: starts,
		onSignal: (signal, handler) => void signals.set(signal, handler),
		exit: (code) => void exits.push(code),
		log: (line) => void said.push(line),
	};
	return { run, said, exits, signals };
}

describe('serve', () => {
	it('stops on a setting it cannot use, naming it', () => {
		const recorded = recordingProgram();
		serve({}, recorded.run);
		expect(recorded.said[0]).toMatch(/^Not started\. .*PORTAL_ANSWERS_DATA_DIR/s);
		expect(recorded.exits).toEqual([1]);
	});

	it('stops when the program cannot start', async () => {
		const recorded = recordingProgram(() => Promise.reject(new Error('port in use')));
		serve(
			{ PORTAL_ANSWERS_DATA_DIR: '/d', PORTAL_ANSWERS_QUESTIONS: '/q', PORTAL_ANSWERS_ALLOW_LOCAL: '1' },
			recorded.run,
		);
		await vi.waitFor(() => expect(recorded.exits).toEqual([1]));
		expect(recorded.said).toEqual(['Not started. port in use']);
	});

	it('runs until SIGTERM or SIGINT, then stops and exits', async () => {
		const stop = vi.fn(async () => undefined);
		const recorded = recordingProgram(async () => ({ stop }));
		serve(
			{ PORTAL_ANSWERS_DATA_DIR: '/d', PORTAL_ANSWERS_QUESTIONS: '/q', PORTAL_ANSWERS_ALLOW_LOCAL: '1' },
			recorded.run,
		);
		await vi.waitFor(() => expect([...recorded.signals.keys()]).toEqual(['SIGTERM', 'SIGINT']));
		recorded.signals.get('SIGTERM')?.();
		await vi.waitFor(() => expect(recorded.exits).toEqual([0]));
		expect(stop).toHaveBeenCalledOnce();
	});
});

describe('startIfMain', () => {
	it('starts only when this file is the program run', () => {
		const recorded = recordingProgram();
		const url = pathToFileURL('/x/dist/main.js').href;
		expect(startIfMain(undefined, url, {}, recorded.run)).toBe(false);
		expect(startIfMain('/x/dist/other.js', url, {}, recorded.run)).toBe(false);
		expect(startIfMain('/x/dist/main.js', url, {}, recorded.run)).toBe(true);
		expect(recorded.exits).toEqual([1]);
	});

	it('uses the real server, signals, exit and log', async () => {
		const running = await realProgram.start(macSettings());
		await running.stop();
		const handler = () => undefined;
		realProgram.onSignal('SIGINT', handler);
		expect(process.listeners('SIGINT')).toContain(handler);
		process.removeListener('SIGINT', handler);
		const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
		realProgram.exit(0);
		expect(exit).toHaveBeenCalledWith(0);
		const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
		realProgram.log('hello');
		expect(said).toHaveBeenCalledWith('hello');
	});
});
