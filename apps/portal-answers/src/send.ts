import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

import { readQuestionsFile } from './questions.js';
import { messageOf } from './settings.js';
import { AnswersStore } from './store.js';
import { exportAll, flatten } from './transfer.js';

/**
 * `pnpm portal:answers send <portal origin>`: moves the Mac's answers to the server, once, while the server's answers
 * file is still empty. It reads the Mac's answers.db (the program need not run), makes the developer's JSON download
 * from it, and POSTs that to `<origin>/live/import` through `cloudflared access curl`, so the developer's own Cloudflare
 * Access sign-in carries it (a browser opens the first time). Nothing goes through GitHub or SSH, and nothing is written
 * to disk on the way: the file goes to curl on its standard input. Only the status and the counts are printed.
 */

/** Runs `command` with `input` on its standard input; null when the command is not installed. */
export type Runner = (
	command: string,
	args: string[],
	input: string,
) => Promise<{ code: number | null; stdout: string } | null>;

/** The real runner: standard output is read, standard error stays on the terminal (cloudflared's sign-in lines). */
export const runCommand: Runner = (command, args, input) =>
	new Promise((done, fail) => {
		const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'] });
		let stdout = '';
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (text: string) => {
			stdout += text;
		});
		child.on('error', (error) => ('code' in error && error.code === 'ENOENT' ? done(null) : fail(error)));
		child.on('close', (code) => done({ code, stdout }));
		child.stdin.on('error', fail);
		child.stdin.end(input);
	});

export interface SendDeps {
	log: (line: string) => void;
	run: Runner;
	now?: () => Date;
}

const sendEnvSchema = z.object({
	PORTAL_ANSWERS_DATA_DIR: z.string().min(1),
	PORTAL_ANSWERS_QUESTIONS: z.string().min(1),
});
const importedSchema = z.object({
	imported: z.object({ answers: z.number(), history: z.number(), comments: z.number() }),
});
const refusalSchema = z.object({ error: z.string(), message: z.string() });

/** The portal's origin (`https://docs.sahatextile.com`), or null when `text` is not an http(s) address. */
export function originOf(text: string): string | null {
	try {
		const url = new URL(text);
		return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
	} catch {
		return null;
	}
}

/** A reply line's JSON, or null. */
function jsonOf(text: string | undefined): unknown {
	try {
		return JSON.parse(`${text}`);
	} catch {
		return null;
	}
}

/** Sends the Mac's answers to `<origin>/live/import`; answers the exit code. */
export async function sendAnswers(
	env: Record<string, string | undefined>,
	origin: string,
	deps: SendDeps,
): Promise<number> {
	const target = originOf(origin);
	if (target === null) {
		deps.log('Not sent: give the portal’s address, such as https://docs.sahatextile.com.');
		return 1;
	}
	const settings = sendEnvSchema.safeParse(env);
	if (!settings.success) {
		deps.log('Not sent: set PORTAL_ANSWERS_DATA_DIR and PORTAL_ANSWERS_QUESTIONS.');
		return 1;
	}
	const { PORTAL_ANSWERS_DATA_DIR: dataDir, PORTAL_ANSWERS_QUESTIONS: questionsFile } = settings.data;
	if (!existsSync(join(dataDir, 'answers.db'))) {
		deps.log(`Not sent: there is no answers.db in ${dataDir}.`);
		return 1;
	}
	const questions = readQuestionsFile(questionsFile);
	const store = AnswersStore.open(dataDir);
	const transfer = (() => {
		try {
			return exportAll(store, questions, (deps.now ?? (() => new Date()))());
		} finally {
			store.close();
		}
	})();
	const counts = flatten(transfer);
	deps.log(
		`Sending ${counts.answers.length} answers, ${counts.history.length} history lines and ${counts.comments.length} comments to ${target}/live/import …`,
	);
	const reply = await deps.run(
		'cloudflared',
		[
			'access',
			'curl',
			`${target}/live/import`,
			'-sS',
			'-X',
			'POST',
			'-H',
			'content-type: application/json',
			'-H',
			'x-portal-answers: 1',
			'--data-binary',
			'@-',
			'-w',
			'\n%{http_code}',
		],
		JSON.stringify(transfer),
	);
	if (reply === null) {
		deps.log(
			'Not sent: cloudflared is not installed. Install it with `brew install cloudflared`, then run this again.',
		);
		return 1;
	}
	const lines = reply.stdout.trimEnd().split('\n');
	const status = Number(lines.at(-1));
	const body = jsonOf(lines.at(-2));
	const imported = importedSchema.safeParse(body);
	if (status === 200 && imported.success) {
		const { answers, history, comments } = imported.data.imported;
		deps.log(`Imported (200): ${answers} answers, ${history} history lines and ${comments} comments.`);
		return 0;
	}
	if (!(status > 0)) {
		deps.log(`Not sent: no answer from ${target} (cloudflared exit ${reply.code}).`);
		return 1;
	}
	const refusal = refusalSchema.safeParse(body);
	deps.log(
		`Not imported (${status}): ${refusal.success ? `${refusal.data.error}: ${refusal.data.message}` : 'no reason given.'}`,
	);
	return 1;
}

/** `sendAnswers`, its errors worded (a questions file or answers file that cannot be read). */
export async function sendCommand(
	env: Record<string, string | undefined>,
	origin: string,
	deps: SendDeps,
): Promise<number> {
	try {
		return await sendAnswers(env, origin, deps);
	} catch (error) {
		deps.log(`Not sent: ${messageOf(error)}`);
		return 1;
	}
}
