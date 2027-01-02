import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { Order, OrderSettings, type Shipment } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrdersModule } from '../src/admin-orders/admin-orders.module';
import { PersistenceModule } from '../src/infra/persistence.module';
import { TAX_INVOICE_REPOSITORY } from '../src/infra/tokens';
import { BooksDocumentsService } from '../src/invoicing/books-documents.service';
import { InvoicingModule } from '../src/invoicing/invoicing.module';
import {
	AdminOrdersService,
	listParcels,
	machineOrder,
	parcelProgressOf,
} from '../src/admin-orders/admin-orders.service';
import { parcelVariables } from '../src/admin-orders/order-notices.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/** Split shipments (owner OD11, 27 Nov): one parcel by default; staff may split, each parcel with its own status. */

const NOW = new Date('2026-11-28T06:00:00.000Z');
const refusal = (code: string) => ({ response: { issues: [expect.objectContaining({ code })] } });
const STAFF = { id: 'adm_1', name: 'Staff' };
const address = {
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700029',
	country: 'IN',
};
const piece = (lineId: string, quantity: number) => ({
	lineId,
	productId: `p_${lineId}`,
	title: { en: `Saree ${lineId}` },
	sku: `SAR-${lineId}`,
	quantity,
	unitPriceINR: 1_000,
	unitPricePaid: 1_000,
	lineTotalINR: 1_000 * quantity,
	lineTotalPaid: 1_000 * quantity,
	held: true,
});
const order = (status = 'packed') =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2611-482190',
		currency: 'INR',
		lines: [piece('a', 2), piece('b', 1), piece('c', 2)],
		subtotalINR: 5_000,
		subtotalPaid: 5_000,
		totalINR: 5_000,
		totalPaid: 5_000,
		status,
		paymentStatus: 'paid',
		channel: 'admin',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das' },
		addresses: { billing: address, delivery: address },
		balance: {
			goodsINR: 5_000,
			couponINR: 0,
			shippingINR: 0,
			totalINR: 5_000,
			paidINR: 5_000,
			dueINR: 0,
			paidAheadINR: 0,
		},
		createdAt: '2026-11-20T05:00:00.000Z',
	});

/** A line of the invoice, with no GST on it. */
const untaxed = (lineId: string) => ({ lineId, cgstINR: 0, sgstINR: 0, igstINR: 0 });

function build(
	options: {
		status?: string;
		settings?: object;
		noBalance?: boolean;
		noNotices?: boolean;
		withSet?: boolean;
		/** A free item under the Georgette, and a line saved before lines had ids. */
		withLinked?: boolean;
		/** Line c carries a ₹400 coupon share (₹200 a piece), the order ₹400 off and ₹4,600 paid. */
		withCoupon?: boolean;
		/** Q1: the invoice the dispatch step answers with (left out: no invoice service). */
		invoice?: { id: string; number?: string; extraDeliveryINR: number };
		/** Q1 case B: the order's tax invoices, and a debit note service. */
		heldInvoices?: {
			id: string;
			number?: string;
			status: string;
			lines: { lineId: string; ratePercent: number }[];
		}[];
		/** Order to Invoice brief, picture 17: the parcel challans service. */
		challans?: { issue: (...args: unknown[]) => Promise<unknown[]> };
		/** Picture 9: the company's locations, the order's main place, and a line's own place by its id. */
		places?: { all: { id: string; name: string }[]; main: string | null; lines: Record<string, string> };
		/** What the debit note service answers with (its id, and number). */
		debitNote?: { id: string; number?: string };
	} = {},
) {
	const dispatched: { extraDeliveryINR?: number; paid?: () => Promise<unknown> }[] = [];
	const debitNotes: unknown[][] = [];
	let stored = order(options.status);
	if (options.withCoupon)
		stored = {
			...stored,
			lines: stored.lines.map((line) => (line.lineId === 'c' ? { ...line, couponINR: 400 } : line)),
			balance: { ...stored.balance!, couponINR: 400, totalINR: 4_600, paidINR: 4_600 },
		};
	if (options.withLinked) {
		const [first] = stored.lines;
		const { lineId: _lineId, ...loose } = first!;
		stored = {
			...stored,
			lines: [
				...stored.lines,
				{ ...first!, lineId: 'free', role: 'free', parentLineId: 'b', lineTotalINR: 0, lineTotalPaid: 0 },
				{ ...loose, sku: 'OLD-1', lineTotalINR: 0, lineTotalPaid: 0 },
			],
		};
	}
	// A set's own line: no parcel counts it, and it leaves with the last of the order's pieces.
	if (options.withSet)
		stored = { ...stored, lines: [...stored.lines, { ...stored.lines[0]!, lineId: 'set', role: 'bundle' }] };
	if (options.noBalance) stored = { ...stored, balance: undefined };
	const { places } = options;
	if (places)
		stored = {
			...stored,
			shipsFromLocationId: places.main,
			lines: stored.lines.map((line) => ({ ...line, fromLocationId: places.lines[line.lineId ?? ''] ?? null })),
		};
	const shipments: Shipment[] = [];
	const sold: string[][] = [];
	/** Audit V-11: the day each sale's stock move is dated by. */
	const soldOn: Array<string | undefined> = [];
	const notices = {
		plan: vi.fn(() => []),
		withOutcomes: vi.fn(async ({ history }: Order) => history),
		wait: vi.fn(async () => undefined),
		send: vi.fn(async () => undefined),
	};
	const service = new AdminOrdersService(
		{
			findById: async () => stored,
			update: async (next: Order) => (stored = { ...next, revision: next.revision + 1 }),
		} as never,
		{
			listByOrder: async () => [{ amountINR: 5_000, state: 'received', method: 'upi', recordedBy: null }],
		} as never,
		{ listByOrder: async () => [] } as never,
		{
			listByOrder: async () => [...shipments],
			courierNames: async () => [],
			save: async (row: Shipment) => {
				const i = shipments.findIndex((s) => s.id === row.id);
				if (i >= 0) shipments[i] = row;
				else shipments.push(row);
				return row;
			},
		} as never,
		{ get: async () => OrderSettings.parse(options.settings ?? {}) } as never,
		{ findById: async () => null } as never,
		{ balance: async () => 0, append: async () => undefined } as never,
		NOT_CONNECTED_EINVOICE,
		NOT_CONNECTED_EWAYBILL,
		{ childNumber: async (_kind: string, number: string, n: number) => `${number}/P${n}` } as never,
		{ check: async (input: object) => input } as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({ tx: 1 }) } as never,
		{
			release: async () => undefined,
			sell: async (_order: Order, lines: Order['lines'], ...rest: unknown[]) => (
				sold.push(lines.map((line) => line.lineId ?? '')),
				soldOn.push(rest[3] as string | undefined),
				new Map([['a', 700]])
			),
		} as never,
		null,
		(options.noNotices ? null : notices) as never,
		null,
		(options.invoice
			? {
					enabled: async () => true,
					// The invoice of the parcel's own lines, dated the day it is made.
					issueAtDispatch: async (input: {
						extraDeliveryINR?: number;
						lineIds: string[];
						paid?: () => Promise<unknown>;
					}) => (
						dispatched.push(input),
						{ date: '2026-11-28', lines: input.lineIds.map(untaxed), ...options.invoice }
					),
				}
			: null) as never,
		null,
		null,
		null,
		null,
		null,
		(options.heldInvoices
			? {
					extraChargeDebitNote: async (...args: unknown[]) => (
						debitNotes.push(args),
						options.debitNote ?? { id: 'dn_1' }
					),
				}
			: null) as never,
		(options.heldInvoices ? { listForOrder: async () => options.heldInvoices } : null) as never,
		null,
		null,
		null,
		null,
		null,
		(places ? { list: async () => places.all } : null) as never,
		null,
		null,
		(options.challans ?? null) as never,
	);
	return { service, shipments, sold, soldOn, notices, dispatched, debitNotes, stored: () => stored };
}

