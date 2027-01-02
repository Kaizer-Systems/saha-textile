import { ConflictException } from '@nestjs/common';
import {
	MongoPurchaseEntryRepository,
	MongoPurchaseReturnRepository,
	MongoTransactionManager,
	PurchaseInvoiceModel,
	PurchaseReturnModel,
	SupplierReturnNoteModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { StaleVersionError, type TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { PurchaseReturnsService } from '../src/purchasing/purchase-returns.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

/**
 * One supplier credit note settling several purchase returns, on the real replica set, with each "copy" of the API its
 * own service: the shares taken at the same moment never come to more than the note's total, every share that fits is
 * kept, a double press keeps one, and each return keeps its own share.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/shared-credit-note-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_shared_note';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const TODAY = '2026-12-24';
const reasonOf = (error: unknown) =>
	JSON.stringify((error as { response?: unknown } | null)?.response ?? String(error));

describe.skipIf(!hasMongoEnv())('one supplier credit note for several purchase returns, on the replica set', () => {
	const posted: string[] = [];
	/** One API copy: its own service over the shared database. */
	const copy = () => {
		const tx = new MongoTransactionManager();
		return new PurchaseReturnsService(
			new MongoPurchaseReturnRepository(),
			new MongoPurchaseEntryRepository(),
			{} as never,
			{} as never,
			{} as never,
			{
				today: () => TODAY,
				nameOf: async () => 'Rina',
				record: async () => undefined,
				inTransaction: <T>(work: (context: TransactionContext) => Promise<T>) => tx.withTransaction(work),
				adding: <T>(_kind: string, work: (context: TransactionContext) => Promise<T>) =>
					tx.withTransaction(work),
				guardStale: async <T>(work: () => Promise<T>) => {
					try {
						return await work();
					} catch (error) {
						if (error instanceof StaleVersionError) throw new ConflictException('stale_version');
						throw error;
					}
				},
			} as never,
			{
				purchaseReturnSettled: async (doc: { id: string }) => void posted.push(doc.id),
				supplierBank: async () => null,
			} as never,
			{} as never,
			{ years: async () => ({ gstYears: [], booksStartMonth: 4 }) } as never,
		);
	};
	const settle = (id: string, amountINR: number, noteTotalINR: number | null = 10_000) =>
		copy().settle(
			id,
			{
				how: 'credit_note',
				reference: 'CN-5',
				date: TODAY,
				noteDate: TODAY,
				amountINR,
				noteTotalINR,
				attachmentAssetId: null,
			},
			'adm_1',
		);
	const note = async () => {
		const rows = await SupplierReturnNoteModel.find({}).lean().exec();
		expect(rows.length).toBeLessThanOrEqual(1);
		return rows[0];
	};
	const shares = async (): Promise<Record<string, number[]>> =>
		Object.fromEntries(
			(await PurchaseReturnModel.find({}).lean().exec()).map((doc) => [
				String(doc._id),
				(doc.settlements as Array<{ amountINR: number }>).map((row) => row.amountINR),
			]),
		);

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
		await SupplierReturnNoteModel.syncIndexes();
	});
	beforeEach(async () => {
		posted.length = 0;
		await SupplierReturnNoteModel.deleteMany({});
		await PurchaseReturnModel.deleteMany({});
		await PurchaseInvoiceModel.deleteMany({});
		for (const at of ['1', '2', '3']) {
			await PurchaseInvoiceModel.collection.insertOne({
				_id: `pe_${at}`,
				number: `PE/26-27/00000${at}`,
				status: 'posted',
				paymentStatus: 'unpaid',
				supplierId: 'sup_1',
				billNumber: `B-${at}`,
				billNumberKey: `B${at}`,
				billDate: '2026-12-01',
				dueOn: '2027-01-01',
				totals: { totalINR: 50_000 },
				paidINR: 0,
				creditedINR: 6_000,
				version: 1,
			} as never);
			await PurchaseReturnModel.collection.insertOne({
				_id: `pr_${at}`,
				number: `PR/26-27/00000${at}`,
				status: 'sent',
				kind: 'return_goods',
				supplierId: 'sup_1',
				supplierName: 'Tant Kutir',
				purchaseEntryId: `pe_${at}`,
				totalINR: 6_000,
				settledINR: 0,
				settlements: [],
				sentAt: '2026-12-10T05:00:00.000Z',
				version: 1,
			} as never);
		}
	});
	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it('keeps two shares taken at once when both fit the note', async () => {
		const both = await raceAtOnce(2, (index) => settle(`pr_${index + 1}`, index ? 4_000 : 6_000));
		expect(both.map((run) => (run.ok ? 'kept' : reasonOf(run.error)))).toEqual(['kept', 'kept']);
		expect(await note()).toMatchObject({ totalPaise: 1_000_000, usedPaise: 1_000_000 });
		expect(await shares()).toEqual({ pr_1: [6_000], pr_2: [4_000], pr_3: [] });
		// Nothing of it is left for a third return.
		const refused = await settle('pr_3', 0.01).catch(reasonOf);
		expect(refused).toContain('credit_note_over_total');
		expect((await copy().creditNoteUse('pr_3', { number: 'cn 5', date: TODAY })).leftINR).toBe(0);
	});

	it('refuses the shares that no longer fit when three returns take ₹6,000 each of ₹10,000 at once', async () => {
		const runs = await raceAtOnce(3, (index) => settle(`pr_${index + 1}`, 6_000));
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		for (const run of runs) if (!run.ok) expect(reasonOf(run.error)).toContain('credit_note_over_total');
		expect(await note()).toMatchObject({ totalPaise: 1_000_000, usedPaise: 600_000 });
		expect(Object.values(await shares()).flat()).toEqual([6_000]);
	});

	it('refuses a total smaller than what the note already settles, naming both', async () => {
		await settle('pr_1', 6_000);
		await expect(settle('pr_2', 1_000, 5_000)).rejects.toMatchObject({
			response: {
				issues: [
					{ path: ['credit_note_below_used', 'noteTotalINR'], params: { number: 'CN-5', usedINR: 6_000 } },
				],
			},
		});
		expect(await shares()).toEqual({ pr_1: [6_000], pr_2: [], pr_3: [] });
	});

	it('keeps one share of a settlement pressed twice at once', async () => {
		const runs = await raceAtOnce(2, () => settle('pr_1', 3_000));
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		expect(await note()).toMatchObject({ usedPaise: 300_000 });
		expect((await shares())['pr_1']).toEqual([3_000]);
	});

	it('counts a share settled before the note’s total was kept', async () => {
		await PurchaseReturnModel.collection.updateOne({ _id: 'pr_1' } as never, {
			$set: {
				settlements: [{ id: 's0', how: 'credit_note', reference: 'CN 5', date: TODAY, amountINR: 6_000 }],
				settledINR: 6_000,
				status: 'settled',
			},
		});
		expect(await settle('pr_2', 5_000).catch(reasonOf)).toContain('credit_note_over_total');
		await settle('pr_2', 4_000);
		expect(await note()).toMatchObject({ totalPaise: 1_000_000, usedPaise: 1_000_000 });
	});
});
