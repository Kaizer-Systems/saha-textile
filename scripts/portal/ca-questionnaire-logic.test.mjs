// The live CA questionnaire's rules (apps/developer-portal/src/components/CaQuestionnaire/logic.ts), run by Node
// directly: the file has no imports and only types Node can strip.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
	EMPTY_DRAFT,
	STATUS_ORDER,
	counts,
	day,
	described,
	differs,
	draftOf,
	hasContent,
	hereLabel,
	inline,
	isAnswered,
	isEnough,
	named,
	optionName,
	pictureFor,
	restored,
	roleLabel,
	roleName,
	roundKeys,
	rowOf,
	sectionKeys,
	sectionParts,
	shows,
	spotOf,
	statusLabel,
	tick,
	when,
	withBoxes,
	wordsMissing,
} from '../../apps/developer-portal/src/components/CaQuestionnaire/logic.ts';

const links = { moved: { 'r2:B6.4': 'r4:W1.4' }, changes: {}, replaces: { 'r4:W1.4': ['r2:B6.4'] } };
const answer = (over = {}) => ({
	qkey: 'r2:A1.1',
	rev: 1,
	ticked: ['b'],
	note: '',
	status: null,
	statusNote: '',
	cells: {},
	qhash: 'h',
	by: 'owner',
	who: '',
	at: '2026-12-18T16:43:31.000Z',
	from: 'pdf',
	...over,
});
const question = {
	key: 'r2:B4.3',
	round: 'r2',
	id: 'B4.3',
	text: 'Two things',
	blocks: [],
	options: [
		{ key: 'ia', part: 'i', words: false },
		{ key: 'ib', part: 'i', words: false },
		{ key: 'iia', part: 'ii', words: false },
		{ key: 'iib', part: 'ii', words: true },
	],
	cells: [],
	hash: 'h',
};
const plain = {
	...question,
	options: [
		{ key: 'a', part: null, words: false },
		{ key: 'b', part: null, words: false },
		{ key: 'c', part: null, words: true },
	],
};
const live = {
	links,
	questions: Object.fromEntries(
		['r2:A1.1', 'r2:A1.2', 'r2:B6.4'].map((key) => [key, { ...plain, key, id: key.slice(3) }]),
	),
};

describe('what counts as answered', () => {
	it('an option, a note or a filled cell; nothing else', () => {
		assert.equal(hasContent(undefined), false);
		assert.equal(hasContent(EMPTY_DRAFT), false);
		assert.equal(hasContent({ ...EMPTY_DRAFT, note: '   ' }), false);
		assert.equal(hasContent({ ...EMPTY_DRAFT, cells: { t0r0c1: ' ' } }), false);
		assert.equal(hasContent({ ...EMPTY_DRAFT, ticked: ['a'] }), true);
		assert.equal(hasContent({ ...EMPTY_DRAFT, note: 'x' }), true);
		assert.equal(hasContent({ ...EMPTY_DRAFT, cells: { t0r0c1: '5%' } }), true);
	});

	it('a question round 4 moved counts as answered in its own round', () => {
		assert.equal(isAnswered('r2:B6.4', {}, live), true);
		assert.equal(isAnswered('r2:A1.1', { 'r2:A1.1': answer() }, live), true);
		assert.equal(isAnswered('r2:A1.1', { 'r2:A1.1': answer({ ticked: [] }) }, live), false);
		assert.equal(isAnswered('r2:A1.2', {}, live), false);
	});

	it('counts a round and its switch', () => {
		const got = counts(['r2:A1.1', 'r2:A1.2', 'r2:B6.4'], { 'r2:A1.1': answer() }, live);
		assert.deepEqual(got, { all: 3, answered: 2, unanswered: 1 });
	});
});