const shipped = (extra: object = {}) => ({
	mode: 'manual' as const,
	courierName: 'DTDC',
	trackingNumber: 'D1',
	trackingUrl: null,
	shippedOn: '2026-11-28',
	extraDeliveryINR: 0,
	...extra,
});
const toShipped = (service: AdminOrdersService, extra: object = {}) =>
	service.changeStatus(
		'ord_1',
		{
			to: 'shipped',
			comment: null,
			shipped: shipped(extra),
			delivered: null,
			cancel: null,
			lineIds: [],
			revision: 0,
		},
		STAFF,
		NOW,
	);
const move = (
	service: AdminOrdersService,
	shipmentId: string,
	to: 'out_for_delivery' | 'delivered',
	revision: number,
) =>
	service.moveParcel(
		'ord_1',
		shipmentId,
		{
			to,
			courier: null,
			deliveredOn: to === 'delivered' ? '2026-11-30' : null,
			receivedBy: 'Ananya',
			podReference: null,
			comment: null,
			revision,
		},
		STAFF,
		NOW,
	);

describe('the first parcel', () => {
	it('takes the pieces out of stock today, as the parcel’s invoice is dated, whenever it left (V-11, OS-16)', async () => {
		const late = build();
		await toShipped(late.service, { shippedOn: '2026-11-26' });
		const today = build();
		await toShipped(today.service);
		expect([late.soldOn, today.soldOn]).toEqual([['2026-11-28'], ['2026-11-28']]);
	});

	it('takes every piece when none are picked, as one parcel always did', async () => {
		const made = build();
		const detail = await toShipped(made.service);
		expect(made.sold).toEqual([['a', 'b', 'c']]);
		expect(made.shipments[0]).toMatchObject({
			number: 'ST-2611-482190/P1',
			lineIds: ['a', 'b', 'c'],
			status: 'shipped',
			extraDeliveryINR: 0,
		});
		expect(detail.parcels).toMatchObject({ orderItems: 5, shippedItems: 5, canAddParcel: false });
		expect(made.stored().lines.every((line) => line.held === false)).toBe(true);
		expect(made.notices.send).toHaveBeenCalledWith(
			expect.anything(),
			['order_shipped'],
			expect.objectContaining({ parcel: expect.objectContaining({ items: 5, orderItems: 5 }) }),
		);
	});

	it('sells only the pieces picked, and adds the split’s extra delivery charge to the balance', async () => {
		const made = build();
		const detail = await toShipped(made.service, { lineIds: ['a'], extraDeliveryINR: 150 });
		expect(made.sold).toEqual([['a']]);
		const lines = made.stored().lines;
		expect(lines.find((line) => line.lineId === 'a')).toMatchObject({ held: false, unitCostINR: 700 });
		expect(lines.find((line) => line.lineId === 'b')).toMatchObject({ held: true });
		expect(made.stored().balance).toMatchObject({ shippingINR: 150, totalINR: 5_150, dueINR: 150 });
		// OD11 version 5: the list's Part shipped reads this.
		expect(made.stored().parcelState).toEqual({ waiting: 3, delivered: 0 });
		expect(made.stored().history.at(-1)).toMatchObject({
			kind: 'shipment',
			detail: { parcel: 'ST-2611-482190/P1', extraDeliveryINR: 150 },
		});
		expect(detail.parcels).toMatchObject({
			orderItems: 5,
			shippedItems: 2,
			unshippedLineIds: ['b', 'c'],
			canAddParcel: true,
		});
	});

	it('bills the split’s extra charge on the invoice of the parcel sent separately, once (Q1, 30 Nov)', async () => {
		const made = build({ invoice: { id: 'ti_9', extraDeliveryINR: 150 } });
		await toShipped(made.service, { lineIds: ['a'], extraDeliveryINR: 150 });
		expect(made.dispatched[0]).toMatchObject({ extraDeliveryINR: 0 });
		expect(made.shipments[0]).toMatchObject({ extraDeliveryINR: 150, extraBilledBy: null });
		await made.service.addParcel(
			'ord_1',
			{ shipped: { ...shipped(), lineIds: ['b', 'c'] }, comment: null, revision: made.stored().revision },
			STAFF,
			NOW,
		);
		expect(made.dispatched[1]).toMatchObject({ extraDeliveryINR: 150 });
		expect(made.shipments[0]).toMatchObject({ extraBilledBy: { kind: 'taxInvoice', id: 'ti_9' } });
		// An invoice that didn't carry it (the parcel's pieces were invoiced before) leaves it unbilled.
		const earlier = build({ invoice: { id: 'ti_8', extraDeliveryINR: 0 } });
		await toShipped(earlier.service, { lineIds: ['a'], extraDeliveryINR: 150 });
		await earlier.service.addParcel(
			'ord_1',
			{ shipped: { ...shipped(), lineIds: ['b', 'c'] }, comment: null, revision: earlier.stored().revision },
			STAFF,
			NOW,
		);
		expect(earlier.shipments[0]).toMatchObject({ extraBilledBy: null });
	});

	it('puts the extra charge on a debit note when the parcel’s pieces were invoiced before (Q1 case B)', async () => {
		const made = build({
			invoice: { id: 'ti_8', extraDeliveryINR: 0 },
			heldInvoices: [
				{ id: 'ti_0', status: 'cancelled', lines: [{ lineId: 'b', ratePercent: 18 }] },
				{
					id: 'ti_1',
					status: 'issued',
					lines: [
						{ lineId: 'a', ratePercent: 18 },
						{ lineId: 'b', ratePercent: 5 },
						{ lineId: 'c', ratePercent: 12 },
					],
				},
			],
		});
		await toShipped(made.service, { lineIds: ['a'], extraDeliveryINR: 150 });
		await made.service.addParcel(
			'ord_1',
			{ shipped: { ...shipped(), lineIds: ['b', 'c'] }, comment: null, revision: made.stored().revision },
			STAFF,
			NOW,
		);
		expect(made.debitNotes).toEqual([
			[
				expect.objectContaining({ invoiceId: 'ti_1', amountINR: 150, ratePercent: 12, orderId: 'ord_1' }),
				'adm_1',
				expect.anything(),
				expect.any(Date),
				expect.any(Function),
			],
		]);
		expect(made.shipments[0]).toMatchObject({ extraBilledBy: { kind: 'debitNote', id: 'dn_1' } });
		// The parcel's invoice and the note are each told how the order has been paid, read when they ask: the charge set
		// on the first parcel is owed by the time the second one bills it.
		const told = [made.dispatched[0]?.paid, made.debitNotes[0]?.at(-1)] as (() => Promise<unknown>)[];
		const payments = [{ method: 'upi', amountINR: 5_000 }];
		expect(await told[0]?.()).toMatchObject({ payments, dueINR: 0 });
		expect(await told[1]?.()).toMatchObject({ payments, dueINR: 150 });
		// No issued invoice holds the parcel's pieces: nothing to note against, so it stays unbilled.
		const none = build({ invoice: { id: 'ti_8', extraDeliveryINR: 0 }, heldInvoices: [] });
		await toShipped(none.service, { lineIds: ['a'], extraDeliveryINR: 150 });
		await none.service.addParcel(
			'ord_1',
			{ shipped: { ...shipped(), lineIds: ['b', 'c'] }, comment: null, revision: none.stored().revision },
			STAFF,
			NOW,
		);
		expect(none.debitNotes).toEqual([]);
		expect(none.shipments[0]).toMatchObject({ extraBilledBy: null });
	});

	it('gets the debit note service and the invoices store from modules that provide them (Nest wiring)', () => {
		const self = Reflect.getMetadata('self:paramtypes', AdminOrdersService) as { index: number; param: unknown }[];
		expect(self.map((p) => p.param)).toEqual(
			expect.arrayContaining([BooksDocumentsService, TAX_INVOICE_REPOSITORY]),
		);
		expect(Reflect.getMetadata('imports', AdminOrdersModule)).toContain(InvoicingModule);
		expect(Reflect.getMetadata('exports', InvoicingModule)).toContain(BooksDocumentsService);
		expect(Reflect.getMetadata('exports', PersistenceModule)).toContain(TAX_INVOICE_REPOSITORY);
	});

	it('starts a balance for an older order that had none', async () => {
		const made = build({ noBalance: true });
		await toShipped(made.service, { lineIds: ['a'], extraDeliveryINR: 90 });
		expect(made.stored().balance?.shippingINR).toBe(90);
	});

	it('drops pieces the order no longer has, and refuses a parcel left with none', async () => {
		await expect(toShipped(build().service, { lineIds: ['zz'] })).rejects.toMatchObject(refusal('parcel_noLines'));
	});
});

