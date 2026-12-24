import type { TdsChallan, TdsDeduction } from '@saha-textile/contracts';
import { challanTies, type TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { tieTdsDeductions } from '../src/migrations/tds-deductions-tied';
import { TdsChallanModel, TdsDeductionModel } from '../src/models/cash.model';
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
			for (const tie of challanTies(read.deductions, read.challans, month, code))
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
			andTie(month, (context) => store.markReversed(`${scope}b1`, context)),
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
});
