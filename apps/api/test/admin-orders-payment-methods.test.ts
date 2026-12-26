import { ManualPaymentWrite, Order, OrderSettings, type OrderPayment } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * Brief 26 revision 9 (F4): Record payment picks a method from Settings › Payment methods and the machine, QR code or
 * bank inside it; the payment keeps them, with the method's printed name. A screen that sends none keeps the order
 * settings' switches, which have no card machine.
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
	const methods = {
		resolve: vi.fn(
			async (
				_screen: string,
				_place: string | undefined,
				kind: string,
				methodId: string,
				instrumentId: string | null,
			) => {
				if (kind !== 'card') throw new Error('payment_method_kind_mismatch');
				return {
					methodId,
					instrumentId: instrumentId ?? 'pm_plutus2',
					methodName: { en: 'Card', bn: 'কার্ড' },
					instrumentName: 'Pine Labs › Plutus 2',
				};
			},
		),
		markUsed: vi.fn(async () => undefined),
		// Revision 11 (Q-b): where the payment was taken; none sent and no chip store: not at a store.
		placeOf: vi.fn(async (_by: string | null, given: string | null | undefined) => ({
			locationId: given ?? null,
			name: given ? 'Behala store' : null,
		})),
	};
	(service as unknown as { paymentMethods: unknown }).paymentMethods = methods;
	return { service, payments, methods, current: () => stored };
}

const pay = (over: Partial<ManualPaymentWrite> = {}) =>
	ManualPaymentWrite.parse({
		method: 'card',
		amountINR: 5_000,
		reference: '662104',
		receivedOn: '2026-11-28',
		revision: 0,
		...over,
	});

describe('Record payment with a method from Settings › Payment methods (F4)', () => {
	it('keeps the method, the machine picked, the printed name and where it was taken, and fixes their kind', async () => {
		// Revision 11 (Q-b): the list follows where the payment was taken, never where the order ships from.
		const { service, payments, methods } = harness(order({ shipsFromLocationId: 'loc_g' }), [RECEIVED]);
		await service.recordPayment(
			'ord_1',
			pay({ methodId: 'pm_card', instrumentId: 'pm_plutus2', placeLocationId: 'loc_b' }),
			actor,
			NOW,
		);
		expect(methods.placeOf).toHaveBeenCalledWith(actor.id, 'loc_b');
		expect(methods.resolve).toHaveBeenCalledWith('recordPayment', 'loc_b', 'card', 'pm_card', 'pm_plutus2');
		expect(payments.at(-1)).toMatchObject({
			method: 'card',
			methodId: 'pm_card',
			instrumentId: 'pm_plutus2',
			methodName: { en: 'Card', bn: 'কার্ড' },
			instrumentName: 'Pine Labs › Plutus 2',
			placeLocationId: 'loc_b',
			placeName: 'Behala store',
		});
		expect(methods.markUsed).toHaveBeenCalledWith(['pm_card', 'pm_plutus2'], {});
	});

	it('passes no store for a payment not taken at one, and lets the methods refuse a wrong pick', async () => {
		const { service, methods } = harness(order({ shipsFromLocationId: 'loc_b' }), [RECEIVED]);
		await service.recordPayment('ord_1', pay({ methodId: 'pm_card' }), actor, NOW);
		expect(methods.resolve).toHaveBeenCalledWith('recordPayment', undefined, 'card', 'pm_card', undefined);
		await expect(
			service.recordPayment('ord_1', pay({ method: 'upi', methodId: 'pm_card' }), actor, NOW),
		).rejects.toThrow('payment_method_kind_mismatch');
	});

	it('refuses a card payment from a screen that sends no method, and keeps the switches for the rest', async () => {
		const { service, payments, methods } = harness(order(), [RECEIVED]);
		const refused = await service.recordPayment('ord_1', pay(), actor, NOW).catch((e: unknown) => e);
		expect(status(refused)).toBe(409);
		expect(issue(refused)?.code).toBe('method_off');
		await service.recordPayment('ord_1', pay({ method: 'bankTransfer', reference: 'UTR 1' }), actor, NOW);
		expect(payments.at(-1)).not.toHaveProperty('methodId');
		expect(payments.at(-1)).toMatchObject({ placeLocationId: null, placeName: null });
		expect(methods.resolve).not.toHaveBeenCalled();
		expect(methods.markUsed).not.toHaveBeenCalled();
	});

	it('refuses a card payment when Settings › Payment methods isn’t wired, even with a method sent', async () => {
		const { service } = harness(order(), [RECEIVED]);
		(service as unknown as { paymentMethods: unknown }).paymentMethods = null;
		const refused = await service
			.recordPayment('ord_1', pay({ methodId: 'pm_card' }), actor, NOW)
			.catch((e: unknown) => e);
		expect(issue(refused)?.code).toBe('method_off');
	});
});