describe('more parcels and each parcel’s status', () => {
	it('splits by quantity: 1 of the 2 sarees now, the other later, each sold and costed as it leaves', async () => {
		const made = build();
		const counts: number[][] = [];
		const costs = [
			new Map([['a', 700]]),
			new Map([
				['a', 900],
				['c', 400],
			]),
			new Map(),
		];
		Object.assign(made.service, {
			stock: {
				release: async () => undefined,
				sell: async (_order: Order, lines: Order['lines']) => (
					counts.push(lines.map((line) => line.quantity)),
					costs.shift()
				),
			},
		});
		await toShipped(made.service, {
			pieces: [
				{ lineId: 'a', quantity: 1 },
				{ lineId: 'b', quantity: 1 },
			],
		});
		expect(counts.at(-1)).toEqual([1, 1]);
		expect(made.shipments[0]?.pieces).toEqual([
			{ lineId: 'a', quantity: 1 },
			{ lineId: 'b', quantity: 1 },
		]);
		const afterFirst = made.stored().lines;
		// The Banarasi line keeps one piece held; the Georgette has all gone.
		expect(afterFirst.map((line) => [line.lineId, line.held, line.unitCostINR])).toEqual([
			['a', true, 700],
			['b', false, null],
			['c', true, undefined],
		]);
		const detail = await made.service.detail('ord_1', NOW);
		expect(detail.parcels).toMatchObject({
			shippedItems: 2,
			leftByLine: { a: 1, b: 0, c: 2 },
			piecesByShipment: {
				[made.shipments[0]?.id as string]: [
					{ lineId: 'a', quantity: 1 },
					{ lineId: 'b', quantity: 1 },
				],
			},
		});
		// More than is left is refused; the rest goes as the last parcel, which sells the remaining pieces.
		const write = (pieces: { lineId: string; quantity: number }[]) => ({
			shipped: { ...shipped(), pieces },
			comment: null,
			revision: made.stored().revision,
		});
		await expect(
			made.service.addParcel('ord_1', write([{ lineId: 'a', quantity: 2 }]), STAFF, NOW),
		).rejects.toMatchObject(refusal('parcel_lineAlreadyShipped'));
		await made.service.addParcel(
			'ord_1',
			write([
				{ lineId: 'a', quantity: 1 },
				{ lineId: 'c', quantity: 2 },
			]),
			STAFF,
			NOW,
		);
		expect(counts.at(-1)).toEqual([1, 2]);
		expect(made.stored().lines.map((line) => [line.lineId, line.held, line.unitCostINR])).toEqual([
			['a', false, 800],
			['b', false, null],
			['c', false, 400],
		]);
		expect(machineOrder(made.stored(), made.shipments).unshippedItems).toBe(0);
	});

	it('blends a split line’s cost to the paisa, half up (owner money rule, 19 Dec 2026)', async () => {
		const made = build();
		const costs = [
			new Map([['a', 10_000.05]]),
			new Map([
				['a', 9_999.96],
				['c', 400],
			]),
		];
		Object.assign(made.service, {
			stock: { release: async () => undefined, sell: async () => costs.shift() },
		});
		await toShipped(made.service, { pieces: [{ lineId: 'a', quantity: 1 }] });
		await made.service.addParcel(
			'ord_1',
			{
				shipped: {
					...shipped(),
					pieces: [
						{ lineId: 'a', quantity: 1 },
						{ lineId: 'b', quantity: 1 },
						{ lineId: 'c', quantity: 2 },
					],
				},
				comment: null,
				revision: made.stored().revision,
			},
			STAFF,
			NOW,
		);
		// One piece at ₹10,000.05 and one at ₹9,999.96 cost ₹10,000.005 each: ₹10,000.01 (the old rounding gave ₹10,000.00).
		expect(made.stored().lines.find((line) => line.lineId === 'a')?.unitCostINR).toBe(10_000.01);
	});

	it('keeps a line’s cost when a later parcel draws no costed layer, and costs an uncosted line from its next sale', async () => {
		const made = build();
		const costs = [new Map(), new Map([['a', 500]])];
		Object.assign(made.service, {
			stock: { release: async () => undefined, sell: async () => costs.shift() },
		});
		await toShipped(made.service, { pieces: [{ lineId: 'a', quantity: 1 }] });
		expect(made.stored().lines[0]?.unitCostINR).toBeNull();
		await made.service.addParcel(
			'ord_1',
			{
				shipped: { ...shipped(), pieces: [{ lineId: 'a', quantity: 1 }] },
				comment: null,
				revision: made.stored().revision,
			},
			STAFF,
			NOW,
		);
		expect(made.stored().lines[0]).toMatchObject({ held: false, unitCostINR: 500 });
	});

	it('sends a set’s own line with the last parcel, never with an earlier one', async () => {
		const made = build({ withSet: true });
		await toShipped(made.service, { pieces: [{ lineId: 'a', quantity: 1 }] });
		expect(made.sold.at(-1)).toEqual(['a']);
		await made.service.addParcel(
			'ord_1',
			{
				shipped: { ...shipped(), lineIds: ['a', 'b', 'c'] },
				comment: null,
				revision: made.stored().revision,
			},
			STAFF,
			NOW,
		);
		expect(made.sold.at(-1)).toEqual(['a', 'b', 'c', 'set']);
		expect(made.stored().lines.find((line) => line.lineId === 'set')?.held).toBe(false);
	});

	it('sends the rest in another parcel, only once the order has shipped', async () => {
		const made = build();
		const write = { shipped: { ...shipped(), lineIds: ['b'] }, comment: 'second box', revision: 0 };
		await expect(made.service.addParcel('ord_1', write, STAFF, NOW)).rejects.toMatchObject(
			refusal('parcel_not_now'),
		);
		await toShipped(made.service, { lineIds: ['a'] });
		await expect(
			made.service.addParcel('ord_1', { ...write, shipped: { ...write.shipped, lineIds: ['a'] } }, STAFF, NOW),
		).rejects.toMatchObject(refusal('parcel_lineAlreadyShipped'));
		await expect(
			made.service.addParcel('ord_1', { ...write, shipped: { ...write.shipped, lineIds: ['zz'] } }, STAFF, NOW),
		).rejects.toMatchObject(refusal('parcel_lineUnknown'));
		const revision = made.stored().revision;
		const detail = await made.service.addParcel('ord_1', { ...write, revision }, STAFF, NOW);
		expect(made.shipments.map((s) => s.number)).toEqual(['ST-2611-482190/P1', 'ST-2611-482190/P2']);
		expect(made.sold.at(-1)).toEqual(['b']);
		expect(made.shipments[1]?.pieces).toEqual([{ lineId: 'b', quantity: 1 }]);
		expect(made.stored().history.at(-1)).toMatchObject({
			kind: 'shipment',
			detail: { parcel: 'ST-2611-482190/P2', items: 1 },
		});
		expect(made.notices.send).toHaveBeenLastCalledWith(
			expect.anything(),
			['order_shipped'],
			expect.objectContaining({ parcel: expect.objectContaining({ items: 1, shippedItems: 3 }) }),
			'parcel:2',
		);
		expect(detail.parcels?.unshippedLineIds).toEqual(['c']);
		// An extra charge on a later parcel goes on the balance too.
		await made.service.addParcel(
			'ord_1',
			{
				shipped: { ...shipped({ extraDeliveryINR: 60 }), lineIds: ['c'] },
				comment: null,
				revision: made.stored().revision,
			},
			STAFF,
			NOW,
		);
		expect(made.stored().balance?.shippingINR).toBe(60);
	});

	it('keeps Delivered for the whole order off while pieces wait or several parcels are out', async () => {
		const made = build();
		await toShipped(made.service, { lineIds: ['a'] });
		const menu = (await made.service.detail('ord_1', NOW)).allowedNext.find((next) => next.to === 'delivered');
		expect(menu).toMatchObject({ allowed: false, reason: 'piecesNotShipped' });
		await made.service.addParcel(
			'ord_1',
			{ shipped: { ...shipped(), lineIds: ['b', 'c'] }, comment: null, revision: made.stored().revision },
			STAFF,
			NOW,
		);
		const later = (await made.service.detail('ord_1', NOW)).allowedNext.find((next) => next.to === 'delivered');
		expect(later).toMatchObject({ allowed: false, reason: 'parcelsNotDelivered' });
	});

	it('delivers parcel by parcel; the order is Delivered with the last one', async () => {
		const made = build();
		await toShipped(made.service, { lineIds: ['a'] });
		await made.service.addParcel(
			'ord_1',
			{ shipped: { ...shipped(), lineIds: ['b', 'c'] }, comment: null, revision: made.stored().revision },
			STAFF,
			NOW,
		);
		expect(made.stored().parcelState).toEqual({ waiting: 0, delivered: 0 });
		const [first, second] = made.shipments as [Shipment, Shipment];
		await move(made.service, first.id, 'delivered', made.stored().revision);
		expect(made.stored().status).toBe('shipped');
		// OD11 version 5: part delivered, nothing waiting.
		expect(made.stored().parcelState).toEqual({ waiting: 0, delivered: 2 });
		expect(made.shipments[0]).toMatchObject({
			status: 'delivered',
			deliveredOn: '2026-11-30',
			pod: { source: 'staff', receivedBy: 'Ananya' },
		});
		expect(made.notices.send).toHaveBeenLastCalledWith(
			expect.anything(),
			['order_delivered'],
			expect.objectContaining({ parcel: expect.objectContaining({ items: 2, deliveredItems: 2 }) }),
			`parcel:${first.id}:delivered`,
		);
		await expect(move(made.service, first.id, 'delivered', made.stored().revision)).rejects.toMatchObject(
			refusal('parcel_cannot_move'),
		);
		const done = await move(made.service, second.id, 'delivered', made.stored().revision);
		expect(done.order).toMatchObject({ status: 'delivered', closedAt: NOW.toISOString() });
		expect(made.stored().history.at(-1)).toMatchObject({ kind: 'status', from: 'shipped', to: 'delivered' });
		expect(made.stored().parcelState).toEqual({ waiting: 0, delivered: 5 });
	});

	it('delivers the parcel still out when the whole order is, keeping the ones delivered before (OD11 version 5)', async () => {
		const made = build();
		await toShipped(made.service, { lineIds: ['a'] });
		await made.service.addParcel(
			'ord_1',
			{ shipped: { ...shipped(), lineIds: ['b', 'c'] }, comment: null, revision: made.stored().revision },
			STAFF,
			NOW,
		);
		const [first] = made.shipments as [Shipment, Shipment];
		await move(made.service, first.id, 'delivered', made.stored().revision);
		await made.service.changeStatus(
			'ord_1',
			{
				to: 'delivered',
				comment: null,
				shipped: null,
				delivered: { deliveredOn: '2026-11-30', receivedBy: null, podReference: 'POD-10' },
				cancel: null,
				lineIds: [],
				revision: made.stored().revision,
			},
			STAFF,
			NOW,
		);
		expect(made.stored()).toMatchObject({ status: 'delivered', parcelState: { waiting: 0, delivered: 5 } });
	});

	it('marks the last parcel delivered when the whole order is', async () => {
		const made = build();
		await toShipped(made.service);
		const detail = await made.service.changeStatus(
			'ord_1',
			{
				to: 'delivered',
				comment: null,
				shipped: null,
				delivered: { deliveredOn: '2026-11-30', receivedBy: null, podReference: 'POD-9' },
				cancel: null,
				lineIds: [],
				revision: made.stored().revision,
			},
			STAFF,
			NOW,
		);
		expect(detail.order.status).toBe('delivered');
		expect(made.shipments[0]).toMatchObject({ status: 'delivered', pod: { reference: 'POD-9' } });
	});

	it('takes Out for delivery from the courier, never from staff while only the courier may say it', async () => {
		const made = build();
		await toShipped(made.service);
		const id = (made.shipments[0] as Shipment).id;
		await expect(move(made.service, id, 'out_for_delivery', made.stored().revision)).rejects.toMatchObject(
			refusal('status_blocked'),
		);
		await made.service.courierParcelEvent(
			'ord_1',
			id,
			{ to: 'out_for_delivery', deliveredOn: null, reference: null },
			NOW,
		);
		expect(made.shipments[0]).toMatchObject({ status: 'out_for_delivery' });
		expect(made.stored().history.at(-1)).toMatchObject({ detail: { source: 'courier', to: 'out_for_delivery' } });
		await made.service.courierParcelEvent(
			'ord_1',
			id,
			{ to: 'delivered', deliveredOn: '2026-11-30', reference: 'AWB-POD' },
			NOW,
		);
		expect(made.shipments[0]).toMatchObject({
			status: 'delivered',
			pod: { source: 'courier', reference: 'AWB-POD' },
		});
		expect(made.stored().status).toBe('delivered');
	});

	it('lets staff mark Out for delivery when the setting allows it', async () => {
		const made = build({ settings: { outForDeliveryOnlyFromCourier: false } });
		await toShipped(made.service);
		await move(made.service, (made.shipments[0] as Shipment).id, 'out_for_delivery', made.stored().revision);
		expect(made.shipments[0]?.status).toBe('out_for_delivery');
		expect(made.notices.send).toHaveBeenCalledTimes(1);
	});

	it('refuses an unknown parcel and a delivery with no day', async () => {
		const made = build();
		await toShipped(made.service);
		await expect(move(made.service, 'shp_none', 'delivered', 0)).rejects.toMatchObject(refusal('parcel_missing'));
		await expect(
			made.service.moveParcel(
				'ord_1',
				(made.shipments[0] as Shipment).id,
				{
					to: 'delivered',
					courier: null,
					deliveredOn: null,
					receivedBy: null,
					podReference: null,
					comment: null,
					revision: 0,
				},
				STAFF,
				NOW,
			),
		).rejects.toMatchObject(refusal('delivered_on_needed'));
	});
});

