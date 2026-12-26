import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ROOT, tempFolder } from '../test/kit.js';
import { LIVE_QUESTIONS, type MacDeps, generateQuestions, macDeps, macMain } from './mac.js';
import type { Program } from './main.js';

let folder: ReturnType<typeof tempFolder>;
beforeEach(() => {
	folder = tempFolder();
});
afterEach(() => {
	vi.restoreAllMocks();
	folder.remove();
});

/** A Mac whose generator, server and seed only record what they were given. */
function recordingMac(over: Partial<MacDeps> = {}) {
	const said: string[] = [];
	const generated: string[] = [];
	const served: Record<string, string | undefined>[] = [];
	const seeded: { env: Record<string, string | undefined>; file: string }[] = [];
	const boxed: { env: Record<string, string | undefined>; file: string }[] = [];
	const sent: { env: Record<string, string | undefined>; origin: string }[] = [];
	const deps: MacDeps = {
		env: { PORTAL_ACCESS_AUD: 'kept' },
		home: folder.dir,
		cwd: '/typed/here',
		log: (line) => void said.push(line),
		generate: async (out) => {
			generated.push(out);
			return 0;
		},
		serve: (env) => void served.push(env),
		seed: (env, file) => {
			seeded.push({ env, file });
			return 0;
		},
		boxes: async (env, file) => {
			boxed.push({ env, file });
			return 0;
		},
		send: async (env, origin) => {
			sent.push({ env, origin });
			return 0;
		},
		...over,
	};
	return { deps, said, generated, served, seeded, boxed, sent };
}

/** A stand-in for live-questions.mjs that writes `{}` to the file it is given and answers `code`. */
function questionsWriter(code: number): string {
	const file = join(folder.dir, `writer-${code}.mjs`);
	writeFileSync(
		file,
		`import { writeFileSync } from 'node:fs';\nexport function main([out]) { writeFileSync(out, '{}'); return ${code}; }\n`,
	);
	return file;
}

describe('pnpm portal:answers', () => {
	it('writes the questions file into Application Support and starts with this computer as the developer', async () => {
		const mac = recordingMac();
		expect(await macMain([], mac.deps)).toBe(0);
		const dataDir = join(folder.dir, 'Library', 'Application Support', 'Portal Answers');
		expect(existsSync(dataDir)).toBe(true);
		expect(mac.generated).toEqual([join(dataDir, 'questions.json')]);
		expect(mac.served).toEqual([
			{
				PORTAL_ACCESS_AUD: 'kept',
				PORTAL_ANSWERS_DATA_DIR: dataDir,
				PORTAL_ANSWERS_QUESTIONS: join(dataDir, 'questions.json'),
				PORTAL_ANSWERS_ALLOW_LOCAL: '1',
			},
		]);
	});

	it('uses PORTAL_ANSWERS_DATA_DIR when set, and stops when the questions cannot be written', async () => {
		const dataDir = join(folder.dir, 'scratch');
		const mac = recordingMac({ env: { PORTAL_ANSWERS_DATA_DIR: dataDir }, generate: async () => 1 });
		expect(await macMain([], mac.deps)).toBe(1);
		expect(existsSync(dataDir)).toBe(true);
		expect(mac.served).toEqual([]);
	});

	it('loads the owner’s answers from a file named where the command was typed', async () => {
		const mac = recordingMac({ seed: () => 1 });
		expect(await macMain(['seed', 'answers.json'], mac.deps)).toBe(1);
		const plain = recordingMac();
		expect(await macMain(['seed', '/abs/answers.json'], plain.deps)).toBe(0);
		expect(plain.seeded[0]?.file).toBe('/abs/answers.json');
		expect(plain.seeded[0]?.env['PORTAL_ANSWERS_QUESTIONS']).toMatch(/Portal Answers\/questions\.json$/);
		const typed = recordingMac();
		await macMain(['seed', 'answers.json'], typed.deps);
		expect(typed.seeded[0]?.file).toBe('/typed/here/answers.json');
		expect(typed.served).toEqual([]);
	});

	it('puts the boxes of a file named where the command was typed on the page', async () => {
		const mac = recordingMac();
		expect(await macMain(['boxes', 'boxes.json'], mac.deps)).toBe(0);
		expect(mac.boxed[0]?.file).toBe('/typed/here/boxes.json');
		expect(mac.boxed[0]?.env['PORTAL_ANSWERS_QUESTIONS']).toBe(mac.generated[0]);
		expect(mac.served).toEqual([]);
		expect(await macMain(['boxes'], mac.deps)).toBe(1);
		expect(mac.said).toEqual(['Usage: pnpm portal:answers boxes <boxes.json>']);
	});

	it('sends the Mac’s answers to the portal named, with the questions written first', async () => {
		const mac = recordingMac({ send: async () => 1 });
		expect(await macMain(['send', 'https://docs.example.test'], mac.deps)).toBe(1);
		const plain = recordingMac();
		expect(await macMain(['send', 'https://docs.example.test'], plain.deps)).toBe(0);
		expect(plain.generated).toHaveLength(1);
		expect(plain.sent).toEqual([
			{
				origin: 'https://docs.example.test',
				env: expect.objectContaining({ PORTAL_ANSWERS_QUESTIONS: plain.generated[0] }),
			},
		]);
		expect(plain.served).toEqual([]);
		expect(plain.seeded).toEqual([]);
	});

	it('asks for the portal’s address, and refuses a command it does not know', async () => {
		const mac = recordingMac();
		expect(await macMain(['send'], mac.deps)).toBe(1);
		expect(await macMain(['sned', 'x'], mac.deps)).toBe(1);
		expect(await macMain(['toString'], mac.deps)).toBe(1);
		expect(mac.said).toEqual([
			'Usage: pnpm portal:answers send <portal origin, such as https://docs.sahatextile.com>',
			'Usage: pnpm portal:answers [seed <answers.json> | boxes <boxes.json> | send <portal origin>]',
			'Usage: pnpm portal:answers [seed <answers.json> | boxes <boxes.json> | send <portal origin>]',
		]);
		expect(mac.generated).toEqual([]);
		expect(mac.served).toEqual([]);
	});

	it('asks for the answers file', async () => {
		const mac = recordingMac();
		expect(await macMain(['seed'], mac.deps)).toBe(1);
		expect(mac.said).toEqual(['Usage: pnpm portal:answers seed <answers.json>']);
		expect(mac.generated).toEqual([]);
		const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
		expect(await macMain(['seed'])).toBe(1);
		expect(said).toHaveBeenCalledWith('Usage: pnpm portal:answers seed <answers.json>');
	});
});