describe('an option that asks for words', () => {
	const list = (...texts) => ({
		kind: 'list',
		items: texts.map(([option, text, part = null]) => ({ level: 0, ordered: false, text, option, part })),
	});
	const asking = {
		...plain,
		blocks: [
			{ kind: 'paragraph', text: 'Read this.' },
			list(
				['a', '**(a) Yes.**'],
				['b', '**(b) No.**'],
				['c', '**(c) Another rule (Recommended).** Please write it.'],
			),
		],
	};
	const ticked = (key, over = {}) => ({ ...EMPTY_DRAFT, ticked: [key], ...over });

	it('needs a note or a filled cell beside its tick', () => {
		assert.equal(wordsMissing(asking, EMPTY_DRAFT), null);
		assert.equal(wordsMissing(asking, ticked('a')), null);
		assert.equal(wordsMissing(asking, ticked('c')).key, 'c');
		assert.equal(wordsMissing(asking, ticked('c', { note: ' ' })).key, 'c');
		assert.equal(wordsMissing(asking, ticked('c', { note: 'Ours.' })), null);
		assert.equal(wordsMissing(asking, ticked('c', { cells: { t0r0c1: '5%' } })), null);
	});

	it('leaves its question unanswered until it has them, except where the filled PDF was read', () => {
		assert.equal(isEnough(asking, answer({ ticked: ['c'], from: null })), false);
		assert.equal(isEnough(asking, answer({ ticked: ['c'], from: null, note: 'Ours.' })), true);
		assert.equal(isEnough(asking, answer({ ticked: ['c'], from: 'pdf' })), true);
		assert.equal(isEnough(asking, answer({ ticked: [], from: 'pdf' })), false);
		assert.equal(isEnough(asking, undefined), false);
		assert.equal(isEnough(undefined, answer()), false);
		const saved = { 'r2:A1.1': answer({ ticked: ['c'], from: null }) };
		assert.equal(isAnswered('r2:A1.1', saved, live), false);
		assert.equal(shows('r2:A1.1', 'unanswered', saved, live, new Set()), true);
	});

	it('is named as the page shows it', () => {
		const [yes, , another] = asking.options;
		assert.equal(optionName(asking, another), 'Option (c), Another rule,');
		assert.equal(optionName(asking, yes), 'Option (a), Yes,');
		const long = {
			...asking,
			blocks: [list(['a', `**(a) ${'A whole sentence of its own, and more. '.repeat(2)}**`])],
		};
		assert.equal(optionName(long, yes), 'Option (a)');
		assert.equal(optionName({ ...asking, blocks: [] }, yes), 'Option (a)');
		const parts = { ...question, blocks: [list(['b', '**(b) Custom.**', 'ii'])] };
		assert.equal(optionName(parts, parts.options[3]), 'Option (b) of part (ii), Custom,');
	});
});

describe('the switch', () => {
	const answers = { 'r2:A1.1': answer() };
	it('All shows everything; Answered and Unanswered split', () => {
		const none = new Set();
		assert.equal(shows('r2:A1.2', 'all', answers, live, none), true);
		assert.equal(shows('r2:A1.1', 'answered', answers, live, none), true);
		assert.equal(shows('r2:A1.2', 'answered', answers, live, none), false);
		assert.equal(shows('r2:A1.2', 'unanswered', answers, live, none), true);
		assert.equal(shows('r2:A1.1', 'unanswered', answers, live, none), false);
	});
	it('a card being changed, or held for its saved line, stays where it is', () => {
		assert.equal(shows('r2:A1.1', 'unanswered', answers, live, new Set(['r2:A1.1'])), true);
	});
});

describe('follow-up boxes', () => {
	const box = { ...plain, key: 'r2:+A1.1+A1.3', id: 'Follow-up to A1.1 and A1.3', of: ['r2:A1.1', 'r2:A1.3'] };
	const ask = (key) => ({ kind: 'question', key });
	const section = (id, items) => ({ id, title: id, items });
	const page = {
		...live,
		rounds: [
			{
				key: 'r2',
				title: 'Rounds 2 and 3',
				intro: [],
				sections: [
					section('a', [{ kind: 'subsection', title: 'A1' }, ask('r2:A1.1'), ask('r2:A1.2'), ask('r2:A1.3')]),
					section('b', [ask('r2:B6.4')]),
				],
			},
		],
	};

	it('stand before the first of their questions, and count as one more', () => {
		const all = withBoxes(page, [box]);
		assert.deepEqual(roundKeys(all.rounds[0]), [box.key, 'r2:A1.1', 'r2:A1.2', 'r2:A1.3', 'r2:B6.4']);
		assert.deepEqual(all.rounds[0].sections[0].items[0], { kind: 'subsection', title: 'A1' });
		assert.equal(all.questions[box.key], box);
		const saved = { 'r2:A1.1': answer() };
		assert.deepEqual(counts(roundKeys(all.rounds[0]), saved, all), { all: 5, answered: 2, unanswered: 3 });
		assert.equal(withBoxes(page, []), page);
	});

	it('draw their questions inside while they show; else each is a card of its own', () => {
		const spots = (showing) => ['r2:A1.1', 'r2:A1.2', 'r2:A1.3'].map((key) => spotOf(key, [box], () => showing));
		assert.deepEqual(spots(true), ['inside', 'card', 'pointer']);
		assert.deepEqual(spots(false), ['card', 'card', 'card']);
	});
});