describe('where each parcel left from (Order to Invoice brief, picture 9)', () => {
	const all = [
		{ id: 'loc_bar', name: 'Barasat warehouse' },
		{ id: 'loc_mad', name: 'Madhyamgram shop' },
	];
	const parcel = (id: string, ...lineIds: string[]) =>
		({ id, lineIds, status: 'shipped', deliveredOn: null, extraDeliveryINR: 0 }) as unknown as Shipment;
	const from = async (
		places: { main: string | null; lines: Record<string, string> } | null,
		parcels: Shipment[],
		names = all,
	) => {
		const made = build({ status: 'shipped', ...(places ? { places: { ...places, all: names } } : {}) });
		made.shipments.push(...parcels);
		return (await made.service.detail('ord_1', NOW)).parcels?.fromByShipment;
	};

	it('says nothing while every parcel left from one place, or none is known', async () => {
		expect(await from({ main: 'loc_bar', lines: {} }, [parcel('p1', 'a'), parcel('p2', 'b', 'c')])).toBeUndefined();
		expect(
			await from({ main: null, lines: { b: 'loc_mad' } }, [parcel('p1', 'a'), parcel('p2', 'b')]),
		).toBeUndefined();
		// The order goes from two places, and only one of them has sent its parcel.
		expect(await from({ main: 'loc_bar', lines: { b: 'loc_mad' } }, [parcel('p1', 'a')])).toBeUndefined();
	});

	it('names the place of each parcel once they left from two, today’s name of it', async () => {
		const two = { main: 'loc_bar', lines: { b: 'loc_mad' } };
		const sent = [parcel('p1', 'a'), parcel('p2', 'b')];
		expect(await from(two, sent)).toEqual({ p1: ['Barasat warehouse'], p2: ['Madhyamgram shop'] });
		const renamed = [all[0]!, { id: 'loc_mad', name: 'Madhyamgram store' }];
		expect(await from(two, sent, renamed)).toMatchObject({ p2: ['Madhyamgram store'] });
		// One parcel with a piece of each place names both.
		expect(await from(two, [parcel('p1', 'a', 'b')])).toEqual({ p1: ['Barasat warehouse', 'Madhyamgram shop'] });
	});

	it('leaves out a parcel whose place isn’t known', async () => {
		const two = { main: null, lines: { b: 'loc_mad', c: 'loc_bar' } };
		const sent = [parcel('old', 'a'), parcel('p1', 'c'), parcel('p2', 'b')];
		expect(await from(two, sent)).toEqual({ p1: ['Barasat warehouse'], p2: ['Madhyamgram shop'] });
		const made = build({ status: 'shipped', places: { ...two, all: [all[0]!] } });
		made.shipments.push(...sent);
		expect((await made.service.detail('ord_1', NOW)).parcels?.fromByShipment).toEqual({
			p1: ['Barasat warehouse'],
		});
	});
});

