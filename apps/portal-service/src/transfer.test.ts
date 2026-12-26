import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CA, DEVELOPER, OWNER, emptyContent, sampleBoxes, sampleQuestions, tempFolder } from '../test/kit.js';
import type { QuestionsFile } from './questions.js';
import { type AnswerContent, AnswersStore } from './store.js';
import { type Transfer, exportAll, flatten, importProblems, transferSchema, unknownQuestions } from './transfer.js';

const AT = '2026-12-23T08:00:00.000Z';
const NOW = new Date('2026-12-24T08:00:00.000Z');

let questions: QuestionsFile;
let folder: ReturnType<typeof tempFolder>;
let stores: AnswersStore[];
beforeEach(async () => {
	questions = await sampleQuestions();
	folder = tempFolder();
	stores = [];
});
afterEach(() => {
	for (const store of stores) store.close();
	folder.remove();
});

function open(name: string): AnswersStore {
	const store = AnswersStore.open(join(folder.dir, name));
	stores.push(store);
	return store;
}

const content = (over: Partial<AnswerContent> = {}): AnswerContent => ({ ...emptyContent('h1'), ...over });

/** A Mac's answers file with every kind of line: the seed's, saves, an undo, comments, a reply and a resolve. */
function filledStore(): AnswersStore {
	const store = open('mac');
	store.seedOnce(
		'seed:test',
		[
			{
				qkey: 'r2:A1.1',
				action: 'import',
				content: content({ ticked: ['b'] }),
				person: OWNER,
				at: AT,
				reason: 'pdf',
			},
			{ qkey: 'r2:B1.1', action: 'import-cleared', content: content(), person: OWNER, at: AT, reason: 'pdf' },
			{ qkey: 'r2:B1.1', action: 'rewritten', content: content(), person: DEVELOPER, at: AT, reason: 'why' },
		],
		AT,
	);
	store.save('r2:A1.2', null, content({ ticked: ['ia'], qhash: 'old' }), CA, AT);
	store.save('r2:A1.2', 1, content({ ticked: ['ib'], status: 'final', cells: {} }), CA, AT);
	store.undo('r2:A1.2', 2, CA, AT, 'h1');
	store.save('r4:W1.4', null, content({ ticked: ['a'], note: 'Line one\nLine two' }), DEVELOPER, AT);
	store.addComment('r2:A1.1', 'Why (b)?', null, CA, AT);
	store.addComment('r4:W1.4', 'Agreed.', null, OWNER, AT);
	store.addComment('r2:A1.1', 'Gift cards.', 1, OWNER, AT);
	store.resolveComment(1, DEVELOPER, AT);
	return store;
}

describe('the JSON download', () => {
	it('holds every round’s answers, history (with each line’s words hash) and comments, by role and login', () => {
		const transfer = exportAll(filledStore(), questions, NOW);
		expect(transfer).toMatchObject({ exportedAt: NOW.toISOString(), seq: 9 });
		expect(transfer.rounds.map((round) => round.key)).toEqual(['r2', 'r4']);
		const [two, four] = transfer.rounds;
		expect(Object.keys(two?.answers ?? {})).toEqual(['r2:A1.1', 'r2:A1.2']);
		expect(two?.answers['r2:A1.1']).toMatchObject({ from: 'pdf', by: 'owner' });
		expect(two?.history['r2:A1.2']?.map((line) => [line.rev, line.action, line.qhash])).toEqual([
			[3, 'undo', 'old'],
			[2, 'save', 'h1'],
			[1, 'save', 'old'],
		]);
		expect(two?.comments['r2:A1.1']?.map((comment) => comment.id)).toEqual([1, 3]);
		expect(Object.keys(four?.comments ?? {})).toEqual(['r4:W1.4']);
		expect(two?.answers['r2:A1.1']).toMatchObject({ who: 'owner@example.test' });
		expect(JSON.stringify(transfer)).not.toMatch(/email/);
		expect(transferSchema.parse(JSON.parse(JSON.stringify(transfer)))).toEqual(transfer);
	});

	it('comes back into an empty answers file as it was: revisions, times, roles, comment ids and seq', () => {
		const transfer = exportAll(filledStore(), questions, NOW);
		const data = flatten(transfer);
		expect(unknownQuestions(data, questions)).toEqual([]);
		expect(importProblems(data)).toEqual([]);
		const server = open('server');
		expect(server.importAll(data, '2026-12-25T00:00:00.000Z')).toEqual({
			kind: 'imported',
			counts: { answers: 3, history: 7, comments: 3 },
		});
		expect(exportAll(server, questions, NOW)).toEqual(transfer);
		expect(server.state().rewritten).toEqual(['r2:B1.1']);
		// Nobody’s email came with it, so nobody can undo a restored save; new work goes on from the restored revision.
		expect(server.undo('r4:W1.4', 1, DEVELOPER, AT, 'h1')).toEqual({ kind: 'not_undoable' });
		expect(server.save('r4:W1.4', 1, content(), DEVELOPER, AT)).toMatchObject({ seq: 10, answer: { rev: 2 } });
		expect(server.addComment('r4:W1.4', 'More', 2, CA, AT)).toMatchObject({ comment: { id: 4, replyTo: 2 } });
		expect(server.importAll(data, AT)).toEqual({ kind: 'not_empty' });
	});

	it('brings the follow-up boxes with their answers; a download from before there were any has none', async () => {
		const mac = open('boxed');
		const boxes = await sampleBoxes();
		mac.setBoxes(boxes, AT);
		mac.save('r2:+B1.1', null, content({ ticked: ['a'], cells: { t0r0c1: '5007' } }), CA, AT);
		const transfer = exportAll(mac, questions, NOW);
		expect(transfer.boxes).toEqual(boxes);
		const data = flatten(transferSchema.parse(JSON.parse(JSON.stringify(transfer))));
		expect(unknownQuestions(data, questions)).toEqual([]);
		expect(unknownQuestions({ ...data, boxes: [] }, questions)).toEqual(['r2:+B1.1']);
		const server = open('boxed-server');
		expect(server.importAll(data, AT)).toMatchObject({ kind: 'imported' });
		expect(exportAll(server, questions, NOW)).toEqual(transfer);
		const { boxes: _boxes, ...before } = transfer;
		expect(transferSchema.parse(before).boxes).toEqual([]);
		const onlyBoxes = open('only-boxes');
		onlyBoxes.setBoxes(boxes, AT);
		expect(onlyBoxes.importAll(data, AT)).toEqual({ kind: 'not_empty' });
	});

	it('is refused into a file that holds only history or only a comment', () => {
		const data = flatten(exportAll(filledStore(), questions, NOW));
		const historyOnly = open('history-only');
		historyOnly.seedOnce(
			'seed:x',
			[{ qkey: 'r2:B1.1', action: 'rewritten', content: content(), person: DEVELOPER, at: AT, reason: null }],
			AT,
		);
		expect(historyOnly.importAll(data, AT)).toEqual({ kind: 'not_empty' });
		const commentOnly = open('comment-only');
		commentOnly.addComment('r2:A1.1', 'x', null, CA, AT);
		expect(commentOnly.importAll(data, AT)).toEqual({ kind: 'not_empty' });
	});
});

