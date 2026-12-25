import { type Server, createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

import { AccessCheck } from './access.js';
import { Door } from './door.js';
import { EventHub } from './events.js';
import { LoginsStore } from './logins-store.js';
import { readQuestionsFile } from './questions.js';
import { type Questionnaire, createHandler } from './server.js';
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

/** The questionnaire's questions and answers file, or null (and a log line) when either cannot be opened. */
function openQuestionnaire(settings: Settings, log: (line: string) => void): Questionnaire | null {
	try {
		const questions = readQuestionsFile(settings.questionsFile);
		return { questions, store: AnswersStore.open(settings.dataDir) };
	} catch (error) {
		log(`The questionnaire is closed: ${messageOf(error)}. The portal's sign-in works without it.`);
		return null;
	}
}

/**
 * Starts the program: first the sign-in (logins.db, made to match the list in the settings when they hold one), then the
 * questionnaire, whose fault closes only itself. It serves /__portal/ and /live/ on the host and port set. One copy on
 * purpose (see store.ts and logins-store.ts): the portal is closed while it is down, which is what a door should do.
 */
export async function start(settings: Settings, options: StartOptions = {}): Promise<Running> {
	const log = options.log ?? console.log;
	const logins = LoginsStore.open(settings.dataDir);
	if (settings.logins !== null) logins.match(settings.logins);
	const questionnaire = openQuestionnaire(settings, log);
	const hub = new EventHub();
	const access = settings.access === null ? null : new AccessCheck(settings.access, options.fetch);
	const now = () => new Date();
	const handler = createHandler({
		settings,
		door: new Door({ settings, logins, access, now }),
		logins,
		questionnaire,
		hub,
		word: options.word ?? (() => loadWordCode()),
		now,
		log,
	});
	const close = () => {
		logins.close();
		questionnaire?.store.close();
	};
	const server = createServer((req, res) => void handler(req, res));
	await new Promise<void>((done, fail) => {
		server.once('error', fail);
		server.listen(settings.port, settings.host, () => done());
	}).catch((error: unknown) => {
		close();
		throw error;
	});
	const people = logins.all().length;
	const count = Object.keys(questionnaire?.questions.questions ?? {}).length;
	log(
		`The portal's sign-in and questionnaire answer on http://${settings.host}:${settings.port} (${people} logins, ${count} questions, Cloudflare Access ${access ? 'on' : 'off'})`,
	);
	if (people === 0) log('Nobody can sign in yet. Add the first login on your Mac: pnpm portal:logins add');
	return {
		server,
		stop: async () => {
			hub.closeAll();
			server.closeAllConnections();
			await new Promise<void>((done) => server.close(() => done()));
			close();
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