describe('parcel facts for the status machine and the messages', () => {
	it('counts an order with no parcels yet', () => {
		// An order shipped before parcels were recorded is never held back.
		expect(machineOrder(order())).toMatchObject({ unshippedItems: 0, undeliveredParcels: 0 });
		const one = { lineIds: ['a'], status: null, deliveredOn: null } as unknown as Shipment;
		expect(machineOrder(order(), [one])).toMatchObject({ unshippedItems: 3, undeliveredParcels: 1 });
		expect(parcelProgressOf(order('shipped'), [])).toMatchObject({ canAddParcel: true, itemsByShipment: {} });
	});

	it('says "2 of 5 items" only for a split, and nothing without a parcel', () => {
		const parcel = { number: 'P1', items: 2, orderItems: 5, shippedItems: 2, deliveredItems: 0 };
		expect(parcelVariables(parcel, 'shipped')).toEqual({
			parcel_number: 'P1',
			parcel_items: '2',
			order_items: '5',
			done_items: '2',
			is_split: true,
			all_done: false,
		});
		expect(parcelVariables({ ...parcel, items: 5 }, 'delivered')).toMatchObject({
			done_items: '0',
			is_split: false,
			all_done: false,
		});
		expect(parcelVariables({ ...parcel, deliveredItems: 5 }, 'delivered')).toMatchObject({ all_done: true });
		expect(parcelVariables(undefined, 'shipped')).toMatchObject({
			is_split: false,
			parcel_items: '',
			all_done: true,
		});
	});

	it('corrects a parcel’s courier, number and link until it is delivered, telling no one', async () => {
		const made = build();
		await toShipped(made.service, { lineIds: ['a'] });
		const first = made.shipments[0] as Shipment;
		const courier = { courierName: 'Delhivery', trackingNumber: 'DL9', trackingUrl: 'https://track.example/DL9' };
		const fix = (to: 'delivered' | null, details = courier) =>
			made.service.moveParcel(
				'ord_1',
				first.id,
				{
					to,
					courier: details,
					deliveredOn: to ? '2026-11-30' : null,
					receivedBy: null,
					podReference: null,
					comment: null,
					revision: made.stored().revision,
				},
				STAFF,
				NOW,
			);
		const sent = made.notices.send.mock.calls.length;
		await fix(null);
		expect(made.shipments[0]).toMatchObject({ ...courier, status: 'shipped' });
		expect(made.notices.send.mock.calls.length).toBe(sent);
		expect(made.stored().history.at(-1)).toMatchObject({
			kind: 'shipment',
			detail: { parcel: first.number, to: null, corrected: true, courier: 'Delhivery', tracking: 'DL9' },
		});
		// Corrected and delivered in one go; after that the details stay as they are.
		await fix('delivered');
		expect(made.shipments[0]).toMatchObject({ courierName: 'Delhivery', status: 'delivered' });
		// Delivered was not logged as a correction: the popup sent the same details again (review A10).
		expect(made.stored().history.at(-1)?.detail).not.toHaveProperty('corrected');
		await expect(fix(null, { ...courier, trackingNumber: 'DL10' })).rejects.toMatchObject(
			refusal('parcel_delivered'),
		);
	});

	it('works the same with messages switched off', async () => {
		const made = build({ noNotices: true });
		await toShipped(made.service, { lineIds: ['a'] });
		await made.service.addParcel(
			'ord_1',
			{ shipped: { ...shipped(), lineIds: ['b', 'c'] }, comment: null, revision: made.stored().revision },
			STAFF,
			NOW,
		);
		for (const parcel of [...made.shipments])
			await move(made.service, parcel.id, 'delivered', made.stored().revision);
		expect(made.stored().status).toBe('delivered');
		expect(made.notices.send).not.toHaveBeenCalled();
	});
});

