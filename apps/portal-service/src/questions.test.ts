import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sampleBoxes, sampleQuestions, tempFolder } from '../test/kit.js';
import {
	type QuestionsFile,
	boxSchema,
	cellProblem,
	parseQuestions,
	readQuestionsFile,
	tickProblem,
	withBoxes,
} from './questions.js';

let questions: QuestionsFile;
let folder: ReturnType<typeof tempFolder>;
beforeEach(async () => {
	questions = await sampleQuestions();
	folder = tempFolder();
});
afterEach(() => folder.remove());

/** A question of the sample that is there. */
function question(key: string) {
	const found = questions.questions[key];
	if (found === undefined) throw new Error(`no ${key} in the sample`);
	return found;
}

describe('the questions file', () => {
	it('reads what live-questions.mjs writes: rounds, questions with options, parts and cells, and the links', () => {
		const file = join(folder.dir, 'questions.json');
		writeFileSync(file, JSON.stringify(questions));
		const read = readQuestionsFile(file);
		expect(read.rounds.map((round) => round.key)).toEqual(['r2', 'r4']);
		expect(Object.keys(read.questions)).toEqual(['r2:A1.1', 'r2:A1.2', 'r2:B1.1', 'r2:B6.4', 'r4:W1.4']);
		expect(question('r2:A1.2').options.map((option) => option.key)).toEqual(['ia', 'ib', 'iia', 'iib']);
		expect(question('r2:B1.1').cells).toEqual(['t0r0c1', 't0r0c2']);
		expect(read.links.moved).toEqual({ 'r2:B6.4': 'r4:W1.4' });
	});

	it('refuses a file that is not one', () => {
		expect(() => parseQuestions({ rounds: [], questions: {}, links: {} })).toThrow();
		expect(() => parseQuestions('text')).toThrow();
	});

	it('takes at most one ticked option per part, and only the question’s own options', () => {
		expect(tickProblem(question('r2:A1.1'), [])).toBeNull();
		expect(tickProblem(question('r2:A1.1'), ['b'])).toBeNull();
		expect(tickProblem(question('r2:A1.1'), ['a', 'b'])).toBe('only one option may be ticked');
		expect(tickProblem(question('r2:A1.1'), ['z'])).toMatch(/not one of this question/);
		expect(tickProblem(question('r2:A1.2'), ['ia', 'iib'])).toBeNull();
		expect(tickProblem(question('r2:A1.2'), ['ia', 'ib'])).toBe('only one option may be ticked in part (i)');
	});

	it('takes only the question’s own cells', () => {
		expect(cellProblem(question('r2:B1.1'), { t0r0c1: '5007' })).toBeNull();
		expect(cellProblem(question('r2:B1.1'), { t9r9c9: 'x' })).toMatch(/not one of this question/);
		expect(cellProblem(question('r2:A1.1'), {})).toBeNull();
	});
});

describe('follow-up boxes', () => {
	it('stand after the last of their own questions, and are questions like any other', async () => {
		const boxes = await sampleBoxes();
		const all = withBoxes(questions, boxes);
		const keys = all.rounds[0]?.sections.map((section) =>
			section.items.flatMap((item) => (item.kind === 'question' ? [item.key] : [])),
		);
		expect(keys).toEqual([
			['r2:A1.1', 'r2:A1.2', 'r2:+A1.1+A1.2'],
			['r2:B1.1', 'r2:+B1.1', 'r2:B6.4'],
		]);
		expect(all.questions['r2:+B1.1']?.id).toBe('Follow-up to B1.1');
		expect(tickProblem(boxes[1] as (typeof boxes)[number], ['b'])).toBeNull();
		expect(cellProblem(boxes[1] as (typeof boxes)[number], { t0r0c1: '5007' })).toBeNull();
		expect(withBoxes(questions, [])).toEqual(questions);
	});

	it('never take a question’s own key', async () => {
		const [box] = await sampleBoxes();
		expect(boxSchema.safeParse({ ...box, key: 'r2:A1.1' }).success).toBe(false);
	});
});
