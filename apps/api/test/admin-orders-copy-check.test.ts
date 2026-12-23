import { ConflictException } from '@nestjs/common';
import { type LedgerEntry, Order, type OrderPayment, OrderSettings } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrdersController } from '../src/admin-orders/admin-orders.controller';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';

/**
 * Copy check, brief "Refunds, fees and draft entries" §5 (owner, C1, 19 Dec 2026).
 * Item 5: the status menu's own step never cancels an order whose money or tax invoice still stands. A received payment
 * with money left to give back is pointed to Cancel and refund, an issued tax invoice to a credit note. A cancel that is
 * allowed releases the order's on-account amount in the business account with a reversing entry, in the cancel's own
 * transaction.
 * Item 10: once a tax invoice is issued, the order's invoice address stays as the invoice printed it; the refusal says
 * how to correct it (a credit note against the invoice, then a new invoice).
 */

const NOW = new Date('2026-12-19T06:00:00.000Z');
const address = {
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700029',
	country: 'IN',
};
const line = {
	lineId: 'l1',
	productId: 'p1',
	title: { en: 'Kanjivaram saree' },
	sku: 'SAR-1',
	quantity: 1,
	unitPriceINR: 6_000,
	unitPricePaid: 6_000,
	lineTotalINR: 6_000,
	lineTotalPaid: 6_000,
};
const baseOrder = Order.parse({
	id: 'ord_1',
	orderNumber: 'ST-2612-482190',
	currency: 'INR',
	lines: [line],
	subtotalINR: 6_000,
	subtotalPaid: 6_000,
	totalINR: 6_000,
	totalPaid: 6_000,
	status: 'placed',
	paymentStatus: 'unpaid',
	channel: 'admin',
	buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das' },
	addresses: { billing: address, delivery: address },
	balance: {
		goodsINR: 6_000,
		couponINR: 0,
		shippingINR: 0,
		totalINR: 6_000,
		paidINR: 0,
		dueINR: 6_000,
		paidAheadINR: 0,
	},
	createdAt: '2026-12-18T05:00:00.000Z',
});
const onAccountOrder = Order.parse({
	...baseOrder,
	paymentStatus: 'on_account',
	placedWith: 'onAccount',
	buyer: { kind: 'business', businessId: 'biz_1', customerId: null, name: 'Basak Textiles' },
});

const received = (over: Partial<OrderPayment> = {}): OrderPayment =>
	({
		id: 'pay_1',
		orderId: 'ord_1',
		method: 'upi',
		state: 'received',
		amountINR: 6_000,
		currency: 'INR',
		amount: 6_000,
		reference: '402112345678',
		gateway: null,
		paypal: null,
		collector: null,
		collectedBy: null,
		receivedOn: '2026-12-18',
		receiptNumber: 'RC/26-27/000001',
		note: null,
		proofMediaId: null,
		recordedBy: 'adm_1',
		recordedAt: '2026-12-18T05:00:00.000Z',
		...over,
	}) as OrderPayment;

const entry = (over: Partial<LedgerEntry> = {}): LedgerEntry => ({
	id: 'led_order',
	businessId: 'biz_1',
	side: 'receivable',
	kind: 'orderOnAccount',
	amountINR: 6_000,
	documentType: 'order',
	documentId: 'ord_1',
	documentNumber: 'ST-2612-482190',
	dueOn: '2027-01-17',
	note: null,
	reversalOf: null,
	agreement: null,
	at: '2026-12-18T05:00:00.000Z',
	by: 'adm_1',
	...over,
});

function harness(
	options: {
		order?: Order;
		payments?: OrderPayment[];
		vouchers?: Array<{ paymentId: string; amountINR: number; amount: number }> | null;
		invoices?: Array<{ status: 'issued' | 'cancelled'; id?: string; number?: string }> | null;
		ledger?: LedgerEntry[];
	} = {},
) {
	let stored: Order = options.order ?? baseOrder;
	const rows = [...(options.ledger ?? [])];
	const appended: Array<{ entry: LedgerEntry; context: unknown }> = [];
	const ledgers = {
		balance: async () => 0,
		append: vi.fn(async (next: LedgerEntry, context: unknown) => {
			appended.push({ entry: next, context });
			rows.push(next);
			return next;
		}),
		list: vi.fn(
			async (
				_businessId: string,
				_side: string,
				range: { from?: string; page: number; pageSize: number },
			): Promise<{ rows: LedgerEntry[]; total: number; openingINR: number }> => ({
				rows: rows.slice((range.page - 1) * range.pageSize, range.page * range.pageSize),
				total: rows.length,
				openingINR: 0,
			}),
		),
	};
	const update = vi.fn(async (next: Order) => {
		stored = { ...next, revision: next.revision + 1 };
		return stored;
	});
	const args: unknown[] = [
		{ findById: async () => stored, update },
		{ listByOrder: async () => options.payments ?? [] },
		{ listByOrder: async () => [] },
		{ listByOrder: async () => [], courierNames: async () => [] },
		{ get: async () => OrderSettings.parse({}) },
		{ findById: async () => null },
		ledgers,
		NOT_CONNECTED_EINVOICE,
		NOT_CONNECTED_EWAYBILL,
		{ childNumber: async () => 'x', issue: async () => 'y' },
		{ check: async (input: object) => input },
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({ tx: 1 }) },
		{ release: async () => undefined, sell: async () => new Map() },
		...Array<null>(10).fill(null),
		options.invoices === null ? null : { listForOrder: async () => options.invoices ?? [] },
		...Array<null>(6).fill(null),
		options.vouchers === null ? null : { listForOrder: async () => options.vouchers ?? [] },
	];
	const service = new (AdminOrdersService as unknown as new (...parts: unknown[]) => AdminOrdersService)(...args);
	return { service, update, ledgers, appended, stored: () => stored };
}