describe('sections', () => {
	const round = {
		key: 'r2',
		title: 'Rounds 2 and 3',
		intro: [],
		sections: [
			{
				id: 'caq-r2-a',
				title: 'A',
				items: [
					{ kind: 'subsection', title: 'A1' },
					{ kind: 'question', key: 'r2:A1.1' },
					{ kind: 'block', block: { kind: 'paragraph', text: 'x' } },
				],
			},
			{ id: 'caq-r2-b', title: 'B', items: [{ kind: 'question', key: 'r2:B1.1' }] },
		],
	};
	it('keys in page order', () => {
		assert.deepEqual(sectionKeys(round.sections[0]), ['r2:A1.1']);
		assert.deepEqual(roundKeys(round), ['r2:A1.1', 'r2:B1.1']);
	});
	it('a section shows its opening, its headings and its closing texts, and a text no question follows', () => {
		const text = (words) => ({ kind: 'block', block: { kind: 'paragraph', text: words } });
		const heading = (title) => ({ kind: 'subsection', title });
		const ask = (key) => ({ kind: 'question', key });
		const section = {
			id: 'caq-r2-t',
			title: 'T. Templates',
			items: [text('Opening.'), heading('T1'), text('Of T1.'), ask('r2:T1.1'), heading('T2'), ask('r2:T2.1')],
		};
		const tells = { id: 'caq-r4-p', title: 'P. Follow-ups', items: [text('They are in round 2.')] };
		const only = (key) => (other) => other === key;
		assert.deepEqual(
			sectionParts(section, 'all', () => true),
			section.items,
		);
		assert.deepEqual(
			sectionParts(tells, 'all', () => true),
			tells.items,
		);
		assert.deepEqual(
			sectionParts(tells, 'unanswered', () => true),
			[],
		);
		assert.deepEqual(
			sectionParts(section, 'answered', () => false),
			[],
		);
		assert.deepEqual(sectionParts(section, 'unanswered', only('r2:T2.1')), [
			text('Opening.'),
			heading('T2'),
			ask('r2:T2.1'),
		]);
		assert.deepEqual(
			sectionParts(section, 'unanswered', () => true),
			section.items,
		);
	});
});

describe('drafts', () => {
	it('starts from the saved answer, or empty', () => {
		assert.deepEqual(draftOf(undefined), EMPTY_DRAFT);
		const saved = answer({ cells: { t0r0c1: 'x' } });
		const draft = draftOf(saved);
		assert.deepEqual(draft, { ticked: ['b'], note: '', status: null, statusNote: '', cells: { t0r0c1: 'x' } });
		draft.cells.t0r0c1 = 'changed';
		assert.equal(saved.cells.t0r0c1, 'x');
	});
	it('differs only on a real change; an emptied cell is no change', () => {
		const saved = answer({ cells: { t0r0c1: 'x' } });
		assert.equal(differs(draftOf(saved), saved), false);
		assert.equal(differs({ ...draftOf(saved), ticked: ['a'] }, saved), true);
		assert.equal(differs({ ...draftOf(saved), note: 'n' }, saved), true);
		assert.equal(differs({ ...draftOf(saved), status: 'final' }, saved), true);
		assert.equal(differs({ ...draftOf(saved), statusNote: 'by Friday' }, saved), true);
		assert.equal(differs({ ...draftOf(saved), cells: { t0r0c1: 'y' } }, saved), true);
		assert.equal(differs({ ...EMPTY_DRAFT, cells: { t0r0c1: '' } }, undefined), false);
		assert.equal(
			differs({ ...EMPTY_DRAFT, cells: { b: '1', a: '2' } }, answer({ ticked: [], cells: { a: '2', b: '1' } })),
			false,
		);
	});
	it('one tick per part, a second tick clears it, unknown keys do nothing', () => {
		assert.deepEqual(tick(question, [], 'ia'), ['ia']);
		assert.deepEqual(tick(question, ['ia'], 'ib'), ['ib']);
		assert.deepEqual(tick(question, ['ia'], 'iia'), ['ia', 'iia']);
		assert.deepEqual(tick(question, ['ia', 'iia'], 'ia'), ['iia']);
		assert.deepEqual(tick(question, ['ia'], 'zz'), ['ia']);
		assert.deepEqual(tick(plain, ['a'], 'b'), ['b']);
	});
});