describe('cancelling pieces still waiting once a parcel has left (OD11 Q2)', () => {
	const cancelWrite = (pieces: { lineId: string; quantity: number }[], revision: number) => ({
		pieces,
		cancel: { reason: 'customerAsked', note: 'Customer changed her mind' },
		comment: null,
		revision,
	});

	it('puts them back on sale, shrinks or drops their lines, and shows the money as paid ahead', async () => {
		const made = build({ withLinked: true });
		const released: number[][] = [];
		Object.assign(made.service, {
			stock: {
				sell: async () => new Map(),
				release: async (_order: Order, lines: Order['lines']) =>
					void released.push(lines.map((l) => l.quantity)),
			},
		});
		await expect(
			made.service.cancelWaiting('ord_1', cancelWrite([{ lineId: 'c', quantity: 1 }], 0), STAFF, NOW),
		).rejects.toMatchObject(refusal('parcel_cancel_not_now'));
		await toShipped(made.service, { pieces: [{ lineId: 'a', quantity: 1 }] });
		await expect(
			made.service.cancelWaiting(
				'ord_1',
				cancelWrite([{ lineId: 'a', quantity: 2 }], made.stored().revision),
				STAFF,
				NOW,
			),
		).rejects.toMatchObject(refusal('parcel_lineAlreadyShipped'));
		for (const lineId of ['b', 'free']) {
			await expect(
				made.service.cancelWaiting(
					'ord_1',
					cancelWrite([{ lineId, quantity: 1 }], made.stored().revision),
					STAFF,
					NOW,
				),
			).rejects.toMatchObject(refusal('parcel_cancel_linked'));
		}
		const saved = await made.service.cancelWaiting(
			'ord_1',
			cancelWrite(
				[
					{ lineId: 'a', quantity: 1 },
					{ lineId: 'c', quantity: 2 },
				],
				made.stored().revision,
			),
			STAFF,
			NOW,
		);
		expect(released).toEqual([[1, 2]]);
		expect(saved.lines.map((line) => [line.lineId, line.quantity, line.lineTotalINR])).toEqual([
			['a', 1, 1_000],
			['b', 1, 1_000],
			['free', 2, 0],
			[undefined, 2, 0],
		]);
		expect(saved.balance).toMatchObject({ goodsINR: 2_000, paidAheadINR: 3_000 });
		expect(saved.history.at(-1)).toMatchObject({
			kind: 'lineRemoved',
			comment: 'Customer changed her mind',
			detail: { waiting: true, sku: 'SAR-a,SAR-c', quantity: 3, amountINR: 3_000, reason: 'customerAsked' },
		});
	});

	it('brings the cancelled pieces back at what was paid for them, their coupon share leaving the order’s coupon', async () => {
		const made = build({ withCoupon: true });
		await toShipped(made.service, { pieces: [{ lineId: 'a', quantity: 1 }] });
		const saved = await made.service.cancelWaiting(
			'ord_1',
			cancelWrite([{ lineId: 'c', quantity: 1 }], made.stored().revision),
			STAFF,
			NOW,
		);
		// Before the fix the order kept its whole ₹400 coupon: total ₹3,600, so the piece came back at ₹1,000.
		expect(saved.balance).toMatchObject({ goodsINR: 4_000, couponINR: 200, totalINR: 3_800 });
		expect(saved.history.at(-1)).toMatchObject({ detail: { amountINR: 800 } });
	});

	it('delivers the order when the last waiting pieces go and every parcel is delivered (review A5)', async () => {
		const made = build();
		await toShipped(made.service, { pieces: [{ lineId: 'a', quantity: 2 }] });
		const parcel = made.shipments[0] as Shipment;
		await move(made.service, parcel.id, 'delivered', made.stored().revision);
		expect(made.stored().status).toBe('shipped');
		const saved = await made.service.cancelWaiting(
			'ord_1',
			cancelWrite(
				[
					{ lineId: 'b', quantity: 1 },
					{ lineId: 'c', quantity: 2 },
				],
				made.stored().revision,
			),
			STAFF,
			NOW,
		);
		expect(saved.status).toBe('delivered');
		expect(saved.history.at(-1)).toMatchObject({ kind: 'status', from: 'shipped', to: 'delivered' });
		expect(made.notices.send).toHaveBeenLastCalledWith(
			expect.objectContaining({ status: 'delivered' }),
			['order_delivered'],
			expect.anything(),
			'order:ord_1:delivered',
		);
	});

	it('tells nothing when the last waiting pieces go and every parcel came back', async () => {
		const made = build();
		await toShipped(made.service, { pieces: [{ lineId: 'a', quantity: 2 }] });
		(made.shipments[0] as Shipment).status = 'returned';
		vi.clearAllMocks();
		const saved = await made.service.cancelWaiting(
			'ord_1',
			cancelWrite(
				[
					{ lineId: 'b', quantity: 1 },
					{ lineId: 'c', quantity: 2 },
				],
				made.stored().revision,
			),
			STAFF,
			NOW,
		);
		expect(saved.status).toBe('not_delivered');
		expect(made.notices.wait).not.toHaveBeenCalled();
		expect(made.notices.send).not.toHaveBeenCalled();
	});

	it('drops a split’s unbilled extra charge when no piece is left to send, and keeps it while one is (SC6)', async () => {
		const made = build();
		await toShipped(made.service, { pieces: [{ lineId: 'a', quantity: 2 }], extraDeliveryINR: 150 });
		expect(made.stored().balance).toMatchObject({ shippingINR: 150 });
		// One waiting piece still to go: the charge stays.
		const some = await made.service.cancelWaiting(
			'ord_1',
			cancelWrite([{ lineId: 'b', quantity: 1 }], made.stored().revision),
			STAFF,
			NOW,
		);
		expect(some.balance).toMatchObject({ shippingINR: 150 });
		expect(made.shipments[0]).toMatchObject({ extraDeliveryINR: 150 });
		expect(some.history.at(-1)?.detail).not.toHaveProperty('extraDroppedINR');
		// The last waiting pieces gone: parcel 2 never leaves, so its charge goes.
		const all = await made.service.cancelWaiting(
			'ord_1',
			cancelWrite([{ lineId: 'c', quantity: 2 }], made.stored().revision),
			STAFF,
			NOW,
		);
		expect(all.balance).toMatchObject({ shippingINR: 0 });
		expect(made.shipments[0]).toMatchObject({ extraDeliveryINR: 0 });
		expect(
			all.history.find((entry) => entry.kind === 'lineRemoved' && entry.detail['extraDroppedINR']),
		).toMatchObject({ detail: { extraDroppedINR: 150, extraParcels: 'ST-2611-482190/P1' } });
	});

	it('keeps an extra charge a document already billed', async () => {
		const made = build({ status: 'out_for_delivery' });
		made.shipments.push({
			id: 'shp_old',
			orderId: 'ord_1',
			number: 'ST-2611-482190/P1',
			lineIds: ['a'],
			pieces: [{ lineId: 'a', quantity: 2 }],
			mode: 'manual',
			provider: null,
			courierName: 'DTDC',
			trackingNumber: 'D1',
			trackingUrl: null,
			shippedOn: '2026-11-27',
			deliveredOn: null,
			pod: null,
			events: [],
			status: 'out_for_delivery',
			endedOn: null,
			corrections: [],
			extraDeliveryINR: 90,
			extraBilledBy: { kind: 'debitNote', id: 'dn_1' },
			challans: [],
			createdBy: null,
			createdAt: '2026-11-27T05:00:00.000Z',
		});
		const saved = await made.service.cancelWaiting(
			'ord_1',
			cancelWrite(
				[
					{ lineId: 'b', quantity: 1 },
					{ lineId: 'c', quantity: 2 },
				],
				0,
			),
			STAFF,
			NOW,
		);
		expect(made.shipments[0]).toMatchObject({ extraDeliveryINR: 90 });
		expect(saved.history.at(-1)?.detail).not.toHaveProperty('extraDroppedINR');
	});

	it('cancels waiting pieces on an order saved before it kept a balance', async () => {
		const made = build({ noBalance: true });
		await toShipped(made.service, { pieces: [{ lineId: 'a', quantity: 1 }] });
		const saved = await made.service.cancelWaiting(
			'ord_1',
			cancelWrite([{ lineId: 'c', quantity: 1 }], made.stored().revision),
			STAFF,
			NOW,
		);
		expect(saved.lines.find((line) => line.lineId === 'c')?.quantity).toBe(1);
	});

	it('works while the order is out for delivery too', async () => {
		const made = build({ status: 'out_for_delivery' });
		made.shipments.push({
			id: 'shp_old',
			orderId: 'ord_1',
			number: 'ST-2611-482190/P1',
			lineIds: ['a'],
			pieces: [{ lineId: 'a', quantity: 1 }],
			mode: 'manual',
			provider: null,
			courierName: 'DTDC',
			trackingNumber: 'D1',
			trackingUrl: null,
			shippedOn: '2026-11-27',
			deliveredOn: null,
			pod: null,
			events: [],
			status: 'out_for_delivery',
			endedOn: null,
			corrections: [],
			extraDeliveryINR: 0,
			extraBilledBy: null,
			challans: [],
			createdBy: null,
			createdAt: '2026-11-27T05:00:00.000Z',
		});
		const saved = await made.service.cancelWaiting(
			'ord_1',
			cancelWrite([{ lineId: 'b', quantity: 1 }], 0),
			STAFF,
			NOW,
		);
		expect(saved.lines.map((line) => line.lineId)).toEqual(['a', 'c']);
	});
});

