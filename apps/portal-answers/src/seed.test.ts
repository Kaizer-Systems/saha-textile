import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sampleQuestions, tempFolder, writeSampleQuestions } from '../test/kit.js';
import type { QuestionsFile } from './questions.js';
import { FROM_PDF, IMPORTED_AT, REWRITTEN_AT, SEED_KEY, runSeed, seedIfMain, seedIo, seedLines } from './seed.js';
import { AnswersStore } from './store.js';

/** Made-up answers in the shape of the owner's file (never the owner's own). */
const ANSWERS = {
	source: 'sample.pdf',
	answers: [
		{ id: 'A1.1', ticked: ['b'], note: '' },
		{ id: 'A1.2', ticked: ['ia', 'iib'], note: 'Both parts' },
	],
	cleared: [
		{ id: 'B1.1', ticked: [], note: 'Need to discuss', why: 'rewritten in fuller words' },
		{ id: 'B6.4', ticked: ['a'], note: '', why: 'replaced by round 4 W1.4' },
	],
};

let questions: QuestionsFile;
let folder: ReturnType<typeof tempFolder>;
let env: Record<string, string>;
beforeEach(async () => {
	questions = await sampleQuestions();
	folder = tempFolder();
	env = {
		PORTAL_ANSWERS_DATA_DIR: join(folder.dir, 'data'),
		PORTAL_ANSWERS_QUESTIONS: await writeSampleQuestions(folder.dir),
	};
});
afterEach(() => {
	vi.restoreAllMocks();
	folder.remove();
});

function hashOf(qkey: string): string {
	return questions.questions[qkey]?.hash ?? '';
}

describe('the seed’s lines', () => {
	it('makes the answers the owner’s, and the cleared ones history: rewritten by the developer, or moved', () => {
		const lines = seedLines(ANSWERS, questions);
		expect(lines.map((line) => [line.qkey, line.action, line.person.role, line.at, line.reason])).toEqual([
			['r2:A1.1', 'import', 'owner', IMPORTED_AT, FROM_PDF],
			['r2:A1.2', 'import', 'owner', IMPORTED_AT, FROM_PDF],
			['r2:B1.1', 'import-cleared', 'owner', IMPORTED_AT, FROM_PDF],
			['r2:B1.1', 'rewritten', 'developer', REWRITTEN_AT, 'rewritten in fuller words'],
			['r2:B6.4', 'import-cleared', 'owner', IMPORTED_AT, 'replaced by round 4 W1.4'],
		]);
		expect(lines[1]?.content).toEqual({
			ticked: ['ia', 'iib'],
			note: 'Both parts',
			status: null,
			statusNote: '',
			cells: {},
			qhash: hashOf('r2:A1.2'),
		});
		expect(IMPORTED_AT).toBe('2026-12-18T16:43:31.000Z');
		expect(REWRITTEN_AT).toBe('2026-12-23T06:50:00.000Z');
	});

	it('words a cleared entry without a reason', () => {
		const lines = seedLines(
			{
				answers: [],
				cleared: [
					{ id: 'B1.1', ticked: [], note: '' },
					{ id: 'B6.4', ticked: [], note: '' },
				],
			},
			questions,
		);
		expect(lines.map((line) => line.reason)).toEqual([FROM_PDF, null, FROM_PDF]);
	});

	it('names every entry it cannot load', () => {
		expect(() =>
			seedLines(
				{
					answers: [
						{ id: 'Z9', ticked: [], note: '' },
						{ id: 'A1.1', ticked: ['a', 'b'], note: '' },
					],
					cleared: [
						{ id: 'A1.1', ticked: [], note: '' },
						{ id: 'Y1', ticked: [], note: '' },
					],
				},
				questions,
			),
		).toThrow(
			'Not loaded: r2:Z9 is not a question; r2:A1.1: only one option may be ticked; r2:A1.1 is listed twice; r2:Y1 is not a question.',
		);
		expect(() => seedLines({ answers: 'none' }, questions)).toThrow();
	});
});