describe('pictures', () => {
	const picture = (name) => ({ kind: 'picture', src: `/img/${name}-desktop.webp`, alt: name, text: name });
	it('have a file of their own for a tablet and a phone', () => {
		assert.equal(pictureFor('phone', picture('a').src), '/img/a-phone.webp');
		assert.equal(pictureFor('tablet', picture('a').src), '/img/a-tablet.webp');
	});
	it('that follow each other make one row, drawn where the first one stands', () => {
		const words = { kind: 'paragraph', text: 'words' };
		const blocks = [picture('a'), picture('b'), words, picture('c')];
		assert.deepEqual(
			blocks.map((_, at) => rowOf(blocks, at).map((one) => one.alt)),
			[['a', 'b'], [], [], ['c']],
		);
	});
});

describe('words', () => {
	it('people, statuses and who else is here', () => {
		assert.equal(roleLabel('ca'), 'the CA');
		assert.equal(roleName('developer'), 'Developer');
		assert.equal(statusLabel('out_of_scope'), 'Out of scope');
		assert.deepEqual(STATUS_ORDER, ['final', 'provisional', 'out_of_scope']);
		assert.equal(hereLabel(['ca'], 'ca'), 'nobody else');
		assert.equal(hereLabel(['ca', 'owner', 'owner'], 'ca'), 'the owner');
		assert.equal(hereLabel(['developer', 'owner', 'ca'], 'ca'), 'the developer and the owner');
		assert.equal(hereLabel(['developer', 'owner', 'ca'], 'developer'), 'the owner and the CA');
	});
	it('times in India time', () => {
		assert.equal(when('2026-12-23T10:32:00.000Z'), '23 Dec, 16:02');
		assert.equal(when('not a date'), '');
		assert.equal(day('2026-12-18T16:43:31.000Z'), '18 Dec');
	});
	it('the questionnaire marks, everything else escaped', () => {
		assert.equal(
			inline('**(a) A discount.** For: `x` < y & "z" [see](https://example.com)'),
			'<b>(a) A discount.</b> For: <code>x</code> &lt; y &amp; &quot;z&quot; see',
		);
	});
	it('a history line', () => {
		assert.equal(
			described({ ticked: ['a'], note: ' Agreed ', status: 'final' }),
			'chose (a), Final, wrote “Agreed”',
		);
		assert.equal(described({ ticked: [], note: '', status: null }), 'chose no option');
		assert.equal(described({ ticked: ['ia', 'iib'], note: '', status: null }), 'chose (ia) and (iib)');
	});
});

describe('people and their unsaved answers', () => {
	it('puts the login ID behind the role, when there is one', () => {
		assert.equal(named('the CA', 'ca@example.com'), 'the CA (ca@example.com)');
		assert.equal(named('the owner', ''), 'the owner');
	});

	it('brings back what the same login was writing when the portal locked', () => {
		const mine = { ...EMPTY_DRAFT, note: 'half an answer' };
		const kept = JSON.stringify({
			who: 'ca ca@example.com',
			drafts: { 'r2:A1.1': mine, 'r2:A1.2': mine, 'r2:gone': mine },
			bases: { 'r2:A1.1': 1, 'r2:gone': 2 },
		});
		const questions = { 'r2:A1.1': {}, 'r2:A1.2': {} };
		const saved = { 'r2:A1.1': answer(), 'r2:B1': answer({ qkey: 'r2:B1', rev: 7 }) };
		assert.deepEqual(restored(kept, 'ca ca@example.com', questions, saved), {
			drafts: { 'r2:A1.1': mine, 'r2:A1.2': mine },
			bases: { 'r2:A1.1': 1, 'r2:A1.2': null },
			conflicts: {},
		});
		const theirs = { 'r2:A1.1': answer({ rev: 2 }), 'r2:A1.2': answer({ qkey: 'r2:A1.2' }) };
		assert.deepEqual(restored(kept, 'ca ca@example.com', questions, theirs).conflicts, theirs);
	});

	it('leaves another person’s, nothing, and a damaged one alone', () => {
		assert.equal(restored(JSON.stringify({ who: 'owner x', drafts: {}, bases: {} }), 'ca y', {}, {}), null);
		assert.equal(restored(null, 'ca y', {}, {}), null);
		assert.equal(restored('{', 'ca y', {}, {}), null);
	});
});
