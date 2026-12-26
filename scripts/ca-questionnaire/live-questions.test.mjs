import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
	LINKS_FILE,
	ROUNDS,
	fillCells,
	liveQuestions,
	main,
	needsWords,
	questionHash,
	questionKey,
	readLinks,
	readRound,
} from './live-questions.mjs';

const PAGE = `---
title: 'Sample'
---

**How to answer.** Tick one.

## A. First

### A1. Coins

Coins never expire.

**A1.1** How is that treated?

- **(a) A discount.**
- **(b) A payment (Recommended).**
- **(c) Custom.**

**A1.2** Fill in.

| Item | Rate |
| --- | --- |
| Saree |  |
| Fabric | 5% |

## Second with no letter

**B4.3** Two things.

(i) First thing.

- **(a) One.**
- **(b) Two.**

(ii) Second thing.

- **(a) Three.**
`;
const ROUND4 = `## W. Invoicing

**W1.4** Replaces.

- **(a) Yes.**
`;

/** The words of a text, its Markdown marks left out. */
const wordsOf = (text) => text.replace(/\]\([^)]+\)/g, ' ').match(/[\p{L}\p{N}₹%]+/gu) ?? [];

/** Every word of a round page a reader sees, read here line by line and not with the questionnaire's own reader. */
function pageWords(source) {
	return wordsOf(
		source
			.replace(/^---\n[\s\S]*?\n---\n/, '')
			.replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
			.replace(/^\s*[0-9]+\.\s/gm, ''),
	);
}

/** Every word the portal has of a round: its opening, then each section's title and items in page order. */
function portalWords({ round, questions }) {
	const block = (one) => {
		if (one.kind === 'paragraph') return [one.text];
		if (one.kind === 'picture') return [one.alt, one.text];
		if (one.kind === 'list') return one.items.map((item) => item.text);
		return [...one.head, ...one.rows.flat()];
	};
	const item = (one) => {
		if (one.kind === 'subsection') return [one.title];
		if (one.kind === 'block') return block(one.block);
		const { id, text, blocks } = questions[one.key];
		return [id, text, ...blocks.flatMap(block)];
	};
	return wordsOf(
		[
			...round.intro.flatMap(block),
			...round.sections.flatMap((one) => [one.title, ...one.items.flatMap(item)]),
		].join('\n'),
	);
}

