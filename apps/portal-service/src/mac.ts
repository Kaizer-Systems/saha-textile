import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { runBoxes } from './boxes.js';
import { macDataDir } from './logins-command.js';
import { type Program, program, serve } from './main.js';
import { runSeed } from './seed.js';
import { runCommand, sendCommand } from './send.js';

/**
 * The portal service on the Mac (`pnpm portal:answers`, through apps/portal-service/mac.mjs, which builds it first
 * when its sources changed):
 *
 *   pnpm portal:answers                      writes the questions file into the data folder and starts the program
 *                                            on 127.0.0.1:8090, with this computer as the developer (ALLOW_LOCAL=1)
 *   pnpm portal:answers seed <answers.json>  loads the owner's answers from the filled PDF, once
 *   pnpm portal:answers boxes <boxes.json>   puts the follow-up boxes of that file on the page (see boxes.ts)
 *   pnpm portal:answers send <portal origin> moves the Mac's answers to the server (for example
 *                                            https://docs.sahatextile.com), once, while its answers file is empty:
 *                                            reads this Mac's answers.db (the program need not run) and POSTs the
 *                                            developer's JSON download to <origin>/live/import with
 *                                            `cloudflared access curl`, under the developer's own Access sign-in
 *                                            (a browser opens the first time; `brew install cloudflared` if missing).
 *                                            It prints the status and the counts only.
 *
 * The data folder is ~/Library/Application Support/Portal Answers/ (as the Release Console keeps its own beside it),
 * or PORTAL_ANSWERS_DATA_DIR. Every other PORTAL_* setting in the environment is passed on as it is.
 */

/** The repo's questions writer, beside this workspace (the same path from src/ and from dist/). */
export const LIVE_QUESTIONS = resolve(
	dirname(fileURLToPath(import.meta.url)),
	'../../../scripts/ca-questionnaire/live-questions.mjs',
);

export interface MacDeps {
	env: Record<string, string | undefined>;
	home: string;
	/** Where the command was typed, for a relative answers file. */
	cwd: string;
	log: (line: string) => void;
	/** Writes the questions file to `out`; answers the exit code. */
	generate: (out: string) => Promise<number>;
	serve: (env: Record<string, string | undefined>) => void;
	seed: (env: Record<string, string | undefined>, file: string) => number;
	boxes: (env: Record<string, string | undefined>, file: string) => Promise<number>;
	send: (env: Record<string, string | undefined>, origin: string) => Promise<number>;
}

/** What each command needs after its name. */
const USAGE = new Map([
	['seed', 'Usage: pnpm portal:answers seed <answers.json>'],
	['boxes', 'Usage: pnpm portal:answers boxes <boxes.json>'],
	['send', 'Usage: pnpm portal:answers send <portal origin, such as https://docs.sahatextile.com>'],
]);

interface LiveQuestionsCode {
	main(args: string[]): number;
}

function isLiveQuestionsCode(value: unknown): value is LiveQuestionsCode {
	return typeof value === 'object' && value !== null && 'main' in value && typeof value.main === 'function';
}

/** Runs live-questions.mjs's own command in this process: the questions file, from the round pages. */
export async function generateQuestions(out: string, path: string = LIVE_QUESTIONS): Promise<number> {
	const loaded: unknown = await import(pathToFileURL(path).href);
	if (!isLiveQuestionsCode(loaded)) throw new Error('The questions writer has no main.');
	return loaded.main([out]);
}

/** The real Mac: this process's environment, home, typing folder and log, the server, the seed and the send. */
export function macDeps(
	env: Record<string, string | undefined> = process.env,
	run: Program = program,
	liveQuestions: string = LIVE_QUESTIONS,
): MacDeps {
	return {
		env,
		home: homedir(),
		cwd: env['INIT_CWD'] || process.cwd(),
		log: run.log,
		generate: (out) => generateQuestions(out, liveQuestions),
		serve: (settings) => serve(settings, run),
		seed: (settings, file) => runSeed(settings, file, run.log),
		boxes: (settings, file) => runBoxes(settings, file, run.log),
		send: (settings, origin) => sendCommand(settings, origin, { log: run.log, run: runCommand }),
	};
}

/** `pnpm portal:answers [seed <answers.json> | boxes <boxes.json> | send <portal origin>]`; answers the exit code (0 while the server runs). */
export async function macMain(args: string[], deps: MacDeps = macDeps()): Promise<number> {
	const [command, argument] = args;
	if (command !== undefined && (!USAGE.has(command) || argument === undefined)) {
		deps.log(
			USAGE.get(command) ??
				'Usage: pnpm portal:answers [seed <answers.json> | boxes <boxes.json> | send <portal origin>]',
		);
		return 1;
	}
	const dataDir = macDataDir(deps.env, deps.home);
	mkdirSync(dataDir, { recursive: true, mode: 0o700 });
	const questions = join(dataDir, 'questions.json');
	if ((await deps.generate(questions)) !== 0) return 1;
	const env = { ...deps.env, PORTAL_ANSWERS_DATA_DIR: dataDir, PORTAL_ANSWERS_QUESTIONS: questions };
	if (command === 'seed') return deps.seed(env, resolve(deps.cwd, `${argument}`));
	if (command === 'boxes') return deps.boxes(env, resolve(deps.cwd, `${argument}`));
	if (command === 'send') return deps.send(env, `${argument}`);
	deps.serve({ ...env, PORTAL_ANSWERS_ALLOW_LOCAL: '1' });
	return 0;
}
