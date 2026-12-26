import { TdsChallan, TdsDeduction } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { COLLECTION_NAMES } from '../src/collection-names';
import { connectMongo, disconnectMongo } from '../src/connection';
import { TdsChallanModel, TdsDeductionModel } from '../src/models/cash.model';
import { SupplierPaymentModel } from '../src/models/purchasing.model';
import { MongoSupplierPaymentRepository } from '../src/repositories/purchasing.repository';
import { MongoTdsRepository } from '../src/repositories/tds.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * TDS deducted on payments and the challans that paid it, and supplier payments with their TDS (brief 26 B2, B3):
 *   MONGODB_DB_NAME=saha_textile_test node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/tds-and-supplier-payments.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('TDS and supplier payments (integration, rs0)', () => {
	const P = runPrefix('tds');
	const id = (name: string) => `${P}${name}`;
	const tds = new MongoTdsRepository();
	const payments = new MongoSupplierPaymentRepository();
	const tx = new MongoTransactionManager();
	const deduction = (name: string, date: string, over: Partial<TdsDeduction> = {}) =>
		TdsDeduction.parse({
			id: id(name),
			date,
			supplierId: id('sup_ca'),
			partyName: 'R. Ghosh & Co.',
			partyPan: 'AAAFR1234K',
			key: 'professional',
			code: '194J',
			name: 'Fees for professional services',
			baseINR: 50_000,
			ratePercent: 10,
			amountINR: 5_000,
			noPan: false,
			source: { type: 'expenseBillPayment', id: id(`pay_${name}`), number: `PV/98-99/${name}` },
			createdAt: `${date}T06:00:00.000Z`,
			createdBy: 'adm_accountant',
			...over,
		});
	const challan = (name: string, month: string, paidOn: string) =>
		TdsChallan.parse({
			id: id(name),
			month,
			code: '194J',
			amountINR: 5_000,
			paidOn,
			cin: `0510308${name}`,
			paidFromLedgerId: 'led_hdfc',
			voucherId: id(`vch_${name}`),
			createdAt: `${paidOn}T06:00:00.000Z`,
			createdBy: 'adm_accountant',
		});
	const ours = <T extends { id: string }>(rows: readonly T[]) =>
		rows.filter((r) => r.id.startsWith(P)).map((r) => r.id);

	beforeAll(async () => {
		await connectMongo();
		await TdsDeductionModel.syncIndexes();
	});
	afterAll(async () => {
		await Promise.all(
			[TdsDeductionModel, TdsChallanModel, SupplierPaymentModel].map((m) =>
				(m as typeof TdsDeductionModel).deleteMany({ _id: { $regex: `^${P}` } }).exec(),
			),
		);
		await disconnectMongo();
	});

	describe('deductions', () => {
		beforeAll(async () => {
			await tds.insertDeduction(deduction('oct_late', '2098-10-31'));
			await tds.insertDeduction(deduction('oct_first', '2098-10-01'));
			await tx.withTransaction((context) => tds.insertDeduction(deduction('nov', '2098-11-05'), context));
			await tds.insertDeduction(deduction('sep', '2098-09-30'));
			// Two on the same day: the one made first comes first.
			await tds.insertDeduction(deduction('oct_b', '2098-10-15', { createdAt: '2098-10-15T09:00:00.000Z' }));
			await tds.insertDeduction(deduction('oct_a', '2098-10-15', { createdAt: '2098-10-15T08:00:00.000Z' }));
		});

		it('keeps deductions in their own collection, listed from one day to another, both counted, oldest first', async () => {
			expect(COLLECTION_NAMES.TdsDeduction).toBe('tdsDeductions');
			expect(ours(await tds.deductions('2098-10-01', '2098-10-31'))).toEqual([
				id('oct_first'),
				id('oct_a'),
				id('oct_b'),
				id('oct_late'),
			]);
			expect(ours(await tds.deductions('2098-11-01', '2098-11-30'))).toEqual([id('nov')]);
			expect(ours(await tds.deductions('2098-12-01', '2098-12-31'))).toEqual([]);
		});

		it('finds a payment’s deduction, in a transaction or not, and none for a payment with no TDS', async () => {
			expect(await tds.forSource('expenseBillPayment', id('pay_nov'))).toEqual(deduction('nov', '2098-11-05'));
			const inTx = await tx.withTransaction((context) =>
				tds.forSource('expenseBillPayment', id('pay_sep'), context),
			);
			expect(inTx?.id).toBe(id('sep'));
			expect(await tds.forSource('supplierPayment', id('pay_nov'))).toBeNull();
			expect(await tds.forSource('expenseBillPayment', id('pay_none'))).toBeNull();
		});

		it('keeps what the rate was applied to beside the payment it was deducted from, and nothing when they are one', async () => {
			const rent = deduction('rent_once', '2099-03-31', { baseINR: 60_000, taxedINR: 180_000, amountINR: 3_600 });
			await tx.withTransaction((context) => tds.insertDeduction(rent, context));
			expect(await tds.forSource('expenseBillPayment', id('pay_rent_once'))).toEqual(rent);
			expect(await tds.forSource('expenseBillPayment', id('pay_oct_a'))).not.toHaveProperty('taxedINR');
		});

		it('takes one deduction a payment at most', async () => {
			await expect(
				tds.insertDeduction(
					deduction('nov_again', '2098-11-06', { source: deduction('nov', '2098-11-05').source }),
				),
			).rejects.toMatchObject({
				code: 11000,
			});
		});

		it('marks a deduction reversed, in a transaction or not, keeping it on the list', async () => {
			const undone = { at: '2098-12-01T06:00:00.000Z', by: 'adm_accountant', reason: 'Paid twice' };
			await tds.markReversed(id('oct_first'), undone);
			await tx.withTransaction((context) => tds.markReversed(id('nov'), { ...undone, by: null }, context));
			const october = await tds.deductions('2098-10-01', '2098-11-30');
			expect(october.filter((d) => d.id.startsWith(P)).map((d) => [d.id, d.reversed])).toEqual([
				[id('oct_first'), true],
				[id('oct_a'), false],
				[id('oct_b'), false],
				[id('oct_late'), false],
				[id('nov'), true],
			]);
			// When, by whom and why stays with it, for the correction of a return already filed.
			const paid = (name: string) => tds.forSource('expenseBillPayment', id(`pay_${name}`));
			expect((await paid('oct_first'))?.undone).toEqual(undone);
			expect((await paid('nov'))?.undone).toEqual({ ...undone, by: null });
			expect(await paid('oct_a')).not.toHaveProperty('undone');
			await expect(tds.markReversed(id('never_made'), undone)).resolves.toBeUndefined();
		});
	});

	describe('challans', () => {
		it('keeps challans, in a transaction or not, the newest month first and the latest paid first within it', async () => {
			expect(COLLECTION_NAMES.TdsChallan).toBe('tdsChallans');
			await tds.insertChallan(challan('sep', '2098-09', '2098-10-07'));
			await tx.withTransaction((context) =>
				tds.insertChallan(challan('oct_1', '2098-10', '2098-11-05'), context),
			);
			await tds.insertChallan(challan('oct_2', '2098-10', '2098-11-07'));
			expect(ours(await tds.challans())).toEqual([id('oct_2'), id('oct_1'), id('sep')]);
			expect((await tds.challans()).find((c) => c.id === id('sep'))).toEqual(
				challan('sep', '2098-09', '2098-10-07'),
			);
		});

		it('ties deductions to the challan that paid them, in a transaction or not, never one tied already (C-12)', async () => {
			await tds.insertDeduction(deduction('tie_a', '2097-04-02'));
			await tds.insertDeduction(deduction('tie_b', '2097-04-03'));
			await tds.insertDeduction(deduction('tie_c', '2097-04-04'));
			await tds.tieChallan([id('tie_a')], id('ch_1'));
			await tx.withTransaction((context) => tds.tieChallan([id('tie_a'), id('tie_b')], id('ch_2'), context));
			await tds.tieChallan([], id('ch_3'));
			const april = await tds.deductions('2097-04-01', '2097-04-30');
			expect(april.filter((d) => d.id.startsWith(P)).map((d) => [d.id, d.challanId])).toEqual([
				[id('tie_a'), id('ch_1')],
				[id('tie_b'), id('ch_2')],
				[id('tie_c'), null],
			]);
		});
	});

	describe('supplier payments with TDS', () => {
		const payment = (name: string, over: Record<string, unknown> = {}) => ({
			_id: id(name),
			supplierId: id('sup_weaver'),
			purchaseEntryId: id('pe_1'),
			amountINR: 45_000,
			paidOn: '2098-11-10',
			mode: 'bank_transfer',
			reference: 'NEFT 1',
			proofAssetId: null,
			createdBy: 'adm_accountant',
			createdAt: '2098-11-10T06:00:00.000Z',
			reversedAt: null,
			reversedBy: null,
			reverseReason: null,
			...over,
		});

		beforeAll(async () => {
			// Saved before TDS was kept on payments, and one with its TDS.
			await insertRaw(SupplierPaymentModel, payment('old'));
			await insertRaw(SupplierPaymentModel, payment('with_tds', { paidOn: '2098-11-20', tdsINR: 450 }));
			await insertRaw(
				SupplierPaymentModel,
				payment('other_bill', { purchaseEntryId: id('pe_2'), paidOn: '2098-11-01' }),
			);
		});

		it('reads a payment saved without TDS as none, and one with it as it was, by bill, supplier or id', async () => {
			expect((await payments.forEntry(id('pe_1'))).map((p) => [p.id, p.tdsINR])).toEqual([
				[id('old'), 0],
				[id('with_tds'), 450],
			]);
			expect((await payments.forSupplier(id('sup_weaver'))).map((p) => [p.id, p.tdsINR])).toEqual([
				[id('other_bill'), 0],
				[id('old'), 0],
				[id('with_tds'), 450],
			]);
			expect(await payments.findById(id('with_tds'))).toMatchObject({ amountINR: 45_000, tdsINR: 450 });
			expect((await payments.findById(id('old')))?.tdsINR).toBe(0);
			expect(await payments.findById(id('missing'))).toBeNull();
		});

		it('saves a payment with its TDS, in a transaction or not, and reads it back', async () => {
			const { _id, ...rest } = payment('saved', { paidOn: '2098-11-25', tdsINR: 1_000 });
			const saved = { ...rest, id: _id } as Parameters<typeof payments.save>[0];
			await payments.save(saved);
			expect(await payments.findById(id('saved'))).toMatchObject({ tdsINR: 1_000, amountINR: 45_000 });
			await tx.withTransaction((context) => payments.save({ ...saved, reference: 'NEFT 2' }, context));
			expect(await payments.findById(id('saved'))).toMatchObject({ reference: 'NEFT 2', tdsINR: 1_000 });
		});
	});
});