const actor = { id: 'adm_1', name: 'Staff' };
const cancel = {
	to: 'cancelled',
	comment: null,
	shipped: null,
	delivered: null,
	cancel: { reason: 'customerAsked', note: 'Changed her mind' },
	lineIds: [],
	revision: 0,
} as never;
const refusal = (code: string) => ({ response: { message: code, issues: [expect.objectContaining({ code })] } });

describe('the status menu never cancels an order whose money or invoice still stands (copy check 5)', () => {
	it('points an order with a received payment to Cancel and refund, and changes nothing', async () => {
		const h = harness({ payments: [received()] });
		const refused = h.service.changeStatusFromMenu('ord_1', cancel, actor, NOW);
		await expect(refused).rejects.toBeInstanceOf(ConflictException);
		await expect(refused).rejects.toMatchObject(refusal('refund_cancel_needs_cancel_and_refund'));
		expect(h.update).not.toHaveBeenCalled();
		expect(h.stored().status).toBe('placed');
	});

	it('points an order with an issued tax invoice to a credit note, before its money', async () => {
		const h = harness({ payments: [received()], invoices: [{ status: 'cancelled' }, { status: 'issued' }] });
		await expect(h.service.changeStatusFromMenu('ord_1', cancel, actor, NOW)).rejects.toMatchObject(
			refusal('refund_cancel_needs_credit_note'),
		);
		expect(h.update).not.toHaveBeenCalled();
	});

	it('cancels an order whose invoices were all cancelled and whose money all went back already', async () => {
		const h = harness({
			payments: [received(), received({ id: 'pay_cash', method: 'cash', receiptNumber: null })],
			vouchers: [{ paymentId: 'pay_1', amountINR: 6_000, amount: 6_000 }],
			invoices: [{ status: 'cancelled' }],
		});
		const detail = await h.service.changeStatusFromMenu('ord_1', cancel, actor, NOW);
		expect(detail.order.status).toBe('cancelled');
	});

	it('reads every received payment as money to give back when no refund voucher can be read', async () => {
		const h = harness({ payments: [received()], vouchers: null, invoices: null });
		await expect(h.service.changeStatusFromMenu('ord_1', cancel, actor, NOW)).rejects.toMatchObject(
			refusal('refund_cancel_needs_cancel_and_refund'),
		);
	});

	it('moves any other step as before, money or not', async () => {
		const h = harness({ payments: [received()], invoices: [{ status: 'issued' }] });
		const detail = await h.service.changeStatusFromMenu(
			'ord_1',
			{ ...(cancel as object), to: 'processing' } as never,
			actor,
			NOW,
		);
		expect(detail.order.status).toBe('processing');
	});

	it('leaves Cancel and refund’s own cancel alone: it settles the money itself', async () => {
		const h = harness({ payments: [received()] });
		const detail = await h.service.changeStatus('ord_1', cancel, actor, NOW);
		expect(detail.order.status).toBe('cancelled');
	});

	it('is the step the status route takes', async () => {
		const changeStatusFromMenu = vi.fn(async () => ({}));
		const controller = Object.assign(Object.create(AdminOrdersController.prototype), {
			orders: { changeStatusFromMenu },
		}) as AdminOrdersController;
		await controller.changeStatus('ord_1', cancel, { userId: 'adm_1', displayName: 'Staff' } as never);
		expect(changeStatusFromMenu).toHaveBeenCalledWith('ord_1', cancel, expect.objectContaining({ id: 'adm_1' }));
	});
});

