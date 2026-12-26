import { ManualPaymentWrite, Order, OrderSettings, type OrderPayment } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * Brief 26 B9: payments recorded by hand on an order add up to its balance, worked out as settling does: the lines,
 * less the coupon, plus shipping, less what is already received. More than that is taken only as an advance, kept on
 * the order as paid ahead.
 */

const status = (error: unknown) => (error as { status?: number }).status;
const issue = (error: unknown) =>
	(error as { response?: { issues?: { code: string; path: string }[] } }).response?.issues?.[0];
const NOW = new Date('2026-11-28T06:00:00.000Z');
const actor = { id: 'adm_1', name: 'Staff' };
const address = {
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700029',
	country: 'IN',
};
const line = (lineId: string, lineTotalINR: number) => ({
	lineId,
	productId: `p_${lineId}`,
	title: { en: 'Kanjivaram saree' },
	sku: `SAR-${lineId}`,
	quantity: 1,
	unitPriceINR: lineTotalINR,
	unitPricePaid: lineTotalINR,
	lineTotalINR,
	lineTotalPaid: lineTotalINR,
});

/** Two sarees (₹40,000 and ₹20,000), a ₹5,000 coupon and ₹500 shipping: ₹55,500 in all, placed by hand. */
const order = (over: Record<string, unknown> = {}) =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2611-482190',
		currency: 'INR',
		lines: [line('l1', 40_000), line('l2', 20_000)],
		subtotalINR: 60_000,
		subtotalPaid: 60_000,
		totalINR: 55_500,
		totalPaid: 55_500,
		status: 'awaiting_payment',
		paymentStatus: 'unpaid',
		placedWith: 'manual',
		channel: 'admin',
		buyer: { kind: 'business', businessId: 'biz_1', name: 'Boutique Nila' },
		addresses: { billing: address, delivery: address },
		balance: {
			goodsINR: 60_000,
			couponINR: 5_000,
			shippingINR: 500,
			totalINR: 55_500,
			paidINR: 0,
			dueINR: 55_500,
			paidAheadINR: 0,
		},
		createdAt: '2026-11-20T05:00:00.000Z',
		...over,
	});

/** ₹20,000 by UPI already received on the order. */
const RECEIVED: OrderPayment = {
	id: 'pay_upi',
	orderId: 'ord_1',
	method: 'upi',
	state: 'received',
	amountINR: 20_000,
	currency: 'INR',
	amount: 20_000,
	reference: '402112345678',
	gateway: null,
	paypal: null,
	collector: null,
	collectedBy: null,
	receivedOn: '2026-11-21',
	receiptNumber: 'RC/26-27/000001',
	note: null,
	proofMediaId: null,
	recordedBy: 'adm_1',
	recordedAt: '2026-11-21T06:00:00.000Z',
};

function harness(start: Order, already: OrderPayment[] = []) {
	let stored = start;
	const payments = [...already];
	const service = new AdminOrdersService(
		{
			findById: async () => stored,
			update: async (next: Order) => {
				stored = { ...next, revision: next.revision + 1 };
				return stored;
			},
		} as never,
		{
			listByOrder: async () => payments,
			save: async (payment: OrderPayment) => {
				payments.push(payment);
				return payment;
			},
		} as never,
		{ listByOrder: async () => [] } as never,
		{ listByOrder: async () => [], courierNames: async () => [] } as never,
		{ get: async () => OrderSettings.parse({}) } as never,
		{ findById: async () => null } as never,
		{ balance: async () => 0, append: async () => undefined } as never,
		NOT_CONNECTED_EINVOICE,
		NOT_CONNECTED_EWAYBILL,
		{ issue: async () => `RC/26-27/00000${payments.length + 1}` } as never,
		{ check: async () => ({ ...address, countryCode: 'IN', gstStateCode: '19' }) } as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) } as never,
		{ reserve: async () => undefined } as never,
	);
	return { service, payments, current: () => stored };
}

const pay = (amountINR: number, over: Partial<ManualPaymentWrite> = {}) =>
	ManualPaymentWrite.parse({
		method: 'bankTransfer',
		amountINR,
		reference: 'UTR 5521',
		receivedOn: '2026-11-28',
		revision: 0,
		...over,
	});

