import { afterEach, describe, expect, it, vi } from 'vitest';

import { couponUsesFollowTheirOrders } from '../src/migrations/coupon-uses-follow-orders';
import { blankStoredPayLinks } from '../src/migrations/pay-links-not-stored';
import { cancelVouchersOfReversedPayments } from '../src/migrations/payment-vouchers-of-reversed-payments';
import { givePayoutsTheirReferences } from '../src/migrations/payout-holds';
import { keepPayPalFeeAndExchangeApart } from '../src/migrations/paypal-fee-and-exchange';
import { addReceiptTdsRowsLeftOut } from '../src/migrations/receipt-tds-rows-left-out';
import { tieTdsDeductions } from '../src/migrations/tds-deductions-tied';
import { SettlementModel } from '../src/models/bank.model';
import { TdsChallanModel, TdsDeductionModel, TdsReceivableModel } from '../src/models/cash.model';
import { OrderModel } from '../src/models/index';
import {
	CouponModel,
	CouponUseModel,
	LedgerEntryModel,
	PaymentModel,
	PaymentRequestModel,
	ShipmentModel,
} from '../src/models/orders-build.model';
import { SupplierPaymentModel } from '../src/models/purchasing.model';
import { PaymentVoucherModel } from '../src/models/self-invoices.model';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, everything, ownDatabase, put, refuseNext, stored } from './own-database';
import { AT, NOW, now, orderRow, parcelRow, paymentRow } from './row-fixtures';

/**
 * Release steps on payments, payouts, TDS and coupon uses, each on a database of its own: the parts the suites beside
 * this one do not reach (rows that cannot be read, one row alone, long lists, a server that refuses).
 */