describe('a cancel releases the order’s on-account amount (copy check 5)', () => {
	it('reverses each on-account entry of the order in the cancel’s own transaction', async () => {
		const h = harness({
			order: onAccountOrder,
			ledger: [
				entry({ id: 'led_other', documentId: 'ord_2', documentNumber: 'ST-2612-000002' }),
				entry(),
				entry({ id: 'led_receipt', kind: 'receipt', amountINR: -500, documentType: 'receipt' }),
			],
		});
		const detail = await h.service.changeStatusFromMenu('ord_1', cancel, actor, NOW);
		expect(detail.order.status).toBe('cancelled');
		expect(h.appended).toEqual([
			{
				entry: {
					id: expect.stringMatching(/^led_/),
					businessId: 'biz_1',
					side: 'receivable',
					kind: 'reversal',
					amountINR: -6_000,
					documentType: 'order',
					documentId: 'ord_1',
					documentNumber: 'ST-2612-482190',
					dueOn: null,
					note: 'Order cancelled',
					reversalOf: 'led_order',
					agreement: null,
					at: NOW.toISOString(),
					by: 'adm_1',
				},
				context: { tx: 1 },
			},
		]);
		// Read from the order's own day, a page at a time.
		expect(h.ledgers.list).toHaveBeenCalledWith('biz_1', 'receivable', {
			from: '2026-12-18',
			page: 1,
			pageSize: 500,
		});
	});

	it('reads the account page by page and never reverses an entry twice', async () => {
		const filler = Array.from({ length: 500 }, (_, index) =>
			entry({ id: `led_f${index}`, documentId: `ord_f${index}`, documentNumber: null }),
		);
		const h = harness({
			order: onAccountOrder,
			ledger: [
				...filler,
				entry(),
				entry({ id: 'led_order_2', amountINR: 1_000 }),
				entry({ id: 'led_undo', kind: 'reversal', amountINR: -6_000, reversalOf: 'led_order' }),
			],
		});
		await h.service.changeStatus('ord_1', cancel, { id: null, name: null }, NOW);
		expect(h.ledgers.list).toHaveBeenCalledTimes(2);
		expect(h.appended.map(({ entry: row }) => [row.reversalOf, row.amountINR, row.by])).toEqual([
			['led_order_2', -1_000, 'unknown'],
		]);
	});

	it('looks through the whole account for an order without its own day', async () => {
		const { createdAt: _day, ...undated } = onAccountOrder;
		const h = harness({ order: undated as Order, ledger: [entry()] });
		await h.service.changeStatusFromMenu('ord_1', cancel, actor, NOW);
		expect(h.ledgers.list).toHaveBeenCalledWith('biz_1', 'receivable', { page: 1, pageSize: 500 });
		expect(h.appended.map(({ entry: row }) => row.reversalOf)).toEqual(['led_order']);
	});

	it('writes nothing for an order not on account, a person’s order, or another step', async () => {
		const notOnAccount = harness({ order: { ...onAccountOrder, placedWith: 'manual' }, ledger: [entry()] });
		await notOnAccount.service.changeStatusFromMenu('ord_1', cancel, actor, NOW);
		const person = harness({ order: { ...baseOrder, placedWith: 'onAccount' }, ledger: [entry()] });
		await person.service.changeStatusFromMenu('ord_1', cancel, actor, NOW);
		const step = harness({ order: onAccountOrder, ledger: [entry()] });
		await step.service.changeStatusFromMenu(
			'ord_1',
			{ ...(cancel as object), to: 'processing' } as never,
			actor,
			NOW,
		);
		for (const h of [notOnAccount, person, step]) {
			expect(h.ledgers.list).not.toHaveBeenCalled();
			expect(h.appended).toEqual([]);
		}
	});
});

describe('the invoice address stays as invoiced (copy check 10)', () => {
	const input = {
		address: {
			fullName: 'Ananya Das',
			line1: '14 Lake Road',
			city: 'Kolkata',
			subdivisionCode: 'WB',
			postalCode: '700029',
			countryCode: 'IN',
			mobile: { countryCallingCode: '91', number: '9830012345' },
		},
		confirmedHow: 'Called the customer',
		revision: 0,
	} as never;
	const needing = Order.parse({
		...baseOrder,
		addresses: { billing: address, delivery: address, invoice: { source: 'none', needed: true } },
	});

	it('refuses a new invoice address once a tax invoice is issued, and says how to correct it', async () => {
		const h = harness({ order: needing, invoices: [{ status: 'issued' }] });
		const refused = h.service.setInvoiceAddress('ord_1', input, actor, NOW);
		await expect(refused).rejects.toBeInstanceOf(ConflictException);
		await expect(refused).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ code: 'invoice_address_after_invoice', path: 'address' })] },
		});
		expect(h.update).not.toHaveBeenCalled();
	});

	it('tells the order page which invoice stands, so the Buyer card locks the address with it; nothing before', async () => {
		const invoices = [
			{ status: 'cancelled' as const, id: 'ti_0', number: 'TI/26-27/000230' },
			{ status: 'issued' as const, id: 'ti_1', number: 'TI/26-27/000231' },
			{ status: 'issued' as const, id: 'ti_2', number: 'TI/26-27/000240' },
		];
		expect((await harness({ invoices }).service.detail('ord_1', NOW)).invoiceIssued).toEqual({
			id: 'ti_1',
			number: 'TI/26-27/000231',
		});
		expect(await harness({ invoices: [{ status: 'cancelled' }] }).service.detail('ord_1', NOW)).not.toHaveProperty(
			'invoiceIssued',
		);
	});

	it('takes it while no invoice stands: none yet, every one cancelled, or none can be read', async () => {
		for (const invoices of [[], [{ status: 'cancelled' as const }], null]) {
			const h = harness({ order: needing, invoices });
			await h.service.setInvoiceAddress('ord_1', input, actor, NOW);
			expect(h.stored().addresses?.invoice).toMatchObject({ source: 'staff', needed: false });
		}
	});
});