describe('running the seed', () => {
	it('loads once, and says so the second time', () => {
		const file = join(folder.dir, 'answers.json');
		writeFileSync(file, JSON.stringify(ANSWERS));
		const said: string[] = [];
		expect(
			runSeed(
				env,
				file,
				(line) => said.push(line),
				() => new Date('2026-12-23T10:00:00.000Z'),
			),
		).toBe(0);
		expect(runSeed(env, file, (line) => said.push(line))).toBe(0);
		expect(said).toEqual([
			`Loaded 2 answers by the owner and 2 cleared questions (1 rewritten) into ${join(env['PORTAL_ANSWERS_DATA_DIR'] ?? '', 'answers.db')}.`,
			'Already loaded (2026-12-23T10:00:00.000Z); nothing changed.',
		]);
		const store = AnswersStore.open(env['PORTAL_ANSWERS_DATA_DIR'] ?? '');
		const state = store.state();
		store.close();
		expect(Object.keys(state.answers)).toEqual(['r2:A1.1', 'r2:A1.2']);
		expect(state.answers['r2:A1.1']).toMatchObject({ by: 'owner', from: 'pdf', at: IMPORTED_AT });
		expect(state.rewritten).toEqual(['r2:B1.1']);
		expect(state.history).toEqual({ 'r2:A1.1': 1, 'r2:A1.2': 1, 'r2:B1.1': 2, 'r2:B6.4': 1 });
	});

	it('loads nothing over answers already given', () => {
		const file = join(folder.dir, 'answers.json');
		writeFileSync(file, JSON.stringify(ANSWERS));
		const store = AnswersStore.open(env['PORTAL_ANSWERS_DATA_DIR'] ?? '');
		store.save(
			'r2:A1.1',
			null,
			{ ticked: [], note: '', status: null, statusNote: '', cells: {}, qhash: 'h' },
			{ email: 'ca@example.test', role: 'ca', login: 'ca' },
			'2026-12-20T00:00:00.000Z',
		);
		store.close();
		const said: string[] = [];
		expect(runSeed(env, file, (line) => said.push(line))).toBe(1);
		expect(said).toEqual(['Not loaded: 1 of its questions already have answers or history (r2:A1.1).']);
	});

	it('refuses missing settings, a missing file and a file it cannot load', () => {
		const said: string[] = [];
		const log = (line: string) => void said.push(line);
		expect(runSeed({}, 'answers.json', log)).toBe(1);
		expect(runSeed(env, join(folder.dir, 'missing.json'), log)).toBe(1);
		const bad = join(folder.dir, 'bad.json');
		writeFileSync(bad, JSON.stringify({ answers: [{ id: 'Z9', ticked: [], note: '' }], cleared: [] }));
		expect(runSeed(env, bad, log)).toBe(1);
		expect(said[0]).toBe('Not loaded: set PORTAL_ANSWERS_DATA_DIR and PORTAL_ANSWERS_QUESTIONS.');
		expect(said[1]).toMatch(/ENOENT/);
		expect(said[2]).toBe('Not loaded: r2:Z9 is not a question.');
	});
});

describe('seedIfMain', () => {
	it('runs only when this file is the one run, and asks for the answers file', () => {
		const said: string[] = [];
		const exits: number[] = [];
		const io = { exit: (code: number) => void exits.push(code), log: (line: string) => void said.push(line) };
		const url = pathToFileURL('/x/dist/seed.js').href;
		expect(seedIfMain(undefined, url, env, [], io)).toBe(false);
		expect(seedIfMain('/x/dist/main.js', url, env, [], io)).toBe(false);
		expect(seedIfMain('/x/dist/seed.js', url, env, [], io)).toBe(true);
		expect(said).toEqual(['Usage: node dist/seed.js <answers.json>']);
		const file = join(folder.dir, 'answers.json');
		writeFileSync(file, JSON.stringify(ANSWERS));
		expect(seedIfMain('/x/dist/seed.js', url, env, [file], io)).toBe(true);
		expect(exits).toEqual([1, 0]);
		const store = AnswersStore.open(env['PORTAL_ANSWERS_DATA_DIR'] ?? '');
		expect(store.seedOnce(SEED_KEY, [], 'later')).toMatchObject({ kind: 'already' });
		store.close();
	});

	it('sets the process’s exit code and logs to the console', () => {
		const before = process.exitCode;
		seedIo.exit(3);
		expect(process.exitCode).toBe(3);
		process.exitCode = before;
		const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
		seedIo.log('hello');
		expect(said).toHaveBeenCalledWith('hello');
	});
});
