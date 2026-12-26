import { describe, expect, it } from 'vitest';

import {
	canMoveTo,
	movedSince,
	type StatusMachineOrder,
	type StatusMachineSettings,
} from '../src/orders/status-machine';

/** Packing and cancelling around the stock-out note and its tax invoice (Order to Invoice brief, 22 Dec 2026). */

const settings: StatusMachineSettings = {
	outForDeliveryOnlyFromCourier: true,
	eInvoiceRequired: false,
	eWayBillThresholdINR: null,
	courierConnected: false,
};
const order = (over: Partial<StatusMachineOrder> = {}): StatusMachineOrder =>
	({
		status: 'processing',
		lines: [{ madeToOrder: false }],
		placeable: true,
		buyerKind: 'consumer',
		goodsINR: 1_000,
		hasEInvoice: false,
		hasEWayBill: false,
		...over,
	}) as StatusMachineOrder;
const reason = (over: Partial<StatusMachineOrder>, to: 'packed' | 'cancelled', withCreditNote = false) => {
	const move = canMoveTo(order(over), to, settings, { withCreditNote });
	return move.allowed ? null : move.reason;
};

describe('packing', () => {
	it('waits for tax invoices to be on, and for the order’s own', () => {
		expect(reason({}, 'packed')).toBeNull();
		expect(reason({ taxInvoicesOff: true }, 'packed')).toBe('taxInvoicesOff');
		expect(reason({ invoiceFirst: true }, 'packed')).toBe('invoiceFirst');
	});
});

describe('cancelling an order with a tax invoice standing', () => {
	it('is only for the step that makes its credit note too, once packed as well', () => {
		expect(reason({ invoiced: true }, 'cancelled')).toBe('cancelNeedsCreditNote');
		expect(reason({ invoiced: true }, 'cancelled', true)).toBeNull();
		expect(reason({ invoiced: true, status: 'packed' }, 'cancelled', true)).toBeNull();
		expect(reason({ status: 'packed' }, 'cancelled', true)).toBe('readyPastPacked');
	});
});

describe('a step asked from a page left open', () => {
	it('is stale once the order has moved from the status the page was opened on', () => {
		expect(movedSince('packed', 'processing')).toBe(true);
		expect(movedSince('packed', 'packed')).toBe(false);
		expect(movedSince('packed', null)).toBe(false);
		expect(movedSince('packed', undefined)).toBe(false);
	});
});