describe('the orders list’s parcel line (OD11 A9)', () => {
	const sent = (lineIds: string[], status: Shipment['status'] = 'shipped') =>
		({ lineIds, pieces: [], status, deliveredOn: null }) as unknown as Shipment;

	it('speaks only for an order in several parcels or with pieces still waiting', () => {
		expect(listParcels(order('shipped'), [])).toBeNull();
		expect(listParcels(order('shipped'), [sent(['a', 'b', 'c'])])).toBeNull();
		expect(listParcels(order('shipped'), [sent(['a'])])).toEqual({
			sent: 1,
			waiting: true,
			orderItems: 5,
			shippedItems: 2,
			deliveredItems: 0,
		});
		expect(listParcels(order('shipped'), [sent(['a'], 'delivered'), sent(['b', 'c'])])).toMatchObject({
			sent: 2,
			waiting: false,
			deliveredItems: 2,
		});
	});
});

describe('the orders list asks for parcels only of shipped orders (OD11 A9)', () => {
	it('reads a split order’s parcels into its row', async () => {
		const made = build();
		await toShipped(made.service, { lineIds: ['a'] });
		const list = (status: string) => {
			Object.assign(made.service, {
				orders: {
					list: async () => ({ orders: [{ ...made.stored(), status }], total: 1 }),
					counts: async () => ({}),
				},
			});
			return made.service.list({} as never, NOW);
		};
		expect((await list('shipped')).items[0]?.parcels).toMatchObject({ sent: 1, waiting: true, shippedItems: 2 });
		expect((await list('packed')).items[0]?.parcels).toBeNull();
	});
});

