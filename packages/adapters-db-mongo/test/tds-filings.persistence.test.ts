import type { TdsFiledReturn, TdsFiling } from '@saha-textile/contracts';
import type { TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectOneWinner } from '../../../scripts/test-support/race.mjs';
import { COLLECTION_NAMES } from '../src/collection-names';
import { connectMongo, disconnectMongo } from '../src/connection';
import { TdsFilingModel } from '../src/models/cash.model';
import { MongoTdsRepository } from '../src/repositories/tds.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';

/**
 * A quarter's TDS return marked as filed, and its corrections: each exactly once, with two people or two copies of the
 * API at the same moment. On a test database only:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/tds-filings.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('TDS returns filed (integration, rs0)', () => {
	const store = new MongoTdsRepository();
	/** Years no other test uses: the quarter is the document's own key. */
	const year = 7000 + Math.floor(Math.random() * 1000);
	const quarter = (n: number) => `${year}-Q${n}`;
	const filed = (over: Partial<TdsFiledReturn> = {}): TdsFiledReturn => ({
		receipt: '123456789012345',
		filedOn: `${year + 1}-01-25`,
		acknowledgement: { assetId: 'ma_1', name: 'receipt.pdf' },
		count: 3,
		amountINR: 8_000,
		deductionIds: ['tds_oct', 'tds_nov', 'tds_dec'],
		challanIds: ['tdc_oct'],
		by: 'adm_ca',
		byName: 'Anil Dey',
		at: '2027-01-25T06:00:00.000Z',
		...over,
	});
	const filing = (n: number, from: string, to: string, over: Partial<TdsFiledReturn> = {}): TdsFiling => ({
		quarter: quarter(n),
		from: `${year}-${from}`,
		to: `${year}-${to}`,
		returns: [filed(over)],
	});
	const inStep = <T>(work: (context: TransactionContext) => Promise<T>) =>
		new MongoTransactionManager().withTransaction(work);
	const ours = async () => (await store.filings()).filter((one) => one.quarter.startsWith(`${year}-`));

	beforeAll(async () => {
		await connectMongo();
	});
	afterAll(async () => {
		await TdsFilingModel.deleteMany({ _id: { $regex: `^${year}-` } }).exec();
		await disconnectMongo();
	});

	it('keeps each quarter’s return whole, the newest quarter first', async () => {
		expect(COLLECTION_NAMES.TdsFiling).toBe('tdsFilings');
		expect(await store.insertFiling(filing(1, '04-01', '06-30'))).toBe(true);
		expect(await store.insertFiling(filing(2, '07-01', '09-30', { acknowledgement: null, by: null }))).toBe(true);
		expect(await ours()).toEqual([
			filing(2, '07-01', '09-30', { acknowledgement: null, by: null }),
			filing(1, '04-01', '06-30'),
		]);
	});

	it('keeps a return and a correction with the step they are part of, or not at all', async () => {
		const before = await ours();
		await expect(
			inStep(async (context) => {
				expect(await store.insertFiling(filing(4, '01-01', '03-31'), context)).toBe(true);
				expect(await store.addCorrection(quarter(1), 1, filed({ count: 4 }), context)).toBe(true);
				throw new Error('no line in the edit log');
			}),
		).rejects.toThrow('no line in the edit log');
		expect(await ours()).toEqual(before);
	});

	it('marks a quarter filed once: of two at the same moment one is kept, and a later one changes nothing', async () => {
		const at = (index: number) => filing(3, '10-01', '12-31', { receipt: `10000000000000${index}` });
		const { winner } = await expectOneWinner(2, (index: number) =>
			inStep((context) => store.insertFiling(at(index), context)),
		);
		expect(await store.insertFiling(at(9))).toBe(false);
		expect((await ours()).find((one) => one.quarter === quarter(3))).toEqual(at(winner.index));
	});

	it('adds one correction for what the caller read: of two at once one is kept, and a stale one adds nothing', async () => {
		const correction = (index: number) => filed({ receipt: `20000000000000${index}`, count: 4, amountINR: 9_000 });
		const { winner } = await expectOneWinner(2, (index: number) =>
			inStep((context) => store.addCorrection(quarter(3), 1, correction(index), context)),
		);
		expect(await store.addCorrection(quarter(3), 1, correction(8))).toBe(false);
		expect(await store.addCorrection(quarter(4), 1, correction(8))).toBe(false);
		const read = async () => (await ours()).find((one) => one.quarter === quarter(3))?.returns ?? [];
		expect((await read()).slice(1)).toEqual([correction(winner.index)]);
		// The next correction is of the two that stand, and the return itself is never written again.
		const [first] = await read();
		expect(await store.addCorrection(quarter(3), 2, correction(9))).toBe(true);
		expect((await read()).map((one) => one.receipt)).toEqual([
			first?.receipt,
			correction(winner.index).receipt,
			correction(9).receipt,
		]);
	});
});
