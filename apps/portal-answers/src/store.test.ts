import { statSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CA, DEVELOPER, OWNER, emptyContent, tempFolder } from '../test/kit.js';
import { type AnswerContent, AnswersStore, type SeedLine } from './store.js';

const AT = '2026-12-23T08:00:00.000Z';
const LATER = '2026-12-23T09:00:00.000Z';

let folder: ReturnType<typeof tempFolder>;
let store: AnswersStore;
beforeEach(() => {
	folder = tempFolder();
	store = AnswersStore.open(join(folder.dir, 'data'));
});
afterEach(() => {
	store.close();
	folder.remove();
});

const content = (over: Partial<AnswerContent> = {}): AnswerContent => ({ ...emptyContent('h1'), ...over });

describe('the answers file', () => {
	it('is created readable by its owner only, and opening it again changes nothing', () => {
		const file = join(folder.dir, 'data', 'answers.db');
		expect(statSync(file).mode & 0o777).toBe(0o600);
		store.save('r2:A1.1', null, content({ ticked: ['b'] }), OWNER, AT);
		store.close();
		store = AnswersStore.open(join(folder.dir, 'data'));
		expect(store.current('r2:A1.1')?.ticked).toEqual(['b']);
		expect(store.seq()).toBe(1);
	});
});

describe('saving answers', () => {
	it('saves a first answer, then the next on top of the revision it saw', () => {
		expect(store.seq()).toBe(0);
		expect(store.current('r2:A1.1')).toBeNull();
		const first = store.save('r2:A1.1', null, content({ ticked: ['b'], note: 'Yes' }), OWNER, AT);
		expect(first).toEqual({
			kind: 'saved',
			seq: 1,
			answer: {
				qkey: 'r2:A1.1',
				rev: 1,
				ticked: ['b'],
				note: 'Yes',
				status: null,
				statusNote: '',
				cells: {},
				qhash: 'h1',
				by: 'owner',
				at: AT,
				from: null,
			},
		});
		const second = store.save(
			'r2:A1.1',
			1,
			content({ status: 'provisional', statusNote: 'by 15 Jan', cells: { t0r0c1: '5007' } }),
			CA,
			LATER,
		);
		expect(second).toMatchObject({ kind: 'saved', seq: 2, answer: { rev: 2, by: 'ca', status: 'provisional' } });
		expect(store.current('r2:A1.1')).toMatchObject({ rev: 2, statusNote: 'by 15 Jan', cells: { t0r0c1: '5007' } });
	});

	it('answers the current one instead of writing over a save not seen', () => {
		store.save('r2:A1.1', null, content({ ticked: ['a'] }), OWNER, AT);
		const stale = store.save('r2:A1.1', null, content({ ticked: ['c'] }), CA, LATER);
		expect(stale).toMatchObject({ kind: 'conflict', current: { rev: 1, ticked: ['a'] } });
		expect(store.save('r2:A1.2', 3, content(), CA, LATER)).toEqual({ kind: 'conflict', current: null });
		expect(store.seq()).toBe(1);
	});

	it('records an empty answer like any other', () => {
		store.save('r2:A1.1', null, content({ ticked: ['a'] }), OWNER, AT);
		expect(store.save('r2:A1.1', 1, content(), OWNER, LATER)).toMatchObject({
			answer: { rev: 2, ticked: [], note: '' },
		});
		expect(store.history('r2:A1.1').map((line) => line.rev)).toEqual([2, 1]);
	});
});

describe('undoing a save', () => {
	it('puts back the answer before the person’s own last save, as a new revision', () => {
		store.save('r2:A1.1', null, content({ ticked: ['a'], qhash: 'old' }), OWNER, AT);
		store.save('r2:A1.1', 1, content({ ticked: ['b'] }), CA, AT);
		const undone = store.undo('r2:A1.1', 2, CA, LATER, 'h9');
		expect(undone).toMatchObject({
			kind: 'undone',
			seq: 3,
			answer: { rev: 3, ticked: ['a'], qhash: 'old', by: 'ca' },
		});
		expect(store.history('r2:A1.1').map((line) => line.action)).toEqual(['undo', 'save', 'save']);
	});

	it('leaves the question unanswered when the save undone was its first', () => {
		store.save('r2:A1.1', null, content({ ticked: ['a'] }), OWNER, AT);
		expect(store.undo('r2:A1.1', 1, OWNER, LATER, 'h9')).toMatchObject({
			answer: { rev: 2, ticked: [], note: '', status: null, cells: {}, qhash: 'h9', from: null },
		});
	});

	it('refuses someone else’s save, an undo, a stale revision and a question with no answer', () => {
		store.save('r2:A1.1', null, content({ ticked: ['a'] }), OWNER, AT);
		expect(store.undo('r2:A1.1', 1, CA, LATER, 'h1')).toEqual({ kind: 'not_undoable' });
		expect(store.undo('r2:A1.1', 7, OWNER, LATER, 'h1')).toMatchObject({ kind: 'conflict', current: { rev: 1 } });
		expect(store.undo('r2:B1.1', 1, OWNER, LATER, 'h1')).toEqual({ kind: 'conflict', current: null });
		store.undo('r2:A1.1', 1, OWNER, LATER, 'h1');
		expect(store.undo('r2:A1.1', 2, OWNER, LATER, 'h1')).toEqual({ kind: 'not_undoable' });
	});
});