describe.skipIf(!hasMongoEnv())('payments from before (integration, rs0)', () => {
	ownDatabase('step_payments');
	afterEach(() => vi.restoreAllMocks());

	it('payment links: blanks one link, still open or not, and nothing the second time', async () => {
		const none =
			'0 stored payment links blanked; 0 of them on a request still open, which gets a new link the first time it is sent again';
		expect(await blankStoredPayLinks(now())).toBe(none);
		await put(
			PaymentRequestModel,
			{ _id: 'r1', status: 'active', expiresAt: '2026-12-31T00:00:00.000Z', ourUrl: 'https://shop.test/pay/abc' },
			{ _id: 'r2', status: 'active', expiresAt: '2026-12-31T00:00:00.000Z', ourUrl: null },
		);
		expect(await blankStoredPayLinks(now())).toBe(
			'1 stored payment link blanked; 1 of them on a request still open, which gets a new link the first time it is sent again',
		);
		expect((await stored(PaymentRequestModel, 'r1'))?.['ourUrl']).toBeNull();
		expect(await blankStoredPayLinks(now())).toBe(none);
	});

	it('payment vouchers: cancelled with a payment reversed before a person and a reason were kept', async () => {
		const right = 'every payment voucher that says "Paid" stands for a payment that stands';
		expect(await cancelVouchersOfReversedPayments()).toBe(right);
		await put(SupplierPaymentModel, { _id: 'sp1', reversedAt: NOW }, { _id: 'sp2' });
		const voucher = (id: string, supplierPaymentId: string): Doc => ({
			_id: id,
			number: `PV/26-27/${id}`,
			date: '2026-12-02',
			supplierId: 'sup',
			payeeName: 'Rang Textiles',
			payeeAddress: 'Barasat',
			against: { kind: 'purchaseEntry', id: 'pe1', number: 'RT-101' },
			amountINR: 5_000,
			mode: 'bank_transfer',
			reference: null,
			paidFromLedgerId: 'bank',
			reverseChargeTaxINR: null,
			supplierPaymentId,
			journalVoucherId: null,
			locationId: 'loc',
			createdAt: AT,
			createdBy: null,
			status: 'paid',
		});
		await put(PaymentVoucherModel, voucher('000001', 'sp1'), voucher('000002', 'sp2'));
		expect(await cancelVouchersOfReversedPayments()).toBe(
			'cancelled with the payment they were issued for: PV/26-27/000001 (RT-101)',
		);
		expect(await stored(PaymentVoucherModel, '000001')).toMatchObject({
			status: 'cancelled',
			cancelledAt: NOW,
			cancelledBy: null,
			cancelReason: null,
			reversalVoucherId: null,
		});
		expect((await stored(PaymentVoucherModel, '000002'))?.['status']).toBe('paid');
		expect(await cancelVouchersOfReversedPayments()).toBe(right);
	});

	describe('payouts and their references', () => {
		const payout = (id: string, over: Doc = {}): Doc => ({
			_id: id,
			kind: 'gateway',
			provider: 'ccavenue',
			payoutReference: `UTR ${id}`,
			date: '2026-12-02',
			bankAccountId: 'bank',
			netPaise: 123_456_78,
			undone: null,
			createdAt: AT,
			...over,
		});

		it('gives each its references', async () => {
			expect(await givePayoutsTheirReferences()).toBe('payouts: every one has its references');
			await put(SettlementModel, payout('a1'), payout('a2'), payout('a3', { undone: { at: NOW } }));
			expect(await givePayoutsTheirReferences()).toBe('payouts: 2 given their references');
			expect((await allStored(SettlementModel)).map((row) => [row['_id'], row['holds'] ?? null])).toEqual([
				['a1', ['gateway|bank:bank|UTRA1', 'gateway|gateway:ccavenue|UTRA1']],
				['a2', ['gateway|bank:bank|UTRA2', 'gateway|gateway:ccavenue|UTRA2']],
				['a3', null],
			]);
			expect(await givePayoutsTheirReferences()).toBe('payouts: every one has its references');
		});

		it('names ten of the payouts an older import already booked, and stops on any other refusal', async () => {
			await SettlementModel.createIndexes();
			await put(SettlementModel, payout('a1'));
			expect(await givePayoutsTheirReferences()).toBe('payouts: 1 given their references');
			await put(
				SettlementModel,
				...Array.from({ length: 11 }, (_, n) =>
					payout(`b${String(n).padStart(2, '0')}`, { payoutReference: 'UTR A1' }),
				),
			);
			const said = await givePayoutsTheirReferences();
			expect(said).toMatch(
				/^FOR A PERSON: payouts: 0 given their references; 11 are payouts an older import already booked\. /,
			);
			expect(said.match(/UTR A1 of 2026-12-02, imported as "ccavenue", ₹1,23,456\.78/g)).toHaveLength(10);
			expect(said).toMatch(/₹1,23,456\.78; and 1 more\)\. No money or voucher was changed$/);
			refuseNext(SettlementModel, 'updateOne', 13);
			await expect(givePayoutsTheirReferences()).rejects.toThrow('refused by the server');
			expect((await allStored(SettlementModel, { holds: { $exists: true } })).map((row) => row['_id'])).toEqual([
				'a1',
			]);
		});
	});

	it('PayPal: leaves a payment it cannot read, and counts one in the singular', async () => {
		const paypal = (id: string, over: Doc = {}) =>
			paymentRow(id, 'o1', 5_040, {
				method: 'gateway',
				gatewayKey: `paypal:${id}`,
				gateway: { id: 'paypal', attemptId: `att_${id}`, reference: id, requestId: null },
				paypal: {
					grossAmount: 60,
					grossCurrency: 'USD',
					paypalFee: 2.46,
					netAmount: 57.54,
					receivableINR: 4_833.6,
					exchangeRate: null,
					source: 'capture',
				},
				...over,
			});
		await put(PaymentModel, paypal('p1'), paypal('p2', { amountINR: 'five thousand' }));
		// PayPal's $2.46 at the rate it paid at (₹4,833.60 for $57.54) is ₹206.65; ₹5,040 less it and the ₹4,833.60 is ₹0.25.
		expect(await keepPayPalFeeAndExchangeApart()).toBe(
			'1 PayPal payment given PayPal’s fee and the exchange result as separate figures; 0 already right; 0 with no rupees on PayPal’s record, left as they are; 1 could not be read and were left',
		);
		expect((await stored(PaymentModel, 'p1'))?.['expected']).toEqual({
			chargesPaise: 20_665,
			gstPaise: 0,
			netPaise: 483_360,
			exchangePaise: 25,
			source: 'gateway',
		});
		expect(await stored(PaymentModel, 'p2')).not.toHaveProperty('expected');
	});

	it('receipts with TDS: two rows, one from before receipts had numbers, and none for a receipt that is gone', async () => {
		const receipt = (id: string, over: Doc = {}): Doc => ({
			_id: `led_${id}`,
			businessId: 'biz',
			side: 'receivable',
			kind: 'receipt',
			amountINR: -9_900,
			documentType: 'receipt',
			documentId: id,
			documentNumber: `RC/${id}`,
			at: AT,
			by: 'staff_1',
			...over,
		});
		const tds = (receiptId: string): Doc => ({
			_id: `tds_${receiptId}`,
			section: '194Q',
			amountINR: 100,
			receiptId,
		});
		await put(LedgerEntryModel, receipt('r1'), receipt('r2', { documentNumber: undefined }));
		await put(TdsReceivableModel, tds('r1'), tds('r2'), tds('r_gone'));
		const done =
			"with TDS got the row that clears it from the customer's account (release step 0026 had added none); the books take their TDS leg at the API's next start";
		expect(await addReceiptTdsRowsLeftOut()).toBe(`2 receipts ${done}`);
		expect(
			(await allStored(LedgerEntryModel, { kind: 'tdsDeducted' })).map((row) => [
				row['_id'],
				row['amountINR'],
				row['documentNumber'],
				row['note'],
			]),
		).toEqual([
			['led_tds_r1', -100, 'RC/r1', '194Q'],
			['led_tds_r2', -100, null, '194Q'],
		]);
		expect(await addReceiptTdsRowsLeftOut()).toBe(
			'every business receipt with TDS has its row on the customer account',
		);
	});

	it('TDS deductions: says so when each one a challan paid names it', async () => {
		const right = 'TDS deductions: every one a challan paid names it';
		expect(await tieTdsDeductions()).toBe(right);
		await put(TdsChallanModel, {
			_id: 'ch1',
			month: '2026-11',
			code: '194C',
			amountINR: 100,
			paidOn: '2026-12-05',
			cin: 'CIN00001',
			paidFromLedgerId: 'bank',
			voucherId: 'jv1',
			createdAt: AT,
			createdBy: null,
			undone: null,
		});
		await put(TdsDeductionModel, {
			_id: 'd1',
			date: '2026-11-10',
			supplierId: 'sup',
			partyName: 'Rang Textiles',
			partyPan: 'AAKFR1234M',
			key: 'contract',
			code: '194C',
			name: 'Contract work',
			baseINR: 5_000,
			ratePercent: 2,
			amountINR: 100,
			noPan: false,
			source: { type: 'supplierPayment', id: 'sp1', number: 'PV/1' },
			challanId: null,
			reversed: false,
			createdAt: AT,
			createdBy: null,
		});
		expect(await tieTdsDeductions()).toBe(
			'TDS deductions: 1 took the challan that paid it; 0 not covered by a challan yet',
		);
		expect((await stored(TdsDeductionModel, 'd1'))?.['challanId']).toBe('ch1');
		const before = await everything();
		expect(await tieTdsDeductions()).toBe(right);
		expect(await everything()).toEqual(before);
	});

	it('coupon uses: a cancelled order whose parcel had left keeps its use', async () => {
		expect(await couponUsesFollowTheirOrders()).toMatch(/^coupon uses: 0 read, 0 marked held .* 0 given back /);
		await put(CouponModel, { _id: 'c1', code: 'PUJA', usedCount: 2 });
		await put(
			CouponUseModel,
			{ _id: 'c1:o1', couponId: 'c1', orderId: 'o1', buyerKey: 'b', at: AT },
			{ _id: 'c1:o2', couponId: 'c1', orderId: 'o2', buyerKey: 'b', at: AT },
		);
		await put(OrderModel, orderRow('o1', { status: 'cancelled' }), orderRow('o2', { status: 'cancelled' }));
		await put(ShipmentModel, parcelRow('s1', 'o1', ['a'], { status: 'returned' }));
		expect(await couponUsesFollowTheirOrders()).toBe(
			'coupon uses: 2 read, 0 marked held on orders waiting for payment, 1 given back from orders cancelled before any parcel left',
		);
		expect((await allStored(CouponUseModel)).map((row) => row['_id'])).toEqual(['c1:o1']);
		expect((await stored(CouponModel, 'c1'))?.['usedCount']).toBe(1);
	});
});
