import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { expectOnce, expectOneWinner, isDuplicateKeyError, raceAtOnce } from './race.mjs';

/** The race helpers (NCOPY-DESIGN §3.3): N callers at once, exactly one winner, one effect. */

/** A store with one atomic claim per id, the way a conditional MongoDB update behaves. */
function claimStore() {
	const holders = new Map();
	return {
		holders,
		async claim(id, holder) {
			await Promise.resolve();
			if (holders.has(id)) return null;
			holders.set(id, holder);
			return { id, holder };
		},
	};
}

const duplicate = () => Object.assign(new Error('E11000 duplicate key error collection: x'), { code: 11000 });

describe('isDuplicateKeyError', () => {
	test('MongoDB’s duplicate key answer by code, by message, or as the cause of another error', () => {
		assert.equal(isDuplicateKeyError({ code: 11000 }), true);
		assert.equal(isDuplicateKeyError({ code: 11001 }), true);
		assert.equal(isDuplicateKeyError(new Error('E11000 duplicate key error index: once')), true);
		assert.equal(isDuplicateKeyError(new Error('saving failed', { cause: duplicate() })), true);
		assert.equal(isDuplicateKeyError(new Error('timed out')), false);
		assert.equal(isDuplicateKeyError(null), false);
		assert.equal(isDuplicateKeyError('E11000'), false);
	});
});

describe('raceAtOnce', () => {
	test('lets every caller go together and reports how each ended, in caller order', async () => {
		const started = [];
		const results = await raceAtOnce(3, async (index) => {
			started.push(index);
			if (index === 1) throw new Error('refused');
			return index * 10;
		});
		assert.deepEqual(started, [0, 1, 2]);
		assert.deepEqual(results[0], { index: 0, ok: true, value: 0 });
		assert.equal(results[1].ok, false);
		assert.equal(results[1].error.message, 'refused');
		assert.deepEqual(results[2], { index: 2, ok: true, value: 20 });
	});

	test('a caller that throws at once is reported like one that rejects', async () => {
		const results = await raceAtOnce(2, (index) => {
			if (index) throw new Error('at once');
			return 'made';
		});
		assert.deepEqual(
			results.map((result) => result.ok),
			[true, false],
		);
	});

	test('needs two callers or more', async () => {
		await assert.rejects(
			raceAtOnce(1, () => 1),
			/two callers or more, not 1/,
		);
		await assert.rejects(
			raceAtOnce(2.5, () => 1),
			RangeError,
		);
	});
});

describe('expectOneWinner', () => {
	test('passes when one caller gets the claim and the others get nothing', async () => {
		const store = claimStore();
		const { winner, results } = await expectOneWinner(5, (index) => store.claim('msg_1', `copy-${index}`));
		assert.equal(results.length, 5);
		assert.equal(store.holders.get('msg_1'), winner.value.holder);
	});

	test('a duplicate key answer is a fair loss; other errors and `lost` decide the rest', async () => {
		await expectOneWinner(3, async (index) => {
			if (index > 0) throw duplicate();
			return 'made';
		});
		const conflict = new Error('already placed');
		await expectOneWinner(
			2,
			async (index) => {
				if (index) throw conflict;
				return 'placed';
			},
			{ lost: (error) => error === conflict },
		);
		await assert.rejects(
			expectOneWinner(2, async (index) => {
				if (index) throw new Error('connection reset');
				return 'made';
			}),
			/caller 1 of 2 failed instead of losing quietly: connection reset/,
		);
		await assert.rejects(
			expectOneWinner(2, async (index) => {
				if (index) throw 'plain words';
				return 'made';
			}),
			/caller 1 of 2 failed instead of losing quietly: plain words/,
		);
	});

	test('fails when every caller wins or none does; `won` decides what a win is', async () => {
		await assert.rejects(
			expectOneWinner(2, () => ({ claimed: true })),
			/expected exactly one winner of 2 callers, got 2/,
		);
		await assert.rejects(
			expectOneWinner(3, () => null),
			/expected exactly one winner of 3 callers, got 0/,
		);
		const { winner } = await expectOneWinner(2, (index) => ({ made: index === 0 }), {
			won: (value) => value.made,
		});
		assert.equal(winner.index, 0);
	});
});

describe('expectOnce', () => {
	test('one effect passes; none or two fail with what was counted', async () => {
		await expectOnce(() => 1);
		await expectOnce(async () => 1, 'card');
		await assert.rejects(
			expectOnce(() => 2, 'sold gift card for the line'),
			/expected one sold gift card for the line, found 2/,
		);
		await assert.rejects(
			expectOnce(async () => 0),
			/expected one effect, found 0/,
		);
	});
});