describe('comments', () => {
	it('adds comments and replies, oldest first, and counts the open ones', () => {
		const first = store.addComment('r2:A1.1', 'Why (b)?', null, CA, AT);
		expect(first).toEqual({
			kind: 'added',
			seq: 1,
			counts: { total: 1, open: 1 },
			comment: { id: 1, replyTo: null, text: 'Why (b)?', by: 'ca', at: AT, resolved: null },
		});
		const reply = store.addComment('r2:A1.1', 'Gift cards.', 1, OWNER, LATER);
		expect(reply).toMatchObject({ counts: { total: 2, open: 2 }, comment: { id: 2, replyTo: 1, by: 'owner' } });
		expect(store.comments('r2:A1.1').map((comment) => comment.id)).toEqual([1, 2]);
		expect(store.counts('r2:B1.1')).toEqual({ total: 0, open: 0 });
	});

	it('refuses a reply to a comment that is not on the same question', () => {
		store.addComment('r2:A1.1', 'One', null, CA, AT);
		expect(store.addComment('r2:B1.1', 'Reply', 1, CA, AT)).toEqual({ kind: 'no_parent' });
		expect(store.addComment('r2:A1.1', 'Reply', 9, CA, AT)).toEqual({ kind: 'no_parent' });
		expect(store.seq()).toBe(1);
	});

	it('resolves a comment once; resolving it again or a missing one changes nothing', () => {
		store.addComment('r2:A1.1', 'One', null, CA, AT);
		expect(store.resolveComment(1, DEVELOPER, LATER)).toEqual({
			kind: 'resolved',
			qkey: 'r2:A1.1',
			seq: 2,
			counts: { total: 1, open: 0 },
			comment: { id: 1, replyTo: null, text: 'One', by: 'ca', at: AT, resolved: { by: 'developer', at: LATER } },
		});
		expect(store.resolveComment(1, OWNER, '2027-01-01T00:00:00.000Z')).toMatchObject({
			seq: null,
			comment: { resolved: { by: 'developer', at: LATER } },
		});
		expect(store.resolveComment(5, OWNER, LATER)).toEqual({ kind: 'missing' });
	});
});

describe('the whole state', () => {
	it('holds every answer, history count, comment count and rewritten question, and everything by question', () => {
		store.save('r2:A1.1', null, content({ ticked: ['a'] }), OWNER, AT);
		store.save('r2:A1.1', 1, content({ ticked: ['b'] }), OWNER, AT);
		store.save('r4:W1.4', null, content(), DEVELOPER, AT);
		store.addComment('r2:A1.1', 'One', null, CA, AT);
		store.addComment('r2:A1.1', 'Two', null, CA, AT);
		store.resolveComment(1, CA, AT);
		const state = store.state();
		expect(Object.keys(state.answers)).toEqual(['r2:A1.1', 'r4:W1.4']);
		expect(state).toMatchObject({
			seq: 6,
			history: { 'r2:A1.1': 2, 'r4:W1.4': 1 },
			comments: { 'r2:A1.1': { total: 2, open: 1 } },
			rewritten: [],
		});
		expect(Object.keys(store.allHistory())).toEqual(['r4:W1.4', 'r2:A1.1']);
		expect(store.allHistory()['r2:A1.1']?.map((line) => line.rev)).toEqual([2, 1]);
		expect(store.allComments()['r2:A1.1']?.map((comment) => comment.text)).toEqual(['One', 'Two']);
	});
});

describe('a seed', () => {
	const lines: SeedLine[] = [
		{
			qkey: 'r2:A1.1',
			action: 'import',
			content: content({ ticked: ['b'] }),
			person: OWNER,
			at: AT,
			reason: 'pdf',
		},
		{
			qkey: 'r2:A1.2',
			action: 'import-cleared',
			content: content({ note: 'old' }),
			person: OWNER,
			at: AT,
			reason: 'pdf',
		},
		{
			qkey: 'r2:A1.2',
			action: 'rewritten',
			content: content({ note: 'old' }),
			person: DEVELOPER,
			at: LATER,
			reason: 'why',
		},
	];

	it('writes its answers and history once, marks them as from the PDF, and lists the rewritten questions', () => {
		expect(store.seedOnce('seed:test', lines, LATER)).toEqual({ kind: 'loaded', seq: 1 });
		const state = store.state();
		expect(state.answers['r2:A1.1']).toMatchObject({ rev: 1, by: 'owner', from: 'pdf' });
		expect(state.answers['r2:A1.2']).toBeUndefined();
		expect(state.history).toEqual({ 'r2:A1.1': 1, 'r2:A1.2': 2 });
		expect(state.rewritten).toEqual(['r2:A1.2']);
		expect(store.history('r2:A1.2')).toMatchObject([
			{ rev: 0, action: 'rewritten', by: 'developer', reason: 'why', note: 'old' },
			{ rev: 0, action: 'import-cleared', by: 'owner', reason: 'pdf' },
		]);
		expect(store.seedOnce('seed:test', lines, LATER)).toEqual({ kind: 'already', at: LATER });
		store.save('r2:A1.1', 1, content({ ticked: ['c'] }), CA, LATER);
		expect(store.current('r2:A1.1')?.from).toBeNull();
	});

	it('never writes over an answer, and writes nothing when one line cannot be written', () => {
		store.save('r2:A1.2', null, content(), CA, AT);
		expect(store.seedOnce('seed:test', lines, LATER)).toEqual({ kind: 'busy', qkeys: ['r2:A1.2'] });
		const twice = [lines[0], lines[0]] as SeedLine[];
		expect(() => store.seedOnce('seed:other', twice, LATER)).toThrow();
		expect(store.current('r2:A1.1')).toBeNull();
		expect(store.seq()).toBe(1);
	});
});
