import type { BooksImport, DocumentUndone, TdsChallan } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectOneWinner } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { keepChallansAndImportsOnce } from '../src/migrations/accounts-once-keys';
import { BooksImportModel } from '../src/models/bank.model';
import { TdsChallanModel } from '../src/models/cash.model';
import { TDS_CHALLAN_KEY } from '../src/models/guarded-indexes';
import { MongoBooksImportRepository } from '../src/repositories/books-import.repository';
import { MongoTdsRepository } from '../src/repositories/tds.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Two records of the accounts are made once, with two clicks or two copies of the API at the same moment:
 *  - release step 0056 gives every earlier challan its CIN key, names a month and section that holds a CIN twice and
 *    waits, and builds "one standing challan per month, section and CIN" once none does; run twice it changes nothing;
 *  - after it two challans for one month, section and CIN (typed with other spacing) keep one, in a transaction as the
 *    service records them; a challan saved before the undo mark existed counts as standing; an undone one does not;
 *  - the same opening balances are brought in once, and again after the first import is undone.
 * It builds and drops an index and reads every challan of the database, so run it on a test database of its own:
 *   node scripts/secrets/test-login.mjs run saha_textile_s14_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/tds-challan-once.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('a TDS challan and a books import, exactly once (integration, rs0)', () => {
	const scope = runPrefix('s14');
	const at = '2026-12-24T06:00:00.000Z';
	/** A year no other run uses, so the months read back are this run's. */
	const year = 3000 + Math.floor(Math.random() * 6000);
	const store = new MongoTdsRepository();
	const transactions = new MongoTransactionManager();
	const challan = (id: string, month: string, cin: string, over: Partial<TdsChallan> = {}): TdsChallan => ({
		id: `${scope}${id}`,
		month,
		code: '194C',
		amountINR: 1500,
		paidOn: '2026-12-07',
		cin,
		cinKey: cin.toUpperCase().replace(/[^A-Z0-9]/g, ''),
		paidFromLedgerId: 'led_bank',
		voucherId: `jv_${id}`,
		createdAt: at,
		createdBy: null,
		undone: null,
		...over,
	});
	const undone: DocumentUndone = { on: '2026-12-24', reason: 'recorded wrongly', at, by: null, voucherId: null };
	const standing = async (month: string) =>
		(await store.challans()).filter((c) => c.month === month && !c.undone).map((c) => c.id);

	beforeAll(async () => {
		await connectMongo();
		await BooksImportModel.syncIndexes();
		// The step is proved from a database without the key, as a release meets it.
		await TdsChallanModel.collection.dropIndex(TDS_CHALLAN_KEY.name).catch(() => undefined);
	});
	afterAll(async () => {
		await TdsChallanModel.deleteMany({ _id: { $regex: `^${scope}` } });
		await BooksImportModel.deleteMany({ _id: { $regex: `^${scope}` } });
		await disconnectMongo();
	});

	it('step 0056 fills the CIN key, waits while a CIN stands twice, then builds the key; a second run changes nothing', async () => {
		const month = `${year}-01`;
		// Recorded before the key was kept: no `cinKey`, and the oldest has no `undone` field at all.
		const { cinKey: _a, undone: _u, ...oldest } = challan('old_1', month, '0510308-07122026-00001');
		const { cinKey: _b, ...twin } = challan('old_2', month, '0510308 07122026 00001');
		await insertRaw(TdsChallanModel, { ...oldest, _id: oldest.id, id: undefined });
		await insertRaw(TdsChallanModel, { ...twin, _id: twin.id, id: undefined });
		const waiting = await keepChallansAndImportsOnce();
		expect(waiting).toContain('FOR A PERSON: TDS challans');
		expect(waiting).toContain(`${month} 194C 05103080712202600001: ${oldest.id}, ${twin.id}`);
		const filled = await TdsChallanModel.find({ _id: { $in: [oldest.id, twin.id] } }).lean();
		expect(filled.map((row) => row['cinKey'])).toEqual(['05103080712202600001', '05103080712202600001']);
		// A person undoes the extra one (Accounts › TDS payable › Undo); the step then builds the key.
		expect((await store.undoChallan(twin.id, undone))?.undone).toEqual(undone);
		expect(await keepChallansAndImportsOnce()).toContain('TDS challans: the key was built');
		expect(await keepChallansAndImportsOnce()).toContain('TDS challans: the key is in place');
		// The challan saved before the undo mark existed stands: the same CIN again is refused.
		await expect(store.insertChallan(challan('new_1', month, '05103080712202600001'))).rejects.toThrow(
			'tds_challan_already_recorded',
		);
		expect(await standing(month)).toEqual([oldest.id]);
	});

	it('two challans for one month, section and CIN at once keep one, each in its own transaction', async () => {
		const month = `${year}-02`;
		const typed = ['0510308-07122026-00042', '0510308 07122026 00042'];
		await expectOneWinner(
			2,
			async (index: number) => {
				await transactions.withTransaction((context) =>
					store.insertChallan(challan(`race_${index}`, month, typed[index] as string), context),
				);
				return true;
			},
			{ lost: (error: unknown) => error instanceof Error && error.message === 'tds_challan_already_recorded' },
		);
		expect(await standing(month)).toHaveLength(1);
		// Another section, another month or another CIN is another challan.
		await store.insertChallan(challan('other_code', month, typed[0] as string, { code: '194J' }));
		await store.insertChallan(challan('other_cin', month, '0510308-07122026-00043'));
		expect(await standing(month)).toHaveLength(3);
	});

	it('an undone challan no longer counts: the same one is recorded again, once', async () => {
		const month = `${year}-03`;
		const first = challan('first', month, '0510308-07122026-00077');
		await store.insertChallan(first);
		await store.undoChallan(first.id, undone);
		await expectOneWinner(
			2,
			async (index: number) => {
				await store.insertChallan(challan(`again_${index}`, month, '0510308-07122026-00077'));
				return true;
			},
			{ lost: (error: unknown) => error instanceof Error && error.message === 'tds_challan_already_recorded' },
		);
		expect(await standing(month)).toHaveLength(1);
	});

	it('the same opening balances are brought in once, and again after the first import is undone', async () => {
		const imports = new MongoBooksImportRepository();
		const balancesKey = `${scope}balances`;
		const entry = (id: string, over: Partial<BooksImport> = {}): BooksImport & { vouchersAtImport: number } => ({
			id: `${scope}${id}`,
			source: 'template_csv',
			fileName: 'opening.csv',
			startOn: '2026-04-01',
			locationId: 'loc_1',
			voucherId: `jv_${id}`,
			ledgersMade: [],
			debitPaise: 12_345_00,
			createdBy: null,
			createdAt: at,
			undoneAt: null,
			undoneBy: null,
			balancesKey,
			vouchersAtImport: 0,
			...over,
		});
		const { winner } = await expectOneWinner(
			2,
			async (index: number) => {
				await transactions.withTransaction((context) => imports.save(entry(`import_${index}`), context));
				return `${scope}import_${index}`;
			},
			{ lost: (error: unknown) => error instanceof Error && error.message === 'import_already_brought_in' },
		);
		const kept = (await imports.list()).filter((row) => row.balancesKey === balancesKey);
		expect(kept.map((row) => row.id)).toEqual([winner.value]);
		// Undone, it no longer counts; other balances were never held back.
		await imports.save({ ...(kept[0] as (typeof kept)[number]), undoneAt: at });
		await imports.save(entry('import_again'));
		await imports.save(entry('import_other', { balancesKey: `${scope}other` }));
		await expect(imports.save(entry('import_third'))).rejects.toThrow('import_already_brought_in');
	});
});
