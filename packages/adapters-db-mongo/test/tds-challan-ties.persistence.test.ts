import type { TdsChallan, TdsDeduction } from '@saha-textile/contracts';
import { challanTies, onTdsLines, TDS_CHALLAN_LINES, type TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { tieChallansToTheirLines } from '../src/migrations/tds-challans-by-line';
import { tieTdsDeductions } from '../src/migrations/tds-deductions-tied';
import { TdsChallanModel, TdsDeductionModel } from '../src/models/cash.model';
import { TDS_CHALLAN_KEY, TDS_CHALLAN_KEY_OF_SECTION } from '../src/models/guarded-indexes';
import { MongoTdsRepository } from '../src/repositories/tds.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Audit C-12, with two copies of the API at the same moment: the challan each TDS deduction names is worked out again
 * by whoever changes the month, on what the other left, so no deduction paid stays without its challan and none is
 * named by money another deduction took. Release step 0090 does the same once for what was there before.
 *   node scripts/secrets/test-login.mjs run saha_textile_s27_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/tds-challan-ties.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('the challan each TDS deduction names (integration, rs0)', () => {
	const scope = runPrefix('s27');
	const at = '2026-12-24T06:00:00.000Z';
	const year = 3000 + Math.floor(Math.random() * 6000);
	const store = new MongoTdsRepository();
	const transactions = new MongoTransactionManager();
	const code = '194C';

	const deduction = (id: string, month: string, day: string, amountINR: number): TdsDeduction => ({
		id: `${scope}${id}`,
		date: `${month}-${day}`,
		supplierId: 'sup_1',
		partyName: 'Rang Textiles',
		partyPan: 'AAKFR1234M',
		key: 'contract',
		code,
		name: 'Contract work',
		baseINR: amountINR * 50,
		ratePercent: 2,
		amountINR,
		noPan: false,
		source: { type: 'expenseBillPayment', id: `${scope}pay_${id}`, number: `PV/${id}` },
		challanId: null,
		reversed: false,
		createdAt: at,
		createdBy: null,
	});
	const challan = (id: string, month: string, amountINR: number, paidOn = '2026-12-07'): TdsChallan => ({
		id: `${scope}${id}`,
		month,
		code,
		amountINR,
		paidOn,
		cin: `${scope}${id}`,
		cinKey: `${scope}${id}`.toUpperCase().replace(/[^A-Z0-9]/g, ''),
		paidFromLedgerId: 'led_bank',
		voucherId: `jv_${id}`,
		createdAt: at,
		createdBy: null,
		undone: null,
	});
	/** As the TDS service does it: the change, then the month matched again, in one transaction. */
	const andTie = (month: string, change: (context: TransactionContext) => Promise<unknown>) =>
		transactions.withTransaction(async (context) => {
			await change(context);
			const read = await store.claimMonth(month, code, context);
			const lined = onTdsLines(TDS_CHALLAN_LINES.entries, read.deductions);
			for (const tie of challanTies(lined, read.challans, month, code))
				await store.tieChallan([tie.deductionId], tie.challanId, context);
		});
	const named = async (month: string) =>
		(await store.deductions(`${month}-01`, `${month}-31`)).map((d) => [
			d.id.slice(scope.length),
			d.challanId?.slice(scope.length) ?? null,
		]);

	beforeAll(async () => {
		await connectMongo();
	});
	afterAll(async () => {
		await TdsDeductionModel.deleteMany({ _id: { $regex: `^${scope}` } });
		await TdsChallanModel.deleteMany({ _id: { $regex: `^${scope}` } });
		await disconnectMongo();
	});

	it('two challans recorded at the same moment pay different deductions', async () => {
		const month = `${year}-01`;
		await store.insertDeduction(deduction('a1', month, '03', 100));
		await store.insertDeduction(deduction('a2', month, '09', 200));
		await Promise.all([
			andTie(month, (context) => store.insertChallan(challan('c1', month, 100, '2026-12-05'), context)),
			andTie(month, (context) => store.insertChallan(challan('c2', month, 200, '2026-12-06'), context)),
		]);
		const ties = await named(month);
		// Whichever came first, the ₹300 paid covers both, and none is left without a challan.
		expect(ties.map(([id]) => id)).toEqual(['a1', 'a2']);
		expect(ties.every(([, by]) => by !== null)).toBe(true);
		// Nothing more to match, whoever asks again.
		await andTie(month, async () => undefined);
		expect(await named(month)).toEqual(ties);
	});

	it('a deduction entered after its challan, and one freed by a reversal at the same moment, find the money left', async () => {
		const month = `${year}-02`;
		await store.insertDeduction(deduction('b1', month, '03', 150));
		await andTie(month, (context) => store.insertChallan(challan('c3', month, 150), context));
		expect(await named(month)).toEqual([['b1', 'c3']]);
		await Promise.all([
			andTie(month, (context) => store.markReversed(`${scope}b1`, { at, by: null, reason: 'wrong' }, context)),
			andTie(month, (context) => store.insertDeduction(deduction('b2', month, '20', 150), context)),
		]);
		expect(Object.fromEntries(await named(month))).toMatchObject({ b2: 'c3' });
	});

	it('an undone challan frees its deductions for another of the month', async () => {
		const month = `${year}-03`;
		await store.insertDeduction(deduction('d1', month, '03', 80));
		await andTie(month, (context) => store.insertChallan(challan('c4', month, 80), context));
		await andTie(month, (context) =>
			store.undoChallan(
				`${scope}c4`,
				{ on: '2026-12-08', reason: 'wrong', at, by: null, voucherId: null },
				context,
			),
		);
		expect(await named(month)).toEqual([['d1', null]]);
		await andTie(month, (context) => store.insertChallan(challan('c5', month, 80), context));
		expect(await named(month)).toEqual([['d1', 'c5']]);
	});

	it('release step 0090 matches what was left without one, and changes nothing the second time', async () => {
		const month = `${year}-04`;
		await store.insertChallan(challan('c6', month, 90));
		await store.insertDeduction(deduction('e1', month, '03', 60));
		await store.insertDeduction(deduction('e2', month, '05', 60));
		await tieTdsDeductions();
		expect(await named(month)).toEqual([
			['e1', 'c6'],
			['e2', null],
		]);
		await tieTdsDeductions();
		expect(await named(month)).toEqual([
			['e1', 'c6'],
			['e2', null],
		]);
	});

	describe('release step 0138: a challan for its line of the section', () => {
		/** December 2026 onward under section 393: the contractor's ₹800 on the 3rd, the rent's ₹6,000 on the 5th. */
		const both = (month: string, ties: [string | null, string | null]) => [
			{
				...deduction(`${month}_work`, month, '03', 800),
				code: '393',
				key: 'contractor_other_payment',
				partyPan: 'AABCR1234K',
				challanId: ties[0],
			},
			{
				...deduction(`${month}_rent`, month, '05', 6_000),
				code: '393',
				key: 'rent_building',
				partyName: 'Anil Dey',
				partyPan: 'ABCPK1234F',
				challanId: ties[1],
			},
		];
		const whole = (id: string, month: string, amountINR: number) => ({
			...challan(id, month, amountINR),
			code: '393',
		});
		const indexes = async () => (await TdsChallanModel.collection.indexes()).map((index) => index.name);
		const drop = (name: string) => TdsChallanModel.collection.dropIndex(name).catch(() => undefined);
		const olderKey = () =>
			TdsChallanModel.collection.createIndex(
				{ month: 1, code: 1, cinKey: 1 },
				{
					name: TDS_CHALLAN_KEY_OF_SECTION,
					unique: true,
					partialFilterExpression: { cinKey: { $type: 'string' }, undone: null },
				},
			);
		beforeAll(async () => {
			// The other cases of this file leave challans of the section as a whole; only this step's are read here.
			await TdsChallanModel.deleteMany({});
		});
		afterAll(async () => {
			await drop(TDS_CHALLAN_KEY.name);
			await drop(TDS_CHALLAN_KEY_OF_SECTION);
		});

		it('builds the key by line, drops the older one, and then takes one CIN for two lines of a section', async () => {
			await drop(TDS_CHALLAN_KEY.name);
			await olderKey();
			const month = `${year}-05`;
			const forRent = { ...whole('k1', month, 6_000), line: '1009', payee: 'others' as const, cinKey: 'ONECIN' };
			const forWork = { ...whole('k2', month, 800), line: '1024', payee: 'company' as const, cinKey: 'ONECIN' };
			await store.insertChallan(forRent);
			// Under the older key one bank challan could pay one section once only.
			await expect(store.insertChallan(forWork)).rejects.toThrow('tds_challan_already_recorded');
			const placed = 'every challan recorded before stands on one line of its section';
			expect(await tieChallansToTheirLines()).toBe(`TDS challans by line: the key is in place; ${placed}`);
			expect(await indexes()).toContain(TDS_CHALLAN_KEY.name);
			expect(await indexes()).not.toContain(TDS_CHALLAN_KEY_OF_SECTION);
			await store.insertChallan(forWork);
			// The same line, payees and CIN again is refused.
			await expect(store.insertChallan({ ...forWork, id: `${scope}k3` })).rejects.toThrow(
				'tds_challan_already_recorded',
			);
			expect(await tieChallansToTheirLines()).toBe(`TDS challans by line: the key is in place; ${placed}`);
		});

		it('waits while a CIN stands twice for one month and section, as step 0056 names it', async () => {
			await drop(TDS_CHALLAN_KEY.name);
			const month = `${year}-06`;
			await store.insertChallan({ ...whole('t1', month, 10), cinKey: 'TWICE' });
			await store.insertChallan({ ...whole('t2', month, 10), cinKey: 'TWICE' });
			expect(await tieChallansToTheirLines()).toContain('FOR A PERSON: TDS challans by line: a CIN stands twice');
			expect(await indexes()).not.toContain(TDS_CHALLAN_KEY.name);
			await TdsChallanModel.deleteOne({ _id: `${scope}t2` });
			expect(await tieChallansToTheirLines()).toContain('the key is in place');
		});

		it('names each older challan it can’t place, with what it was matched to, and changes none', async () => {
			// Matched the wrong way round: both are named.
			const crossed = `${year}-07`;
			await store.insertChallan(whole('x1', crossed, 6_000));
			await store.insertChallan(whole('x2', crossed, 800));
			for (const d of both(crossed, [`${scope}x1`, `${scope}x2`])) await store.insertDeduction(d);
			// Matched the right way round, each to exactly its amount: certain.
			const right = `${year}-08`;
			await store.insertChallan(whole('r1', right, 800));
			await store.insertChallan(whole('r2', right, 6_000));
			for (const d of both(right, [`${scope}r1`, `${scope}r2`])) await store.insertDeduction(d);
			// One for both lines, and one matched to nothing: named.
			const mixed = `${year}-09`;
			await store.insertChallan(whole('m1', mixed, 6_800));
			for (const d of both(mixed, [`${scope}m1`, `${scope}m1`])) await store.insertDeduction(d);
			// With something the rules give no line of the section: said by its section.
			await store.insertDeduction({
				...deduction(`${mixed}_other`, mixed, '09', 50),
				code: '393',
				key: 'no_line_of_its_own',
				challanId: `${scope}m1`,
			});
			const spare = `${year}-10`;
			await store.insertChallan(whole('s1', spare, 500));
			for (const d of both(spare, [null, null])) await store.insertDeduction(d);
			// An undone one, one of a month with one line, and one for a section with nothing kept: certain.
			await store.insertChallan({
				...whole('u1', spare, 1),
				undone: { on: '2026-12-08', reason: 'wrong', at, by: null, voucherId: null },
			});
			await store.insertChallan({ ...whole('one', `${year}-11`, 9), code: '392' });
			const before = await TdsChallanModel.find().sort({ _id: 1 }).lean();
			const said = await tieChallansToTheirLines();
			expect(said).toContain('FOR A PERSON: 4 challans recorded for a section as a whole');
			expect(said).toContain(`${crossed} 393, CIN ${scope}x1, ₹6000.00: matched to Rang Textiles ₹800.00 (1024)`);
			expect(said).toContain(`${crossed} 393, CIN ${scope}x2, ₹800.00: matched to Anil Dey ₹6000.00 (1009)`);
			expect(said).toContain(
				'matched to Rang Textiles ₹800.00 (1024), Anil Dey ₹6000.00 (1009), Rang Textiles ₹50.00 (393)',
			);
			expect(said).toContain(`CIN ${scope}s1, ₹500.00: matched to nothing`);
			expect(said).not.toContain(`${scope}r1`);
			// Ten names at most; the rest are counted.
			for (let i = 0; i < 8; i += 1) await store.insertChallan(whole(`p${i}`, spare, 1));
			expect(await tieChallansToTheirLines()).toContain('; and 2 more');
			await TdsChallanModel.deleteMany({ _id: { $regex: `^${scope}(p|x|m)` } });
			expect(await tieChallansToTheirLines()).toContain('FOR A PERSON: 1 challan recorded');
			expect((await TdsChallanModel.findById(`${scope}r1`).lean())?.['line']).toBeUndefined();
			expect(before).toHaveLength((await TdsChallanModel.find().lean()).length + 3);
		});

		it('says nothing of a database with no challan yet, and tells any other fault', async () => {
			await TdsChallanModel.collection.drop();
			expect(await tieChallansToTheirLines()).toContain('the key is in place');
			const rows = TdsChallanModel.collection;
			const ask = vi.spyOn(rows, 'indexes').mockRejectedValueOnce(new Error('down'));
			await expect(tieChallansToTheirLines()).rejects.toThrow('down');
			ask.mockRestore();
			await drop(TDS_CHALLAN_KEY.name);
			const build = vi.spyOn(rows, 'createIndex').mockRejectedValueOnce(new Error('no space'));
			await expect(tieChallansToTheirLines()).rejects.toThrow('no space');
			build.mockRestore();
		});
	});
});