describe('what the history says was sent for a split (OD11 Q4)', () => {
	it('plans email only for parcels before the last', async () => {
		const made = build();
		await toShipped(made.service, { pieces: [{ lineId: 'a', quantity: 1 }] });
		expect(made.notices.plan).toHaveBeenLastCalledWith(expect.anything(), ['order_shipped'], true);
		await made.service.addParcel(
			'ord_1',
			{
				shipped: { ...shipped(), pieces: [{ lineId: 'a', quantity: 1 }] },
				comment: null,
				revision: made.stored().revision,
			},
			STAFF,
			NOW,
		);
		expect(made.notices.plan).toHaveBeenLastCalledWith(expect.anything(), ['order_shipped'], true, 'parcel:2');
		await made.service.addParcel(
			'ord_1',
			{ shipped: { ...shipped(), lineIds: ['b', 'c'] }, comment: null, revision: made.stored().revision },
			STAFF,
			NOW,
		);
		// Each parcel's message is written down in its own step, under the place the history names it by.
		expect(made.notices.plan).toHaveBeenLastCalledWith(expect.anything(), ['order_shipped'], false, 'parcel:3');
		const [, , third] = made.shipments;
		expect(made.notices.wait).toHaveBeenLastCalledWith(
			expect.anything(),
			['order_shipped'],
			{ shipmentId: third?.id },
			expect.anything(),
			'parcel:3',
		);
		const [first] = made.shipments;
		await move(made.service, (first as Shipment).id, 'delivered', made.stored().revision);
		expect(made.notices.plan).toHaveBeenLastCalledWith(
			expect.anything(),
			['order_delivered'],
			true,
			`parcel:${first?.id}:delivered`,
		);
		const whole = build();
		await toShipped(whole.service);
		expect(whole.notices.plan).toHaveBeenLastCalledWith(expect.anything(), ['order_shipped'], false);
	});
});

describe('the Shipped history row names its parcel (OD11 A8)', () => {
	it('records the parcel number and its items with the courier', async () => {
		const made = build();
		await toShipped(made.service, { pieces: [{ lineId: 'a', quantity: 1 }] });
		expect(
			made.stored().history.find((entry) => entry.kind === 'status' && entry.to === 'shipped')?.detail,
		).toMatchObject({
			courier: 'DTDC',
			parcel: 'ST-2611-482190/P1',
			items: 1,
		});
	});
});

describe('delivery challans and the supplementary invoice (Order to Invoice brief, picture 17)', () => {
	it('keeps the challans the parcel leaves with, issued in its own transaction', async () => {
		const challan = { id: 'dc_1', number: 'DC/26-27/000001' };
		const issue = vi.fn(async () => [challan]);
		const made = build({
			invoice: { id: 'ti_5', number: 'TI/26-27/000005', extraDeliveryINR: 0 },
			challans: { issue },
		});
		await toShipped(made.service, { lineIds: ['a'], shippedOn: '2026-11-27' });
		expect(issue).toHaveBeenCalledWith(
			{
				order: expect.objectContaining({ id: 'ord_1' }),
				shipment: expect.objectContaining({ number: 'ST-2611-482190/P1', challans: [] }),
				earlier: [],
				invoice: expect.objectContaining({ id: 'ti_5' }),
				at: expect.any(Date),
				by: 'adm_1',
			},
			{ tx: 1 },
		);
		expect(made.shipments[0]?.challans).toEqual([challan]);
		// A parcel that needs none is kept as it was; with no invoice service the challans see no invoice.
		const none = build({ challans: { issue: vi.fn(async () => []) } });
		await toShipped(none.service, { lineIds: ['a'] });
		expect(none.shipments[0]?.challans).toEqual([]);
		expect(vi.mocked(none.service['challans']!.issue).mock.calls[0]?.[0]).toMatchObject({ invoice: null });
	});

	it('names the document that billed the extra delivery, and the tax invoice a supplementary invoice is for', async () => {
		const onInvoice = build({ invoice: { id: 'ti_9', number: 'TI/26-27/000009', extraDeliveryINR: 150 } });
		await toShipped(onInvoice.service, { lineIds: ['a'], extraDeliveryINR: 150 });
		await onInvoice.service.addParcel(
			'ord_1',
			{ shipped: { ...shipped(), lineIds: ['b', 'c'] }, comment: null, revision: onInvoice.stored().revision },
			STAFF,
			NOW,
		);
		expect(onInvoice.shipments[0]?.extraBilledBy).toEqual({
			kind: 'taxInvoice',
			id: 'ti_9',
			number: 'TI/26-27/000009',
		});
		const onNote = build({
			invoice: { id: 'ti_8', extraDeliveryINR: 0 },
			heldInvoices: [
				{ id: 'ti_1', number: 'TI/26-27/000005', status: 'issued', lines: [{ lineId: 'b', ratePercent: 5 }] },
			],
			debitNote: { id: 'dn_1', number: 'DN/26-27/000001' },
		});
		await toShipped(onNote.service, { lineIds: ['a'], extraDeliveryINR: 80 });
		await onNote.service.addParcel(
			'ord_1',
			{ shipped: { ...shipped(), lineIds: ['b', 'c'] }, comment: null, revision: onNote.stored().revision },
			STAFF,
			NOW,
		);
		expect(onNote.shipments[0]?.extraBilledBy).toEqual({
			kind: 'debitNote',
			id: 'dn_1',
			number: 'DN/26-27/000001',
			invoiceNumber: 'TI/26-27/000005',
		});
	});
});
