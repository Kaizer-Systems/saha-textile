import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ROOT, sampleQuestions, tempFolder } from '../test/kit.js';
import type { QuestionsFile, Round } from './questions.js';
import type { Answer } from './store.js';
import { WORD_CODE, cellTag, isWordCode, loadWordCode, questionnaireOf, wordAnswers } from './word-export.js';

interface ReadBack {
	questions: { id: string; ticked: string[]; note: string; status: string; when: string; cells: unknown[] }[];
}
interface AnswersCode {
	readAnswers(file: Uint8Array): ReadBack;
}

let questions: QuestionsFile;
let folder: ReturnType<typeof tempFolder>;
beforeEach(async () => {
	questions = await sampleQuestions();
	folder = tempFolder();
});
afterEach(() => folder.remove());

function round(key: string): Round {
	const found = questions.rounds.find((candidate) => candidate.key === key);
	if (found === undefined) throw new Error(`no round ${key}`);
	return found;
}

const answer = (qkey: string, over: Partial<Answer> = {}): Answer => ({
	qkey,
	rev: 1,
	ticked: [],
	note: '',
	status: null,
	statusNote: '',
	cells: {},
	qhash: 'h',
	by: 'owner',
	who: 'owner',
	at: '2026-12-23T08:00:00.000Z',
	from: null,
	...over,
});

describe('the Word download', () => {
	it('loads the repo’s Word form builder, and refuses a file without one', async () => {
		expect(WORD_CODE).toBe(join(ROOT, 'scripts/ca-questionnaire/word.mjs'));
		expect(isWordCode(await loadWordCode())).toBe(true);
		const empty = join(folder.dir, 'empty.mjs');
		writeFileSync(empty, 'export const nothing = 1;\n');
		await expect(loadWordCode(empty)).rejects.toThrow(/no buildWord/);
		expect([5, null, {}, { buildWord: 1 }].map(isWordCode)).toEqual([false, false, false, false]);
	});

	it('turns live cell keys into the form’s cell tags', () => {
		expect(cellTag('t0r3c1')).toBe('1|4|2');
		expect(cellTag('t2r0c4')).toBe('3|1|5');
		expect(cellTag('row 1')).toBeNull();
	});

	it('rebuilds a round page in reading order, and refuses a round that lists a question the file lacks', () => {
		const sample = questionnaireOf(round('r2'), questions.questions);
		expect(sample.sections.map((section) => section.title)).toEqual(['A. First', 'B. Second']);
		expect(sample.sections[0]?.items).toMatchObject([
			{ kind: 'subsection', title: 'A1. Coins' },
			{ kind: 'paragraph', text: 'Coins never expire.' },
			{ kind: 'question', id: 'A1.1', text: 'How are coins treated?' },
			{ kind: 'question', id: 'A1.2' },
		]);
		const broken = { ...questions.questions };
		delete broken['r2:A1.1'];
		expect(() => questionnaireOf(round('r2'), broken)).toThrow(/lists a question the file does not hold/);
	});

	it('gives the form each round’s own answers, by question id', () => {
		const answers = {
			'r2:A1.1': answer('r2:A1.1', {
				ticked: ['b'],
				note: 'Yes',
				status: 'provisional',
				statusNote: 'by 15 Jan',
			}),
			'r2:B1.1': answer('r2:B1.1', { cells: { t0r0c1: '5007', odd: 'x' } }),
			'r4:W1.4': answer('r4:W1.4', { ticked: ['a'] }),
			'r2:Gone': answer('r2:Gone', { ticked: ['a'] }),
		};
		expect(wordAnswers(round('r2'), questions.questions, answers)).toEqual({
			'A1.1': { ticked: ['b'], note: 'Yes', status: 'provisional', when: 'by 15 Jan', cells: {} },
			'B1.1': { ticked: [], note: '', status: null, when: '', cells: { '1|1|2': '5007' } },
		});
		expect(Object.keys(wordAnswers(round('r4'), questions.questions, answers))).toEqual(['W1.4']);
	});

	it('writes a Word form the repo’s reader gives back the same answers from', async () => {
		const code = await loadWordCode();
		const answers = {
			'r2:A1.2': answer('r2:A1.2', { ticked: ['ia', 'iib'], note: 'Line one\nLine two', status: 'final' }),
			'r2:B1.1': answer('r2:B1.1', {
				cells: { t0r0c2: 'silk only' },
				status: 'out_of_scope',
				statusNote: 'our CA',
			}),
		};
		const file = code.buildWord(questionnaireOf(round('r2'), questions.questions), {
			title: 'Sample',
			answers: wordAnswers(round('r2'), questions.questions, answers),
		});
		const reader = (await import(
			pathToFileURL(join(ROOT, 'scripts/ca-questionnaire/answers.mjs')).href
		)) as AnswersCode;
		const back = reader.readAnswers(file).questions;
		expect(back.find((question) => question.id === 'A1.2')).toMatchObject({
			ticked: ['ia', 'iib'],
			note: 'Line one\nLine two',
			status: 'final',
		});
		expect(back.find((question) => question.id === 'B1.1')).toMatchObject({
			status: 'out_of_scope',
			when: 'our CA',
			cells: [{ table: '1', row: '1', column: '3', text: 'silk only' }],
		});
		expect(back.find((question) => question.id === 'A1.1')).toMatchObject({ ticked: [], note: '', status: '' });
	});
});
