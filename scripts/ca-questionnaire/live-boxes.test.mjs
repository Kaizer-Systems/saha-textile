import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { boxQuestions } from './live-boxes.mjs';
import { readRound } from './live-questions.mjs';

const PAGE = `---
title: 'Sample'
---

## A. First

**A1.1** One.

- **(a) Yes.**

**A1.2** Two.

- **(a) Yes.**

**A1.3** Three.

- **(a) Yes.**

**B6.4** Moved.

- **(a) Yes.**
`;
const two = readRound({ key: 'r2', title: 'Rounds 2 and 3', file: 'x' }, PAGE);
const four = readRound({ key: 'r4', title: 'Round 4', file: 'y' }, '## W. New\n\n**W1.4** New.\n\n- **(a) Yes.**\n');
const live = {
	rounds: [two.round, four.round],
	questions: { ...two.questions, ...four.questions },
	links: { moved: { 'r2:B6.4': 'r4:W1.4' }, changes: {}, replaces: {} },
};
const more = {
	of: ['r2:A1.2'],
	tone: 'more',
	text: 'Who?',
	why: 'No name was written.',
	need: 'A name.',
	table: { head: ['Detail', 'Value'], rows: [['Name', '']] },
	options: [
		['The one in the table.', 'For: exact.'],
		['Something else.', 'Please write it in the box.'],
	],
};
const conflict = {
	of: ['r2:A1.3', 'r2:A1.1'],
	tone: 'conflict',
	text: 'Which?',
	why: 'They differ.',
	options: [['As A1.1.', '']],
};

describe('the follow-up boxes', () => {
	it('become questions of their own, in page order, with what the page draws and the Word form prints', () => {
		const [red, yellow] = boxQuestions([more, conflict], live);
		assert.deepEqual(
			{ ...red, hash: undefined },
			{
				key: 'r2:+A1.1+A1.3',
				round: 'r2',
				id: 'Follow-up to A1.1 and A1.3',
				text: 'Which?',
				blocks: [
					{ kind: 'paragraph', text: '**Why these two don’t agree.** They differ.' },
					{
						kind: 'list',
						items: [{ level: 0, ordered: false, text: '**(a) As A1.1.**', option: 'a', part: null }],
					},
				],
				options: [{ key: 'a', part: null, words: false }],
				cells: [],
				hash: undefined,
				of: ['r2:A1.1', 'r2:A1.3'],
				tone: 'conflict',
				why: 'They differ.',
				need: '',
			},
		);
		assert.equal(yellow.key, 'r2:+A1.2');
		assert.equal(yellow.id, 'Follow-up to A1.2');
		assert.deepEqual(yellow.cells, ['t0r0c1']);
		assert.deepEqual(
			yellow.options.map((option) => option.words),
			[false, true],
		);
		assert.deepEqual(
			yellow.blocks.map((block) => block.text ?? block.kind),
			[
				'**Why this answer isn’t enough yet.** No name was written.',
				'**What we still need.** A name.',
				'table',
				'list',
			],
		);
		assert.match(yellow.hash, /^[0-9a-f]{16}$/);
		assert.notEqual(boxQuestions([{ ...more, why: 'Other words.' }], live)[0].hash, yellow.hash);
	});

	it('can hold more than two questions that disagree', () => {
		const [box] = boxQuestions([{ ...conflict, of: ['r2:A1.1', 'r2:A1.2', 'r2:A1.3'] }], live);
		assert.equal(box.id, 'Follow-up to A1.1, A1.2 and A1.3');
		assert.equal(box.blocks[0].text, '**Why these answers don’t agree.** They differ.');
	});

	it('are refused with a reason when they cannot be drawn', () => {
		const refused = (box, reason) =>
			assert.throws(() => boxQuestions([box], live), { message: `Box 1 ${reason}.` });
		assert.throws(() => boxQuestions({}, live), /not a list of boxes/);
		refused(null, 'names no question');
		refused({ ...more, of: [] }, 'names no question');
		refused({ ...more, of: ['r2:Z9'] }, 'names questions that are not on the page (r2:Z9)');
		refused({ ...more, of: ['r2:A1.1', 'r4:W1.4'] }, 'holds questions of two rounds');
		refused({ ...more, of: ['r2:B6.4'] }, 'holds a question round 4 moved (r2:B6.4)');
		refused({ ...more, of: ['r2:A1.1', 'r2:A1.1'] }, 'holds a question that is in a box already (r2:A1.1)');
		assert.throws(() => boxQuestions([more, more], live), {
			message: 'Box 2 holds a question that is in a box already (r2:A1.2).',
		});
		refused({ ...more, tone: 'blue' }, 'needs a tone: conflict or more');
		refused({ ...more, tone: 'conflict' }, 'needs two questions to disagree');
		refused({ ...more, why: ' ' }, 'needs its question (text) and why it is there (why)');
		refused({ ...more, need: '' }, 'has an empty need');
		refused({ ...more, table: null }, 'has a table without a head or rows');
		refused({ ...more, table: { head: ['A'], rows: [] } }, 'has a table without a head or rows');
		refused({ ...more, table: { head: ['A', 'B'], rows: [['x']] } }, 'has a table row that does not fit its head');
		refused({ ...more, options: [] }, 'needs options, each a name and what it means');
		refused({ ...more, options: [['Yes.']] }, 'needs options, each a name and what it means');
	});
});