describe('checking a download before it is restored', () => {
	const answer = (qkey: string) => ({
		...content(),
		qkey,
		rev: 1,
		by: 'owner' as const,
		who: 'owner',
		at: AT,
		from: null,
	});
	const line = (rev: number) => ({
		...content(),
		rev,
		action: 'save' as const,
		by: 'owner' as const,
		who: 'owner',
		at: AT,
		reason: null,
	});
	const comment = (id: number, replyTo: number | null = null) => ({
		id,
		replyTo,
		text: 'x',
		by: 'ca' as const,
		who: 'ca',
		at: AT,
		resolved: null,
	});
	const transfer = (round: Partial<Transfer['rounds'][number]>): Transfer => ({
		exportedAt: AT,
		seq: 1,
		boxes: [],
		rounds: [{ key: 'r2', title: 'Rounds 2 and 3', answers: {}, history: {}, comments: {}, ...round }],
	});

	it('names the questions the page does not hold', () => {
		const data = flatten(
			transfer({
				answers: { 'r2:Gone': answer('r2:Elsewhere') },
				history: { 'r2:Old': [line(1)] },
				comments: { 'r2:Z9': [comment(1)], 'r2:A1.1': [comment(2)] },
			}),
		);
		expect(unknownQuestions(data, questions)).toEqual(['r2:Elsewhere', 'r2:Gone', 'r2:Old', 'r2:Z9']);
	});

	it('names an answer filed elsewhere or twice, a revision twice, a comment twice and a stray reply', () => {
		expect(importProblems(flatten(transfer({ answers: { 'r2:A1.1': answer('r2:A1.2') } })))).toEqual([
			'an answer is filed under another question',
		]);
		const round = (key: string) => ({
			key,
			title: key,
			answers: { 'r2:A1.1': answer('r2:A1.1') },
			history: {},
			comments: {},
		});
		const twice: Transfer = { exportedAt: AT, seq: 1, boxes: [], rounds: [round('r2'), round('r4')] };
		expect(importProblems(flatten(twice))).toEqual(['a question has two answers']);
		expect(
			importProblems(flatten(transfer({ history: { 'r2:A1.1': [line(1), line(1), line(0), line(0)] } }))),
		).toEqual(['a question has the same revision twice']);
		expect(
			importProblems(
				flatten(
					transfer({
						comments: {
							'r2:A1.1': [comment(1), comment(3, 1), comment(4, 9)],
							'r2:A1.2': [comment(1), comment(5, 1)],
						},
					}),
				),
			),
		).toEqual([
			'comment 1 is there twice',
			'comment 4 replies to a comment that is not before it on its question',
			'comment 5 replies to a comment that is not before it on its question',
		]);
	});
});