describe('the real Mac', () => {
	it('runs the repo’s questions writer in this process, and refuses one without main', async () => {
		expect(LIVE_QUESTIONS).toBe(join(ROOT, 'scripts/ca-questionnaire/live-questions.mjs'));
		const out = join(folder.dir, 'questions.json');
		expect(await generateQuestions(out, questionsWriter(0))).toBe(0);
		expect(readFileSync(out, 'utf8')).toBe('{}');
		const empty = join(folder.dir, 'empty.mjs');
		writeFileSync(empty, 'export const nothing = 1;\n');
		await expect(generateQuestions(out, empty)).rejects.toThrow(/no main/);
	});

	it('reads this process: its environment, home and typing folder, the server and the seed', async () => {
		const said: string[] = [];
		const starts: Program['start'] = vi.fn(async () => ({ stop: async () => undefined }));
		const run: Program = {
			start: starts,
			onSignal: () => undefined,
			exit: () => undefined,
			log: (line) => void said.push(line),
		};
		const deps = macDeps({ INIT_CWD: '/typed' }, run, questionsWriter(5));
		expect(deps.cwd).toBe('/typed');
		expect(macDeps({}).cwd).toBe(process.cwd());
		expect(macDeps().env).toBe(process.env);
		expect(await deps.generate(join(folder.dir, 'q.json'))).toBe(5);
		deps.serve({ PORTAL_ANSWERS_DATA_DIR: '/d', PORTAL_ANSWERS_QUESTIONS: '/q', PORTAL_ANSWERS_ALLOW_LOCAL: '1' });
		expect(starts).toHaveBeenCalledOnce();
		expect(deps.seed({}, 'answers.json')).toBe(1);
		expect(await deps.boxes({}, 'boxes.json')).toBe(1);
		expect(await deps.send({}, 'https://docs.example.test')).toBe(1);
		deps.log('hello');
		expect(said).toEqual([
			'Not loaded: set PORTAL_ANSWERS_DATA_DIR and PORTAL_ANSWERS_QUESTIONS.',
			expect.stringMatching(/^The boxes were not changed: /),
			'Not sent: set PORTAL_ANSWERS_DATA_DIR and PORTAL_ANSWERS_QUESTIONS.',
			'hello',
		]);
	});
});
