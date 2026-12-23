import type { IssuedNumber, NumberSeriesKey, OpeningNumber } from '@saha-textile/contracts';
import { NumberAlreadyIssuedError, type OpeningNumberOutcome } from '@saha-textile/core-domain';
import { afterAll, assert, beforeAll, describe, expect, it } from 'vitest';

import { expectOneWinner, isDuplicateKeyError, raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { IssuedNumberModel, issuedNumberId } from '../src/models/issued-number.model';
import { SequenceModel } from '../src/models/purchasing.model';
import { MongoNumberAllocator, counterId } from '../src/repositories/purchasing.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Document numbers with any number of copies (numbering review, 23 Dec 2026): a count and its line in the register of
 * issued numbers are written by one call inside the transaction that saves the document, so
 *  - a refused posting never uses up a number (audit 2 DT-03) and leaves no line in the register;
 *  - two writers on one series get n and n+1, never the same number;
 *  - an opening number is set once, whoever asks twice or at the same moment, corrected higher or lower only over the
 *    number its editor read, and never after the series issued its first number;
 *  - the register's unique key refuses a repeat, and a counter moved back carries on above the highest number issued.
 * Each case counts in a scope of its own, so only this file's counters and lines are touched:
 *   node scripts/secrets/test-login.mjs run saha_textile_y_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/refused-posting-number.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('document numbers and their register (integration, rs0)', () => {
	const scope = runPrefix('dt03');
	const transactions = new MongoTransactionManager();
	const facts = { day: '2026-11-20', holder: null, by: 'adm_test', at: '2026-11-20T06:00:00.000Z' };
	const key = (name: string, year = '2026-27'): NumberSeriesKey => ({
		series: 'expenseBill',
		scope: `${scope}${name}`,
		year,
	});
	const print = (of: NumberSeriesKey) => (count: number) => `EB/${of.year}/${count}`;
	/** One document saved by one copy of the API: its own allocator, its own transaction. */
	const post = (of: NumberSeriesKey) =>
		transactions.withTransaction((context) => new MongoNumberAllocator().issue(of, print(of), facts, context));
	const lines = (of: NumberSeriesKey) => IssuedNumberModel.find({ scope: of.scope }).sort({ count: 1 }).lean().exec();

	beforeAll(async () => {
		await connectMongo();
		await IssuedNumberModel.syncIndexes();
	});
	afterAll(async () => {
		await SequenceModel.deleteMany({ _id: { $regex: `@${scope}` } });
		await IssuedNumberModel.deleteMany({ scope: { $regex: `^${scope}` } });
		await disconnectMongo();
	});

	it('takes the number back when the posting in the same transaction is refused, and hands it to the next', async () => {
		const series = key('refused');
		expect((await post(series)).number).toBe('EB/2026-27/1');
		await expect(
			transactions.withTransaction(async (context) => {
				await new MongoNumberAllocator().issue(series, print(series), facts, context);
				// The ledger refuses the voucher (voucher_problem:before_books_start) inside the same transaction.
				throw new Error('voucher_problem:before_books_start');
			}),
		).rejects.toThrow('voucher_problem:before_books_start');
		// Neither the count nor a register line is kept for the refused document.
		expect(await new MongoNumberAllocator().peek(series)).toBe(2);
		expect((await lines(series)).map((line) => line.number)).toEqual(['EB/2026-27/1']);
		expect((await post(series)).number).toBe('EB/2026-27/2');
		expect((await lines(series)).map((line) => line.count)).toEqual([1, 2]);
	});

	it('gives two writers on one series n and n+1, each with its own line in the register', async () => {
		const series = key('race');
		await post(series);
		const two = await raceAtOnce(2, () => post(series));
		expect(two.every((result) => result.ok)).toBe(true);
		expect(two.map((result) => (result.ok ? result.value.count : 0)).sort()).toEqual([2, 3]);
		// And many at once: every count once, none skipped.
		const many = await raceAtOnce(12, () => post(series));
		expect(many.map((result) => (result.ok ? result.value.count : 0)).sort((a, b) => a - b)).toEqual(
			Array.from({ length: 12 }, (_, index) => index + 4),
		);
		const kept = await lines(series);
		expect(kept.map((line) => line.count)).toEqual(Array.from({ length: 15 }, (_, index) => index + 1));
		expect(new Set(kept.map((line) => line.number)).size).toBe(15);
		expect(kept[0]).toMatchObject({ day: '2026-11-20', issuedBy: 'adm_test', source: 'issued', holder: null });
	});

	it('sets an opening number once when two people set it at the same moment, and never after the series issued', async () => {
		const series = key('opening');
		const opening = (lastNumber: number, by: string): OpeningNumber => ({
			...series,
			series: 'expenseBill',
			lastNumber,
			note: 'Last bill number in the old books',
			setBy: by,
			setAt: '2026-11-20T06:00:00.000Z',
		});
		const { winner, results } = await expectOneWinner(
			2,
			(index: number) => new MongoNumberAllocator().setOpeningNumber(opening(140 + index, `adm_${index}`), null),
			{ won: (value: { outcome: string }) => value.outcome === 'set' },
		);
		const won = (winner.value as { opening: OpeningNumber }).opening;
		// The loser is told the number already saved, and nothing moved.
		const lost = results.find((result) => result.index !== winner.index);
		expect(lost).toMatchObject({
			ok: true,
			value: { outcome: 'already_set', opening: { lastNumber: won.lastNumber } },
		});
		const allocator = new MongoNumberAllocator();
		expect((await allocator.openingNumbers()).filter((row) => row.scope === series.scope)).toEqual([won]);
		// A correction only over the number its editor read, higher or lower (lead's decision, 23 Dec 2026).
		expect((await allocator.setOpeningNumber(opening(500, 'adm_9'), 7)).outcome).toBe('already_set');
		const lowered = won.lastNumber - 1;
		expect((await allocator.setOpeningNumber(opening(lowered, 'adm_9'), won.lastNumber)).outcome).toBe('set');
		// The number an editor read is no longer the one saved: refused, and told the saved one.
		expect(await allocator.setOpeningNumber(opening(300, 'adm_9'), won.lastNumber)).toMatchObject({
			outcome: 'already_set',
			opening: { lastNumber: lowered },
		});
		expect((await allocator.setOpeningNumber(opening(200, 'adm_9'), lowered)).outcome).toBe('set');
		// Two people correct the same saved number at the same moment: exactly one wins.
		const corrected = await expectOneWinner(
			2,
			(index: number) => new MongoNumberAllocator().setOpeningNumber(opening(210 + index, `adm_${index}`), 200),
			{ won: (value: { outcome: string }) => value.outcome === 'set' },
		);
		const saved = (corrected.winner.value as { opening: OpeningNumber }).opening.lastNumber;
		// Ours is the next number; from then on the start can never change, higher or lower.
		expect((await post(series)).count).toBe(saved + 1);
		expect(await allocator.setOpeningNumber(opening(900, 'adm_9'), null)).toEqual({ outcome: 'already_issued' });
		expect(await allocator.setOpeningNumber(opening(900, 'adm_9'), saved)).toEqual({ outcome: 'already_issued' });
		expect(await allocator.setOpeningNumber(opening(1, 'adm_9'), saved)).toEqual({ outcome: 'already_issued' });
		expect((await post(series)).count).toBe(saved + 2);
		// A correction downwards at the very moment the series issues its first number: either the correction is saved
		// and the first number follows it, or the first number is out and the correction is refused. Never both.
		const racing = key('opening-race');
		await allocator.setOpeningNumber({ ...opening(100, 'adm_9'), scope: racing.scope }, null);
		const [issued, lower] = await raceAtOnce<IssuedNumber | OpeningNumberOutcome>(2, (index: number) =>
			index === 0
				? post(racing)
				: new MongoNumberAllocator().setOpeningNumber({ ...opening(50, 'adm_9'), scope: racing.scope }, 100),
		);
		// Both callers end well, each with its own answer: a number issued, and how the correction ended.
		assert(issued?.ok && 'count' in issued.value, 'the posting is given a number');
		assert(lower?.ok && 'outcome' in lower.value, 'the correction is answered, never thrown');
		const first = issued.value.count;
		const outcome = lower.value.outcome;
		expect([first, outcome]).toEqual(first === 51 ? [51, 'set'] : [101, 'already_issued']);
		expect((await post(racing)).count).toBe(first + 1);
		// A series that started at 1 by itself has no opening number to set either.
		const started = key('started');
		await post(started);
		await IssuedNumberModel.deleteMany({ scope: started.scope });
		expect(await allocator.setOpeningNumber({ ...opening(50, 'adm_9'), scope: started.scope }, null)).toEqual({
			outcome: 'already_issued',
		});
	});

	it('refuses a repeat by the register’s unique key, and never issues at or below the highest number issued', async () => {
		const series = key('repeat');
		const first = await post(series);
		// A second line for the same series, scope, year and count is refused, whatever number it prints.
		const again = { ...first, number: 'EB/2026-27/other' };
		const refused = await IssuedNumberModel.create({ _id: issuedNumberId(again), ...again }).then(
			() => null,
			(error: unknown) => error,
		);
		expect(isDuplicateKeyError(refused)).toBe(true);
		await post(series);
		await post(series);
		// B-24: the counter is moved back (or lost); the next number is still above the highest in the register.
		await SequenceModel.updateOne({ _id: counterId(series) }, { $set: { seq: 0 } });
		expect((await post(series)).count).toBe(4);
		await SequenceModel.deleteOne({ _id: counterId(series) });
		expect(await new MongoNumberAllocator().peek(series)).toBe(5);
		expect((await post(series)).count).toBe(5);
		expect(await new MongoNumberAllocator().highestIssued(series)).toMatchObject({
			count: 5,
			number: 'EB/2026-27/5',
		});
		// A format that prints a number the register already holds for the series and scope is refused, and its
		// count is not used up (GL-3: a count restarting each year with no year in the number).
		const nextYear = { ...series, year: '2027-28' };
		const sameNumber = transactions.withTransaction((context) =>
			new MongoNumberAllocator().issue(nextYear, (count) => `EB/2026-27/${count}`, facts, context),
		);
		await expect(sameNumber).rejects.toBeInstanceOf(NumberAlreadyIssuedError);
		expect(await new MongoNumberAllocator().peek(nextYear)).toBe(1);
		expect(await IssuedNumberModel.countDocuments({ scope: series.scope })).toBe(5);
	});

	it('finds the highest running number printed after a prefix (B-24)', async () => {
		const orders: NumberSeriesKey = { series: 'order', scope: `${scope}orders`, year: 'all' };
		const allocator = new MongoNumberAllocator();
		expect(await allocator.highestRunningNumber('order', orders.scope, 'SO')).toBeNull();
		for (const start of [10_480, 10_481]) {
			await transactions.withTransaction((context) =>
				new MongoNumberAllocator().issue(orders, (count) => `SO${start + count}`, facts, context),
			);
		}
		// SO10481 then SO10483; another prefix and a number with a separator are not counted.
		await transactions.withTransaction((context) =>
			new MongoNumberAllocator().issue(orders, (count) => `SOX9999${count}`, facts, context),
		);
		expect(await allocator.highestRunningNumber('order', orders.scope, 'SO')).toBe(10_483);
		expect(await allocator.highestIssued({ series: 'order', scope: orders.scope })).toMatchObject({ count: 3 });
	});
});
