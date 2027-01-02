import type { OrderPayment, Settlement } from '@saha-textile/contracts';
import { PayoutHeldError } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { givePayoutsTheirReferences } from '../src/migrations/payout-holds';
import { SettlementModel } from '../src/models/bank.model';
import { PaymentModel } from '../src/models/orders-build.model';
import { PaymentMethodModel } from '../src/models/payment-method.model';
import { MongoOrderPaymentRepository } from '../src/repositories/orders-build.repository';
import { MongoSettlementRepository } from '../src/repositories/settlement.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';

/**
 * Gateway payouts and courier COD remittances (accounts brief Q10) in MongoDB:
 *   node scripts/secrets/test-login.mjs run saha_textile_bank_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/settlements.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('settlements (integration, rs0)', () => {
	const repo = new MongoSettlementRepository();
	const payments = new MongoOrderPaymentRepository();
	const tx = new MongoTransactionManager();
	const at = '2026-11-28T06:00:00.000Z';
	const settlement = (id: string, over: Partial<Settlement> = {}): Settlement => ({
		id,
		kind: 'gateway',
		provider: 'CCAvenue',
		payoutReference: `UTR_${id}`,
		date: '2026-11-22',
		bankAccountId: 'bank_1',
		locationId: null,
		rows: [
			{
				reference: 'tr_1',
				grossPaise: 100,
				chargesPaise: 2,
				gstPaise: 0,
				salesDate: null,
				keptBackPaise: 0,
				expectedChargesPaise: null,
				orderId: 'ord_1',
				orderNumber: 'ST-1',
				paymentId: 'pay_1',
				cardSalesPaise: null,
			},
		],
		grossPaise: 100,
		chargesPaise: 2,
		gstPaise: 0,
		keptBackPaise: 0,
		netPaise: 98,
		expectedPaise: null,
		differencePaise: 0,
		differingRows: 0,
		matched: 1,
		voucherId: null,
		fileName: 'payouts.csv',
		createdAt: at,
		createdBy: null,
		...over,
	});
	const payment = (id: string, over: Partial<OrderPayment> = {}): OrderPayment =>
		({
			id,
			orderId: 'ord_1',
			method: 'gateway',
			state: 'received',
			amountINR: 1,
			currency: 'INR',
			amount: 1,
			reference: id,
			gateway: { id: 'ccavenue', attemptId: `att_${id}`, reference: `tr_${id}`, requestId: null },
			receivedOn: '2026-11-10',
			recordedBy: null,
			recordedAt: at,
			...over,
		}) as OrderPayment;

	beforeAll(async () => {
		await connectMongo();
		await SettlementModel.syncIndexes();
		await Promise.all([SettlementModel.deleteMany({}), PaymentModel.deleteMany({ _id: /^stl_/ })]);
	});
	afterAll(async () => {
		await Promise.all([SettlementModel.deleteMany({}), PaymentModel.deleteMany({ _id: /^stl_/ })]);
		await disconnectMongo();
	});

	it('keeps each payout once, by its bank account and its provider, lists them by kind and period, and says which payments are paid', async () => {
		await tx.withTransaction(async (context) => {
			await repo.insert(settlement('s1', { gateway: 'ccavenue' }), context);
			await repo.insert(settlement('s2', { date: '2026-11-18', rows: [] }), context);
		});
		await repo.insert(settlement('s3', { kind: 'cod', provider: 'Shiprocket', rows: [] }));
		// The same transfer under another provider, and the same gateway's payout into another bank account.
		for (const over of [{ provider: 'PhonePe' }, { gateway: 'ccavenue' as const, bankAccountId: 'bank_2' }])
			await expect(repo.insert(settlement('s4', { payoutReference: 'utr_S1', ...over }))).rejects.toBeInstanceOf(
				PayoutHeldError,
			);
		// Any other trouble is not read as "imported already".
		await expect(repo.insert(settlement(undefined as never))).rejects.toThrow('_id');
		expect((await repo.get('s1'))?.netPaise).toBe(98);
		expect(await repo.get('nope')).toBeNull();
		const page = await repo.list({
			kind: 'gateway',
			from: '2026-11-01',
			to: '2026-11-30',
			page: 1,
			pageSize: 1,
			show: 'all',
		});
		expect([page.items.map((s) => s.id), page.total, page.counts, page.differences]).toEqual([
			['s1'],
			2,
			{ gateway: 2, cod: 1, card_machine: 0 },
			0,
		]);
		const hold = 'gateway|bank:bank_1|UTR_S1';
		expect(await repo.payoutsHolding([hold, 'gateway|bank:bank_1|UTR_X', 'cod|bank:bank_1|UTR_S1'])).toEqual([
			{ id: 's1', provider: 'CCAvenue', date: '2026-11-22', holds: [hold] },
		]);
		expect([...(await repo.settledPaymentIds(['pay_1', 'pay_2']))]).toEqual(['pay_1']);
	});

	it('lists only the payouts that differ from what was expected (brief 26 revision 8, E4)', async () => {
		await repo.insert(
			settlement('d1', { date: '2026-12-04', expectedPaise: 100, differencePaise: -16, differingRows: 1 }),
		);
		await repo.insert(settlement('d2', { date: '2026-12-05', expectedPaise: 98, differencePaise: 0 }));
		const query = { kind: 'gateway' as const, from: '2026-12-01', to: '2026-12-31', page: 1, pageSize: 10 };
		const differing = await repo.list({ ...query, show: 'differences' });
		expect([differing.items.map((s) => s.id), differing.total, differing.differences]).toEqual([['d1'], 1, 1]);
		expect((await repo.list({ ...query, show: 'all' })).total).toBe(2);
	});

	it('says the last day a gateway paid out into a bank account, by the payouts that stand', async () => {
		const paid = async (id: string, over: Partial<Settlement>) =>
			repo.insert(settlement(id, { gateway: 'paypal', provider: 'PayPal', bankAccountId: 'bank_last', ...over }));
		await paid('stl_last_1', { date: '2026-10-05' });
		await paid('stl_last_2', { date: '2026-10-19' });
		await paid('stl_last_3', { date: '2026-10-26', bankAccountId: 'bank_other' });
		await paid('stl_last_4', { date: '2026-10-27', gateway: 'ccavenue' });
		await paid('stl_last_5', {
			date: '2026-10-28',
			undone: {
				on: '2026-10-29',
				reason: 'Wrong file',
				at: '2026-10-29T06:00:00.000Z',
				by: null,
				voucherId: null,
			},
		});
		expect(await repo.lastPaidInto('paypal', 'bank_last')).toBe('2026-10-19');
		expect(await repo.lastPaidInto('razorpay', 'bank_last')).toBeNull();
		// Read in the step that decides on it: a payout booked there counts, and is gone with the step.
		const stopped = tx.withTransaction(async (context) => {
			const booked = {
				gateway: 'paypal',
				provider: 'PayPal',
				bankAccountId: 'bank_last',
				date: '2026-11-02',
			} as const;
			await repo.insert(settlement('stl_last_6', booked), context);
			expect(await repo.lastPaidInto('paypal', 'bank_last')).toBe('2026-11-02');
			throw new Error('stopped');
		});
		await expect(stopped).rejects.toThrow('stopped');
		expect(await repo.lastPaidInto('paypal', 'bank_last')).toBe('2026-10-19');
	});

	it('finds the payout that paid each of some payments (brief 26 revision 8, E3)', async () => {
		const two = settlement('p1', { payoutReference: 'UTR_p1', voucherId: 'jv_p1' });
		const rows = [
			{ ...two.rows[0], paymentId: 'pay_7' },
			{ ...two.rows[0], reference: 'tr_none', paymentId: null },
		] as typeof two.rows;
		await repo.insert({ ...two, rows });
		expect(await repo.payoutsOf(['pay_7', 'pay_unpaid'])).toEqual([
			{
				paymentId: 'pay_7',
				payoutReference: 'UTR_p1',
				date: '2026-11-22',
				bankAccountId: 'bank_1',
				voucherId: 'jv_p1',
			},
		]);
		expect(await repo.payoutsOf([])).toEqual([]);
	});

	it('says what the payouts that stand paid of each payment, and leaves an undone one out of everything (C-13)', async () => {
		const row = (paymentId: string | null, grossPaise: number) => ({
			...(settlement('x').rows[0] as Settlement['rows'][number]),
			paymentId,
			grossPaise,
		});
		await repo.insert(settlement('u2', { date: '2026-12-09', rows: [row('pay_u', 40), row('pay_v', 7)] }));
		await repo.insert(settlement('u1', { date: '2026-12-08', rows: [row('pay_u', 60), row(null, 5)] }));
		const paid = (paise: number, payoutReference: string, date: string) => ({
			paymentId: 'pay_u',
			paise,
			provider: 'CCAvenue',
			payoutReference,
			date,
		});
		expect(await repo.paidOutOf(['pay_u'])).toEqual([
			paid(60, 'UTR_u1', '2026-12-08'),
			paid(40, 'UTR_u2', '2026-12-09'),
		]);
		expect(await repo.paidOutOf([])).toEqual([]);

		const undone = { on: '2026-12-10', reason: 'the wrong file', at, by: 'adm_1', voucherId: null };
		expect(await tx.withTransaction((context) => repo.markUndone('u1', undone, context))).toBe(true);
		// A second undo finds nothing standing, and changes nothing.
		const second = { ...undone, reason: 'again' };
		expect(await tx.withTransaction((context) => repo.markUndone('u1', second, context))).toBe(false);
		expect((await repo.get('u1'))?.undone).toEqual(undone);
		expect(await repo.paidOutOf(['pay_u'])).toEqual([paid(40, 'UTR_u2', '2026-12-09')]);
		expect((await repo.payoutsOf(['pay_u'])).map((payout) => payout.payoutReference)).toEqual(['UTR_u2']);
		expect(await repo.payoutsHolding(['gateway|bank:bank_1|UTR_u1'])).toEqual([]);
		// Its references are free: the same payout is imported again.
		await repo.insert(settlement('u3', { payoutReference: 'UTR_u1', date: '2026-12-08' }));
	});

	it('takes the payments a payout pays, whichever of two imports comes first (C-13)', async () => {
		await payments.save(payment('stl_claim', { receivedOn: '2026-08-01' }));
		await tx.withTransaction((context) => payments.claimForPayout(['stl_claim'], context));
		await tx.withTransaction((context) => payments.claimForPayout([], context));
		const kept = await PaymentModel.findById('stl_claim').lean<{ payoutsRevision?: number }>().exec();
		expect(kept?.payoutsRevision).toBe(1);
		expect(await payments.findById('stl_claim')).toMatchObject({ amountINR: 1, state: 'received' });
	});

	it('lists the standing payouts with money waiting in Suspense, and saves a cleared row only over the copy it was read from (A-11)', async () => {
		const [matched] = settlement('w0').rows;
		const row = { ...(matched as Settlement['rows'][number]), orderId: null, orderNumber: null, paymentId: null };
		const waits = (id: string, date: string, over: Partial<Settlement> = {}) =>
			settlement(id, {
				date,
				matched: 0,
				waitingPaise: 100,
				rows: [{ ...row, waiting: { paise: 100, cleared: null } }],
				...over,
			});
		await repo.insert(waits('w2', '2026-12-05'));
		await repo.insert(waits('w1', '2026-12-04'));
		await repo.insert(waits('w3', '2026-12-03', { waitingPaise: 0 }));
		await repo.insert(waits('w4', '2026-12-02'));
		const mark = { on: '2026-12-06', reason: 'the wrong file', at, by: null, voucherId: null };
		await tx.withTransaction((context) => repo.markUndone('w4', mark, context));
		expect((await repo.waiting()).map((payout) => payout.id)).toEqual(['w1', 'w2']);

		const read = (await repo.get('w1')) as Settlement;
		const cleared = { on: '2026-12-06', at, voucherId: 'jv_9' };
		const next: Settlement = {
			...read,
			rows: [{ ...(matched as Settlement['rows'][number]), waiting: { paise: 100, cleared } }],
			matched: 1,
			expectedPaise: 98,
			waitingPaise: 0,
			// Nothing else of the payout is written here.
			fileName: 'another.csv',
		};
		const save = (payout: Settlement) => tx.withTransaction((context) => repo.saveCleared(payout, 100, context));
		expect([await save(next), await save(next)]).toEqual([true, false]);
		expect(await repo.get('w1')).toEqual({ ...next, fileName: 'payouts.csv' });
		expect((await repo.waiting()).map((payout) => payout.id)).toEqual(['w2']);
		expect((await repo.paidOutOf(['pay_1'])).some((paid) => paid.payoutReference === 'UTR_w1')).toBe(true);
		// A payout undone meanwhile keeps its rows as they were.
		expect(await save({ ...next, id: 'w4' })).toBe(false);
		expect((await repo.get('w4'))?.rows[0]?.waiting?.cleared).toBeNull();
	});

	it('says which refunds a payout’s refund rows took already, and keeps each refund row’s refund (F1)', async () => {
		const base = settlement('r1', { payoutReference: 'UTR_r1', refundPaise: 48_000 });
		const refundRow = {
			...base.rows[0],
			reference: 'ST-2612-000044',
			grossPaise: 0,
			refundPaise: 48_000,
			paymentId: null,
			refundDocument: { type: 'refundVoucher' as const, id: 'rf_14', number: 'RF/26-27/000014' },
		};
		await repo.insert({ ...base, rows: [base.rows[0], refundRow] as typeof base.rows });
		const kept = await repo.get('r1');
		expect([kept?.refundPaise, kept?.rows[1]?.refundDocument?.number]).toEqual([48_000, 'RF/26-27/000014']);
		expect([...(await repo.refundDocumentsTaken(['rf_14', 'cn_2']))]).toEqual(['rf_14']);
		expect([...(await repo.refundDocumentsTaken([]))]).toEqual([]);
	});

	it('gives payouts saved before their references, and names one booked twice for a person (release step 0104)', async () => {
		await SettlementModel.deleteMany({});
		await PaymentMethodModel.deleteMany({ _id: /^stl_pm_/ });
		await PaymentMethodModel.collection.insertMany([
			{ _id: 'stl_pm_gw', parentId: null, name: { en: 'Gateways', bn: '' }, gateway: null },
			{ _id: 'stl_pm_cca', parentId: 'stl_pm_gw', name: { en: 'CCAvenue', bn: '' }, gateway: 'ccavenue' },
		] as never[]);
		const saved = (id: string, over: Partial<Settlement>) => {
			const { id: _id, ...rest } = settlement(id, over);
			return { _id: id, ...rest };
		};
		await SettlementModel.collection.insertMany([
			saved('m2', { provider: 'CC Avenue', payoutReference: 'UTR_1', createdAt: '2026-12-02T06:00:00.000Z' }),
			saved('m1', { provider: 'ccavenue', payoutReference: 'UTR_1', createdAt: '2026-12-01T06:00:00.000Z' }),
			saved('m3', { kind: 'card_machine', provider: 'Pine Labs', payoutReference: 'P1', methodRowId: 'pm_pine' }),
			saved('m4', { kind: 'cod', provider: 'Shiprocket', payoutReference: 'P1' }),
		] as never[]);
		const twice = 'UTR_1 of 2026-11-22, imported as "CC Avenue", ₹0.98). No money or voucher was changed';
		const first = await givePayoutsTheirReferences();
		expect(first).toContain('payouts: 3 given their references; 1 is a payout an older import already booked');
		expect(first).toContain(twice);
		const kept = await SettlementModel.find({}, { gateway: 1, methodRowId: 1, holds: 1, provider: 1 })
			.sort({ _id: 1 })
			.lean<Record<string, unknown>[]>();
		expect(kept).toEqual([
			{
				_id: 'm1',
				provider: 'ccavenue',
				gateway: 'ccavenue',
				methodRowId: 'stl_pm_cca',
				holds: ['gateway|bank:bank_1|UTR_1', 'gateway|gateway:ccavenue|UTR_1'],
			},
			{ _id: 'm2', provider: 'CC Avenue' },
			{
				_id: 'm3',
				provider: 'Pine Labs',
				gateway: null,
				methodRowId: 'pm_pine',
				holds: ['card_machine|bank:bank_1|P1', 'card_machine|row:pm_pine|P1'],
			},
			{ _id: 'm4', provider: 'Shiprocket', gateway: null, holds: ['cod|bank:bank_1|P1'] },
		]);
		// Run again: the three are left as they are, and the one booked twice is named again.
		const again = await givePayoutsTheirReferences();
		expect(again).toContain('payouts: 0 given their references; 1 is');
		await SettlementModel.deleteOne({ _id: 'm2' });
		expect(await givePayoutsTheirReferences()).toBe('payouts: every one has its references');
		await PaymentMethodModel.deleteMany({ _id: /^stl_pm_/ });
	});

	it('lists gateway payments that came in between two days', async () => {
		await payments.save(payment('stl_a'));
		await payments.save(payment('stl_b', { receivedOn: '2026-11-20' }));
		await payments.save(payment('stl_c', { method: 'upi', gateway: null }));
		await payments.save(payment('stl_d', { state: 'failed' }));
		const found = await payments.listGatewayReceived('2026-11-01', '2026-11-15');
		expect(found.map((p) => p.id)).toEqual(['stl_a']);
	});

	it('lists counter card payments that came in between two days (revision 6, C2)', async () => {
		await payments.save(payment('stl_card_a', { method: 'card', gateway: null, receivedOn: '2026-11-11' }));
		await payments.save(payment('stl_card_b', { method: 'card', gateway: null, receivedOn: '2026-11-12' }));
		await payments.save(payment('stl_card_c', { method: 'card', gateway: null, state: 'void' }));
		expect((await payments.listCardReceived('2026-11-11', '2026-11-11')).map((p) => p.id)).toEqual(['stl_card_a']);
	});
});