describe('live questions', () => {
	it('keys, options with parts, fill-in cells, sections and blocks in page order', () => {
		const { round, questions } = readRound({ key: 'r2', title: 'Rounds 2 and 3', file: 'x.mdx' }, PAGE);
		assert.equal(questionKey('r2', 'A1.1'), 'r2:A1.1');
		assert.deepEqual(Object.keys(questions), ['r2:A1.1', 'r2:A1.2', 'r2:B4.3']);
		assert.deepEqual(questions['r2:A1.1'].options, [
			{ key: 'a', part: null, words: false },
			{ key: 'b', part: null, words: false },
			{ key: 'c', part: null, words: true },
		]);
		assert.deepEqual(
			questions['r2:B4.3'].options.map((o) => o.key),
			['ia', 'ib', 'iia'],
		);
		assert.deepEqual(questions['r2:A1.2'].cells, ['t0r0c1']);
		assert.equal(questions['r2:A1.1'].hash.length, 16);
		assert.equal(round.intro.length, 1);
		assert.deepEqual(
			round.sections.map((s) => s.id),
			['caq-r2-a', 'caq-r2-s2'],
		);
		assert.deepEqual(
			round.sections[0].items.map((i) => i.kind),
			['subsection', 'block', 'question', 'question'],
		);
	});

	it('the portal has every word of the round pages, in the same order, and nothing else', () => {
		for (const round of ROUNDS) {
			const source = readFileSync(new URL(`../../${round.file}`, import.meta.url), 'utf8');
			const page = pageWords(source);
			const portal = portalWords(readRound(round, source));
			const at = page.findIndex((word, i) => word !== portal[i]);
			assert.equal(at, -1, `${round.file}: …${page.slice(Math.max(0, at - 8), at + 8).join(' ')}…`);
			assert.equal(portal.length, page.length);
		}
	});

	it('an option that asks for words says so; one that asks only to confirm does not', () => {
		for (const text of [
			'**(c) Custom.**',
			'**(c) Custom.** Please describe it.',
			'**(b) Another rule.** Please write in the box which date decides the rate.',
			'**(a) The owner (Recommended).** Please write the phone number. For: fastest.',
			'**(a) A rounding rule.** Please also say which half takes the odd paisa.',
			'**(b) Not confirmed.** What it means for us: please explain. Against: none.',
		])
			assert.equal(needsWords(text), true, text);
		for (const text of [
			'**(a) Customised garments.**',
			'**(a) None.** Against: please confirm in writing.',
			'**(b) ₹900.** Please confirm, if so.',
			'**(a) A share of the advance.** For: simple. Against: please say when it is wrong.',
		])
			assert.equal(needsWords(text), false, text);
	});

	it('the hash follows the words', () => {
		const a = { text: 'x', blocks: [] };
		assert.equal(questionHash(a), questionHash({ text: 'x', blocks: [] }));
		assert.notEqual(questionHash(a), questionHash({ text: 'y', blocks: [] }));
		assert.deepEqual(
			fillCells({
				blocks: [
					{ kind: 'paragraph', text: 'p' },
					{
						kind: 'table',
						head: ['a', 'b'],
						rows: [
							['', ''],
							['x', ''],
						],
					},
					{ kind: 'table', head: ['a', 'b'], rows: [['y', '']] },
				],
			}),
			['t0r0c1', 't0r1c1', 't1r0c1'],
		);
	});

	it('refuses a page whose ids repeat', () => {
		assert.throws(
			() => readRound({ key: 'r2', title: 't', file: 'x.mdx' }, `## A. a\n\n**A1** one\n\n**A1** two\n`),
			/x\.mdx: question A1 appears twice/,
		);
	});

	it('links are checked and turned round', () => {
		const questions = { 'r2:B6.4': {}, 'r4:W1.4': {}, 'r2:B5.6': {} };
		const links = readLinks({ moved: { 'r2:B6.4': 'r4:W1.4' }, changes: { 'r2:B5.6': 'r4:W1.4' } }, questions);
		assert.deepEqual(links.replaces, { 'r4:W1.4': ['r2:B6.4', 'r2:B5.6'] });
		assert.deepEqual(readLinks({}, questions), { moved: {}, changes: {}, replaces: {} });
		assert.throws(() => readLinks({ moved: { 'r2:X': 'r4:W1.4' } }, questions), /no question r2:X/);
		assert.throws(() => readLinks({ changes: { 'r2:B6.4': 'r4:Z' } }, questions), /no question r4:Z/);
	});

	it('reads both rounds and the links from the files it is given', () => {
		const files = {
			[ROUNDS[0].file]: PAGE.replace('**A1.2**', '**B6.4**'),
			[ROUNDS[1].file]: ROUND4,
			[LINKS_FILE]: JSON.stringify({ moved: { 'r2:B6.4': 'r4:W1.4' } }),
		};
		const live = liveQuestions((file) => files[file]);
		assert.deepEqual(
			live.rounds.map((r) => r.key),
			['r2', 'r4'],
		);
		assert.deepEqual(live.links.replaces, { 'r4:W1.4': ['r2:B6.4'] });
	});

	it('the real round pages read without problems', () => {
		const live = liveQuestions();
		assert.ok(Object.keys(live.questions).length > 300);
		for (const [from, to] of Object.entries(live.links.moved))
			assert.ok(live.questions[from] && live.questions[to]);
	});

	it('the command writes the file, or says how to use it', () => {
		const log = [];
		const written = [];
		assert.equal(main([], { log: (m) => log.push(m), write: () => {} }), 1);
		assert.match(log[0], /Usage/);
		assert.equal(
			main(['/tmp/live-test.json'], { log: (m) => log.push(m), write: (f, d) => written.push([f, d]) }),
			0,
		);
		assert.equal(written.length, 1);
		assert.match(log[1], /questions in 2 rounds/);
	});

	it('the command on its own writes the real questions file', () => {
		const out = join(mkdtempSync(join(tmpdir(), 'live-questions-')), 'live.json');
		assert.equal(main([out]), 0);
		assert.ok(Object.keys(JSON.parse(readFileSync(out, 'utf8')).questions).length > 300);
	});
});
