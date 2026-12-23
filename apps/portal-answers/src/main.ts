import { type Server, createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

import { AccessCheck } from './access.js';
import { EventHub } from './events.js';
import { readQuestionsFile } from './questions.js';
import { createHandler } from './server.js';
import { type Settings, messageOf, readSettings } from './settings.js';
import { AnswersStore } from './store.js';
import { type WordCode, loadWordCode } from './word-export.js';

export interface Running {
	server: Server;
	stop(): Promise<void>;
}

export interface StartOptions {
	log?: (line: string) => void;
	/** Fetches the Access signing keys (tests stand in for Cloudflare). */
	fetch?: typeof fetch;
	word?: () => Promise<WordCode>;
}

/**
 * Starts the answers program: reads the questions file, opens answers.db and serves /live/ on the host and port set.
 * One copy on purpose (see store.ts).
 */
export async function start(settings: Settings, options: StartOptions = {}): Promise<Running> {
	const log = options.log ?? console.log;
	const questions = readQuestionsFile(settings.questionsFile);
	const store = AnswersStore.open(settings.dataDir);
	const hub = new EventHub();
	const access = settings.access === null ? null : new AccessCheck(settings.access, options.fetch);
	const handler = createHandler({
		settings,
		questions,
		store,
		hub,
		access,
		word: options.word ?? (() => loadWordCode()),
		now: () => new Date(),
		log,
	});
	const server = createServer((req, res) => void handler(req, res));
	await new Promise<void>((done, fail) => {
		server.once('error', fail);
		server.listen(settings.port, settings.host, () => done());
	}).catch((error: unknown) => {
		store.close();
		throw error;
	});
	const count = Object.keys(questions.questions).length;
	const who = [access ? 'Cloudflare Access on' : 'Cloudflare Access off'];
	if (settings.allowLocal) who.push('this computer is the developer');
	log(`Portal answers on http://${settings.host}:${settings.port}/live/ (${count} questions; ${who.join(', ')})`);
	return {
		server,
		stop: async () => {
			hub.closeAll();
			server.closeAllConnections();
			await new Promise<void>((done) => server.close(() => done()));
			store.close();
		},
	};
}

export interface Program {
	start: (settings: Settings) => Promise<Pick<Running, 'stop'>>;
	onSignal: (signal: 'SIGTERM' | 'SIGINT', handler: () => void) => void;
	exit: (code: number) => void;
	log: (line: string) => void;
}

/** The real program: the server itself, the process's signals, its exit and its log. */
export const program: Program = {
	start: (settings) => start(settings),
	onSignal: (signal, handler) => void process.once(signal, handler),
	exit: (code) => process.exit(code),
	log: (line) => console.log(line),
};

/** Checks the settings and starts the program, stopping it on SIGTERM or SIGINT; a setting it cannot use stops it. */
export function serve(env: Record<string, string | undefined>, run: Program = program): void {
	let settings: Settings;
	try {
		settings = readSettings(env);
	} catch (error) {
		run.log(`Not started. ${messageOf(error)}`);
		run.exit(1);
		return;
	}
	run.start(settings).then(
		(running) => {
			const stop = () => void running.stop().then(() => run.exit(0));
			run.onSignal('SIGTERM', stop);
			run.onSignal('SIGINT', stop);
		},
		(error: unknown) => {
			run.log(`Not started. ${messageOf(error)}`);
			run.exit(1);
		},
	);
}

/** Starts the program when this file is the one run (`node dist/main.js`); imported (by a test) it starts nothing. */
export function startIfMain(
	entry: string | undefined,
	url: string,
	env: Record<string, string | undefined>,
	run: Program = program,
): boolean {
	if (!entry || pathToFileURL(entry).href !== url) return false;
	serve(env, run);
	return true;
}

startIfMain(process.argv[1], import.meta.url, process.env);
