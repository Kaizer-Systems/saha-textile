/**
 * Concurrency tests per claim (NCOPY-DESIGN §3.3): run N callers of a claim, a keyed effect or a "once per" write at
 * the same moment, the way N copies would, and assert that exactly one wins and the effect happened once.
 *
 * Plain JavaScript with its types in `race.d.mts`, so the API's tests and the adapters' tests import the same helper
 * without crossing a package boundary:
 *
 *   import { expectOneWinner, expectOnce } from '../../../scripts/test-support/race.mjs';
 *
 *   const { winner } = await expectOneWinner(2, () => repository.claim(id, `copy-${index}`, 30_000));
 *   await expectOnce(() => GiftCardModel.countDocuments({ orderId, lineId }), 'sold gift card for the line');
 *
 * Each caller should be its own service instance (two "copies") on the one test database, outside any session.
 */
import { AssertionError } from 'node:assert';

/** MongoDB's duplicate key answer: the "once per" unique index refused a second row. */
export function isDuplicateKeyError(error) {
	if (!error || typeof error !== 'object') return false;
	if (error.code === 11000 || error.code === 11001 || /E11000 duplicate key/.test(String(error.message))) return true;
	return isDuplicateKeyError(error.cause);
}

/**
 * Runs `call(index)` `count` times at once: every caller is set up first and all are let go together, so none gets a
 * head start from being created first. Never throws for a caller's failure; each result says how its caller ended.
 */
export async function raceAtOnce(count, call) {
	if (!Number.isInteger(count) || count < 2) throw new RangeError(`a race needs two callers or more, not ${count}`);
	let open;
	const gate = new Promise((resolve) => {
		open = resolve;
	});
	const runs = Array.from({ length: count }, (_, index) => gate.then(() => call(index)));
	open();
	const settled = await Promise.allSettled(runs);
	return settled.map((one, index) =>
		one.status === 'fulfilled' ? { index, ok: true, value: one.value } : { index, ok: false, error: one.reason },
	);
}

const describeError = (error) => (error instanceof Error ? error.message : String(error));

/**
 * Races `count` callers and asserts exactly one wins. A caller wins when it returns a value `won` accepts (by default
 * any truthy value: a claim handed back, a row made). A caller that throws is a fair loser only when `lost` accepts the
 * error (by default MongoDB's duplicate key answer); any other error fails the race, since it would reach a person.
 */
export async function expectOneWinner(count, call, options = {}) {
	const { won = Boolean, lost = isDuplicateKeyError } = options;
	const results = await raceAtOnce(count, call);
	const failed = results.find((result) => !result.ok && !lost(result.error));
	if (failed) {
		throw new AssertionError({
			message: `caller ${failed.index} of ${count} failed instead of losing quietly: ${describeError(failed.error)}`,
		});
	}
	const winners = results.filter((result) => result.ok && won(result.value));
	if (winners.length !== 1) {
		throw new AssertionError({
			message: `expected exactly one winner of ${count} callers, got ${winners.length}`,
			actual: winners.length,
			expected: 1,
			operator: 'strictEqual',
		});
	}
	return { winner: winners[0], results };
}

/** Asserts an effect happened exactly once: `read()` counts it after the race (rows, a fake's calls, messages sent). */
export async function expectOnce(read, what = 'effect') {
	const count = await read();
	if (count !== 1) {
		throw new AssertionError({
			message: `expected one ${what}, found ${count}`,
			actual: count,
			expected: 1,
			operator: 'strictEqual',
		});
	}
}
