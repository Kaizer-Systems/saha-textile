import type { FeeInvoice, OrderPayment, Settlement, TdsReceivable } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { FeeInvoiceModel, SettlementModel } from '../src/models/bank.model';
import { TdsReceivableModel } from '../src/models/cash.model';
import { PaymentModel } from '../src/models/orders-build.model';
import { MongoOrderPaymentRepository } from '../src/repositories/orders-build.repository';
import { MongoSettlementRepository } from '../src/repositories/settlement.repository';
import { MongoTdsRepository } from '../src/repositories/tds.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';

/**
 * Brief 26 revisions 10 and 11 in MongoDB: payouts of one store, providers' fee invoices, payments marked against a
 * payment method, and TDS customers deduct from us.
 *   node scripts/secrets/test-login.mjs run saha_textile_r10_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/revision-10-11.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('revisions 10 and 11 (integration, rs0)', () => {
	const settlements = new MongoSettlementRepository();
	const payments = new MongoOrderPaymentRepository();
	const tds = new MongoTdsRepository();
	const tx = new MongoTransactionManager();
	const at = '2026-11-30T06:00:00.000Z';
	const payout = (id: string, over: Partial<Settlement> = {}): Settlement => ({
		id,
		kind: 'card_machine',
		provider: 'Pine Labs',
		payoutReference: `UTR_${id}`,
		date: '2026-11-22',
		bankAccountId: 'bank_1',
		locationId: null,
		rows: [],
		grossPaise: 100,
		chargesPaise: 2,
		gstPaise: 0,
		keptBackPaise: 0,
		netPaise: 98,
		expectedPaise: null,
		differencePaise: 0,
		differingRows: 0,
		matched: 0,
		voucherId: null,
		fileName: 'payouts.csv',
		createdAt: at,
		createdBy: null,
		...over,
	});
	const row = (instrumentId: string) => ({
		reference: 'b1',
		grossPaise: 100,
		chargesPaise: 2,
		gstPaise: 0,
		salesDate: null,
		keptBackPaise: 0,
		expectedChargesPaise: null,
		orderId: null,
		orderNumber: null,
		paymentId: null,
		cardSalesPaise: 100,
		instrumentId,
	});
	const fee = (id: string, over: Partial<FeeInvoice> = {}): FeeInvoice => ({
		id,
		methodRowId: 'pm_pine',
		month: '2026-11',
		number: `PL/${id}`,
		date: '2026-12-05',
		lines: [{ what: 'MDR', taxableINR: 12.4, gstINR: 2.23, how: 'keptFromPayouts' }],
		provider: 'Pine Labs',
		supplierId: 'sup_pine',
		supplierName: 'Pine Labs Pvt Ltd',
		supplierGstin: null,
		interState: true,
		status: 'saved',
		booked: { chargesPaise: 1_236, gstPaise: 222, payouts: 9 },
		adjustmentVoucherId: null,
		bankVoucherId: null,
		expenseBillId: null,
		createdAt: at,
		createdBy: null,
		matchedAt: null,
		...over,
	});
	const payment = (id: string, over: Partial<OrderPayment> = {}): OrderPayment =>
		({
			id,
			orderId: 'ord_1',
			method: 'card',
			state: 'received',
			amountINR: 10,
			currency: 'INR',
			amount: 10,
			reference: id,
			gateway: null,
			receivedOn: '2026-11-30',
			methodId: 'pm_card',
			instrumentId: 'pm_plutus2',
			placeLocationId: 'loc_b',
			placeName: 'Behala store',
			recordedBy: null,
			recordedAt: at,
			...over,
		}) as OrderPayment;
	const receivable = (id: string, over: Partial<TdsReceivable> = {}): TdsReceivable => ({
		id,
		date: '2026-11-12',
		businessId: 'biz_1',
		partyName: 'Bharat Weaves Pvt Ltd',
		section: '194Q',
		amountINR: 50,
		receiptId: 'rcpt_1',
		receiptNumber: 'RC/26-27/000312',
		in26as: false,
		in26asOn: null,
		reversed: false,
		createdAt: at,
		createdBy: null,
		...over,
	});

	beforeAll(async () => {
		await connectMongo();
		await Promise.all([
			SettlementModel.syncIndexes(),
			FeeInvoiceModel.syncIndexes(),
			TdsReceivableModel.syncIndexes(),
		]);
		await Promise.all([
			SettlementModel.deleteMany({}),
			FeeInvoiceModel.deleteMany({}),
			TdsReceivableModel.deleteMany({}),
			PaymentModel.deleteMany({ _id: /^r11_/ }),
		]);
	});
	afterAll(async () => {
		await Promise.all([
			SettlementModel.deleteMany({}),
			FeeInvoiceModel.deleteMany({}),
			TdsReceivableModel.deleteMany({}),
			PaymentModel.deleteMany({ _id: /^r11_/ }),
		]);
		await disconnectMongo();
	});

	it('K8: lists one store’s payouts, its own and those matched to its machines', async () => {
		await settlements.insert(payout('own', { locationId: 'loc_b' }));
		await settlements.insert(payout('machine', { rows: [row('pm_plutus2')] }));
		await settlements.insert(payout('other', { rows: [row('pm_plutus1')] }));
		const query = {
			kind: 'card_machine' as const,
			from: '2026-11-01',
			to: '2026-11-30',
			page: 1,
			pageSize: 10,
			show: 'all' as const,
		};
		const behala = await settlements.list({ ...query, locationId: 'loc_b' }, ['pm_plutus2']);
		expect(behala.items.map((s) => s.id).sort()).toEqual(['machine', 'own']);
		expect((await settlements.list({ ...query, locationId: 'loc_b' })).items.map((s) => s.id)).toEqual(['own']);
		expect((await settlements.list(query)).total).toBe(3);
	});

	it('H8: keeps one fee invoice per provider and month, lists a month or all, and saves it matched', async () => {
		await settlements.insertFeeInvoice(fee('f1'));
		await settlements.insertFeeInvoice(fee('f2', { month: '2026-10' }));
		await expect(settlements.insertFeeInvoice(fee('f3'))).rejects.toThrow('fee_invoice_month_taken');
		// Any other failure is passed on as it came (an id that can't be a string).
		await expect(
			settlements.insertFeeInvoice({ ...fee('f9'), id: { not: 'an id' } as unknown as string, month: '2026-08' }),
		).rejects.not.toThrow('fee_invoice_month_taken');
		expect((await settlements.feeInvoices('2026-11')).map((f) => f.id)).toEqual(['f1']);
		expect((await settlements.feeInvoices()).map((f) => f.id)).toEqual(['f1', 'f2']);
		expect(await settlements.feeInvoice('nope')).toBeNull();
		await tx.withTransaction((context) =>
			settlements.saveFeeInvoice({ ...fee('f1'), status: 'matched', adjustmentVoucherId: 'jv_1' }, context),
		);
		expect(await settlements.feeInvoice('f1')).toMatchObject({ status: 'matched', adjustmentVoucherId: 'jv_1' });
	});

	it('K7, K9: lists the payments marked against a payment method, received between two days', async () => {
		await payments.save(payment('r11_a'));
		await payments.save(payment('r11_b', { receivedOn: '2026-11-29' }));
		await payments.save(payment('r11_c', { methodId: null }));
		await payments.save(payment('r11_d', { state: 'pending' }));
		const found = await payments.listMarkedReceived('2026-11-30', '2026-11-30');
		expect(found.filter((p) => p.id.startsWith('r11_')).map((p) => [p.id, p.placeName])).toEqual([
			['r11_a', 'Behala store'],
		]);
	});

	it('H7: keeps TDS customers deducted, lists a period and ticks what 26AS shows', async () => {
		await tx.withTransaction((context) => tds.insertReceivable(receivable('t1'), context));
		await tds.insertReceivable(receivable('t2', { date: '2026-10-01' }));
		expect((await tds.receivables('2026-11-01', '2026-11-30')).map((r) => r.id)).toEqual(['t1']);
		expect(await tds.receivable('t2')).toMatchObject({ id: 't2', date: '2026-10-01' });
		expect(await tds.receivable('nope')).toBeNull();
		expect(await tds.markIn26as('t1', true, '2026-12-02')).toMatchObject({ in26as: true, in26asOn: '2026-12-02' });
		expect(await tds.markIn26as('t1', false, '2026-12-02')).toMatchObject({ in26as: false, in26asOn: null });
		await expect(tds.markIn26as('nope', true, null)).rejects.toThrow('tds_receivable_unknown');
	});
});
