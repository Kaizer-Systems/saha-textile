import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CA, OWNER, emptyContent, tempFolder, writeSampleQuestions } from '../test/kit.js';
import { type Runner, originOf, runCommand, sendAnswers, sendCommand } from './send.js';
import { AnswersStore } from './store.js';
import { transferSchema } from './transfer.js';

const AT = '2026-12-23T08:00:00.000Z';
const ORIGIN = 'https://docs.example.test';

let folder: ReturnType<typeof tempFolder>;
let env: Record<string, string>;
beforeEach(async () => {
	folder = tempFolder();
	env = {
		PORTAL_ANSWERS_DATA_DIR: join(folder.dir, 'data'),
		PORTAL_ANSWERS_QUESTIONS: await writeSampleQuestions(folder.dir),
	};
});
afterEach(() => folder.remove());

/** The Mac's answers file with one answer and one comment, closed again. */
function macAnswers(): void {
	const store = AnswersStore.open(env['PORTAL_ANSWERS_DATA_DIR'] ?? '');
	store.save('r2:A1.1', null, { ...emptyContent('h1'), ticked: ['b'], note: 'secret note' }, OWNER, AT);
	store.addComment('r2:A1.1', 'Why?', null, CA, AT);
	store.close();
}

/** A stand-in for cloudflared: records what it was asked and answers `stdout` (or null: not installed). */
function cloudflared(stdout: string | null, code: number | null = 0) {
	const asked: { command: string; args: string[]; input: string }[] = [];
	const run: Runner = async (command, args, input) => {
		asked.push({ command, args, input });
		return stdout === null ? null : { code, stdout };
	};
	return { asked, run };
}

describe('the portal’s address', () => {
	it('is an http(s) origin', () => {
		expect(originOf('https://docs.sahatextile.com/')).toBe('https://docs.sahatextile.com');
		expect(originOf('http://localhost:8090')).toBe('http://localhost:8090');
		expect(originOf('ftp://docs.sahatextile.com')).toBeNull();
		expect(originOf('docs.sahatextile.com')).toBeNull();
	});
});

describe('running a command', () => {
	it('gives it the input, reads its output and exit code, and says when it is not installed', async () => {
		expect(await runCommand(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], 'hello')).toEqual({
			code: 0,
			stdout: 'hello',
		});
		expect(await runCommand(process.execPath, ['-e', 'process.exit(3)'], '')).toEqual({ code: 3, stdout: '' });
		expect(await runCommand('saha-textile-no-such-command', [], 'x')).toBeNull();
		const plain = join(folder.dir, 'not-a-program');
		writeFileSync(plain, 'text');
		await expect(runCommand(plain, [], 'x')).rejects.toThrow(/EACCES/);
	});
});

describe('pnpm portal:answers send', () => {
	it('posts the Mac’s JSON download to /live/import through cloudflared, and prints the counts only', async () => {
		macAnswers();
		const said: string[] = [];
		const stand = cloudflared('{"imported":{"answers":1,"history":1,"comments":1}}\n200');
		expect(
			await sendAnswers(env, `${ORIGIN}/`, {
				log: (line) => said.push(line),
				run: stand.run,
				now: () => new Date(AT),
			}),
		).toBe(0);
		expect(said).toEqual([
			`Sending 1 answers, 1 history lines and 1 comments to ${ORIGIN}/live/import …`,
			'Imported (200): 1 answers, 1 history lines and 1 comments.',
		]);
		const [asked] = stand.asked;
		expect(asked?.command).toBe('cloudflared');
		expect(asked?.args).toEqual([
			'access',
			'curl',
			`${ORIGIN}/live/import`,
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
		]);
		expect(asked?.args.join(' ')).not.toMatch(/origin/i);
		const sent = transferSchema.parse(JSON.parse(asked?.input ?? ''));
		expect(sent).toMatchObject({ exportedAt: AT, seq: 2 });
		expect(sent.rounds[0]?.answers['r2:A1.1']).toMatchObject({ note: 'secret note', by: 'owner' });
		expect(said.join('\n')).not.toMatch(/secret|@/);
	});

	it('says what went wrong: cloudflared missing, no answer, a refusal, or a reply it cannot read', async () => {
		macAnswers();
		const cases: [string | null, number | null, string][] = [
			[
				null,
				null,
				'Not sent: cloudflared is not installed. Install it with `brew install cloudflared`, then run this again.',
			],
			['\n000', 6, `Not sent: no answer from ${ORIGIN} (cloudflared exit 6).`],
			['', 1, `Not sent: no answer from ${ORIGIN} (cloudflared exit 1).`],
			[
				'{"error":"not_empty","message":"This server already holds answers."}\n409',
				0,
				'Not imported (409): not_empty: This server already holds answers.',
			],
			['<html>bad gateway</html>\n502', 0, 'Not imported (502): no reason given.'],
			['{"something":"else"}\n200', 0, 'Not imported (200): no reason given.'],
		];
		for (const [stdout, code, words] of cases) {
			const said: string[] = [];
			expect(
				await sendAnswers(env, ORIGIN, { log: (line) => said.push(line), run: cloudflared(stdout, code).run }),
			).toBe(1);
			expect(said.at(-1)).toBe(words);
		}
	});

	it('refuses a wrong address, missing settings and a Mac with no answers file, before asking cloudflared', async () => {
		const stand = cloudflared('');
		const said: string[] = [];
		const deps = { log: (line: string) => void said.push(line), run: stand.run };
		expect(await sendAnswers(env, 'docs.example.test', deps)).toBe(1);
		expect(await sendAnswers({}, ORIGIN, deps)).toBe(1);
		expect(await sendAnswers(env, ORIGIN, deps)).toBe(1);
		expect(said).toEqual([
			'Not sent: give the portal’s address, such as https://docs.sahatextile.com.',
			'Not sent: set PORTAL_ANSWERS_DATA_DIR and PORTAL_ANSWERS_QUESTIONS.',
			`Not sent: there is no answers.db in ${env['PORTAL_ANSWERS_DATA_DIR']}.`,
		]);
		expect(stand.asked).toEqual([]);
	});

	it('words an error reading the files', async () => {
		macAnswers();
		const said: string[] = [];
		const deps = {
			log: (line: string) => void said.push(line),
			run: cloudflared('{"imported":{"answers":1,"history":1,"comments":1}}\n200').run,
		};
		expect(await sendCommand(env, ORIGIN, deps)).toBe(0);
		expect(
			await sendCommand({ ...env, PORTAL_ANSWERS_QUESTIONS: join(folder.dir, 'missing.json') }, ORIGIN, deps),
		).toBe(1);
		expect(said.at(-1)).toMatch(/^Not sent: ENOENT/);
	});
});