describe('a payment by hand against what is due (B9)', () => {
	it('refuses more than is due, counting the coupon, the shipping and what is already received', async () => {
		// ₹55,500 less the ₹20,000 received: ₹35,500 due.
		const { service, payments, current } = harness(order(), [RECEIVED]);
		const refused = await service.recordPayment('ord_1', pay(35_501), actor, NOW).catch((e: unknown) => e);
		expect(status(refused)).toBe(409);
		expect(issue(refused)).toMatchObject({
			code: 'payment_over_balance',
			path: 'amountINR',
			params: { dueINR: 35_500 },
		});
		expect(payments).toEqual([RECEIVED]);
		expect(current().revision).toBe(0);
	});

	it('takes exactly what is due, and less, leaving the rest due', async () => {
		const exact = harness(order(), [RECEIVED]);
		const settled = await exact.service.recordPayment('ord_1', pay(35_500), actor, NOW);
		expect(settled.order.balance).toMatchObject({ paidINR: 55_500, dueINR: 0, paidAheadINR: 0 });
		expect(settled.order.paymentStatus).toBe('paid');
		const part = harness(order(), [RECEIVED]);
		const partly = await part.service.recordPayment('ord_1', pay(10_000), actor, NOW);
		expect(partly.order.balance).toMatchObject({ paidINR: 30_000, dueINR: 25_500 });
	});

	it('takes more than is due when it is marked as an advance, kept on the order as paid ahead', async () => {
		const { service, payments } = harness(order(), [RECEIVED]);
		const ahead = await service.recordPayment('ord_1', pay(40_000, { advance: true }), actor, NOW);
		expect(payments.at(-1)).toMatchObject({ amountINR: 40_000, state: 'received' });
		expect(ahead.order.balance).toMatchObject({ paidINR: 60_000, dueINR: 0, paidAheadINR: 4_500 });
		// Marked as no advance: refused like an unmarked one.
		const unmarked = harness(order(), [RECEIVED]);
		const refused = await unmarked.service
			.recordPayment('ord_1', pay(40_000, { advance: false }), actor, NOW)
			.catch((e: unknown) => e);
		expect(issue(refused)?.code).toBe('payment_over_balance');
	});

	it('works the due out from the lines alone on an order with no balance kept', async () => {
		const plain = () => harness(order({ balance: undefined, totalINR: 60_000, totalPaid: 60_000 }));
		const refused = await plain()
			.service.recordPayment('ord_1', pay(60_001), actor, NOW)
			.catch((e: unknown) => e);
		expect(issue(refused)?.code).toBe('payment_over_balance');
		const paid = await plain().service.recordPayment('ord_1', pay(60_000), actor, NOW);
		expect(paid.order.balance).toMatchObject({ couponINR: 0, shippingINR: 0, paidINR: 60_000, dueINR: 0 });
	});
});

describe('a bank transfer recorded but not yet arrived (B9)', () => {
	/** ₹20,000 by bank transfer, recorded as on its way: not yet received, but already promised. */
	const PENDING: OrderPayment = {
		...RECEIVED,
		id: 'pay_neft',
		method: 'bankTransfer',
		state: 'pending',
		reference: 'UTR 7781',
		receivedOn: null,
		receiptNumber: null,
	};

	it('counts against what is due, so a second payment can’t take the whole balance again', async () => {
		// ₹35,500 due after the UPI; ₹20,000 more is on its way: ₹15,500 is left.
		const { service, payments } = harness(order(), [RECEIVED, PENDING]);
		const refused = await service.recordPayment('ord_1', pay(20_000), actor, NOW).catch((e: unknown) => e);
		expect(issue(refused)).toMatchObject({
			code: 'payment_over_balance',
			path: 'amountINR',
			params: { dueINR: 15_500 },
		});
		expect(payments).toEqual([RECEIVED, PENDING]);
		expect(
			issue(await service.recordPayment('ord_1', pay(15_501), actor, NOW).catch((e: unknown) => e))?.code,
		).toBe('payment_over_balance');
	});

	it('takes what is left, or more marked as an advance', async () => {
		const left = harness(order(), [RECEIVED, PENDING]);
		await left.service.recordPayment('ord_1', pay(15_500), actor, NOW);
		expect(left.payments.at(-1)).toMatchObject({ amountINR: 15_500 });
		const ahead = harness(order(), [RECEIVED, PENDING]);
		await ahead.service.recordPayment('ord_1', pay(20_000, { advance: true }), actor, NOW);
		expect(ahead.payments.at(-1)).toMatchObject({ amountINR: 20_000 });
	});
});
