import {
	type AuditLog,
	DateRulesSettings,
	Order,
	OrderSettings,
	type Shipment,
	type TaxInvoice,
} from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { type Actor, AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { DateFactsReader } from '../src/date-rules/date-facts';
import { DateRulesService } from '../src/date-rules/date-rules.service';

/**
 * The days a parcel left and came (date rules, Part 9): shipped from the order's day to today, delivered from the
 * shipped day to today, in India, whoever sends them and by whichever step. A courier's own message is never refused.
 */
/** 10:25 in the morning of 8 May 2026 in India. */
const NOW = new Date('2026-05-08T04:55:00.000Z');
const STAFF: Actor = {
	id: 'adm_1',
	name: 'Staff',
	dates: { accountant: false, mayPostWhenClosed: false },
};
const address = {
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700029',
	country: 'IN',
};
const piece = (lineId: string) => ({
	lineId,
	productId: `p_${lineId}`,
	title: { en: `Saree ${lineId}` },
	sku: `SAR-${lineId}`,
	quantity: 1,
	unitPriceINR: 1_000,
	unitPricePaid: 1_000,
	lineTotalINR: 1_000,
	lineTotalPaid: 1_000,
	held: true,
});
/** Ordered at 00:30 on 4 May 2026 in India, when the world's clock still said 3 May. */
const order = () =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2605-000018',
		currency: 'INR',
		lines: [piece('a'), piece('b')],
		subtotalINR: 2_000,
		subtotalPaid: 2_000,
		totalINR: 2_000,
		totalPaid: 2_000,
		status: 'packed',
		paymentStatus: 'paid',
		channel: 'admin',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das' },
		addresses: { billing: address, delivery: address },
		createdAt: '2026-05-03T19:00:00.000Z',
	});

/** The real check on its own facts; everything else of the step is the least it needs. */
function build(
	invoices: Partial<TaxInvoice>[] = [],
	atDispatch: Partial<TaxInvoice> | null = null,
	placed: Order = order(),
) {
	let stored = placed;
	const parcels: Shipment[] = [];
	const audit: AuditLog[] = [];
	const auditedIn: unknown[] = [];
	const facts = new DateFactsReader(
		{ get: async () => DateRulesSettings.parse({}) },
		{ getProfile: async () => ({ financialYearStartMonth: 4, booksStartOn: '2025-04-01' }) as never },
		...(Array(5).fill({}) as [never, never, never, never, never]),
	);
	const dates = new DateRulesService(facts, ...(Array(4).fill({}) as [never, never, never, never]));
	const parts: unknown[] = Array(42).fill(null);
	const put = (place: number, part: unknown) => (parts[place - 1] = part);
	put(1, {
		findById: async () => stored,
		update: async (next: Order) => (stored = { ...next, revision: next.revision + 1 }),
	});
	put(2, {
		listByOrder: async () => [{ amountINR: 2_000, state: 'received', method: 'upi', recordedBy: null }],
	});
	put(3, { listByOrder: async () => [] });
	put(4, {
		listByOrder: async () => [...parcels],
		courierNames: async () => [],
		save: async (row: Shipment) => {
			const at = parcels.findIndex(({ id }) => id === row.id);
			parcels.splice(at < 0 ? parcels.length : at, 1, row);
			return row;
		},
	});
	put(5, { get: async () => OrderSettings.parse({ outForDeliveryOnlyFromCourier: false }) });
	put(6, { findById: async () => null });
	put(7, { balance: async () => 0, append: async () => undefined });
	put(8, NOT_CONNECTED_EINVOICE);
	put(9, NOT_CONNECTED_EWAYBILL);
	put(10, { childNumber: async (_kind: string, number: string, n: number) => `${number}/P${n}` });
	put(11, { check: async (input: object) => input });
	put(12, { withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({ tx: 1 }) });
	put(13, { release: async () => undefined, sell: async () => new Map() });
	put(17, { enabled: async () => true, currentFor: async () => null, issueAtDispatch: async () => atDispatch });
	put(19, {
		append: async (row: AuditLog, context?: unknown) => {
			audit.push(row);
			auditedIn.push(context);
		},
	});
	put(24, { listForOrder: async () => invoices });
	put(42, dates);
	const service = new AdminOrdersService(...(parts as ConstructorParameters<typeof AdminOrdersService>));

	const rest = { comment: null, lineIds: [], cancel: null };
	const parcel = (shippedOn: string, lineIds: string[] | undefined) => ({
		mode: 'manual' as const,
		courierName: 'DTDC',
		trackingNumber: 'D1',
		trackingUrl: null,
		shippedOn,
		extraDeliveryINR: 0,
		...(lineIds ? { lineIds } : {}),
	});
	const now = () => ({ revision: stored.revision });
	return {
		parcels,
		status: () => stored.status,
		auditedIn,
		listed: () => audit.map(({ action, actorUserId, metadata }) => ({ action, by: actorUserId, ...metadata })),
		ship: (shippedOn: string, lineIds?: string[], actor = STAFF) =>
			service.changeStatus(
				'ord_1',
				{ ...rest, ...now(), to: 'shipped', shipped: parcel(shippedOn, lineIds), delivered: null },
				actor,
				NOW,
			),
		another: (shippedOn: string) =>
			service.addParcel('ord_1', { comment: null, shipped: parcel(shippedOn, ['b']), ...now() }, STAFF, NOW),
		deliverAll: (deliveredOn: string) =>
			service.changeStatus(
				'ord_1',
				{
					...rest,
					...now(),
					to: 'delivered',
					shipped: null,
					delivered: { deliveredOn, receivedBy: null, podReference: null },
				},
				STAFF,
				NOW,
			),
		deliver: (deliveredOn: string, parcelAt = 0) =>
			service.moveParcel(
				'ord_1',
				(parcels[parcelAt] as Shipment).id,
				{
					to: 'delivered',
					courier: null,
					deliveredOn,
					receivedBy: null,
					podReference: null,
					comment: null,
					...now(),
				},
				STAFF,
				NOW,
			),
		courierSays: (deliveredOn: string) =>
			service.courierParcelEvent(
				'ord_1',
				(parcels[0] as Shipment).id,
				{ to: 'delivered', deliveredOn, reference: 'AWB' },
				NOW,
			),
	};
}
/** What the list of late entries shows of the first parcel. */
const late = (what: 'shipped' | 'delivered') => ({
	what,
	documentId: 'ord_1',
	number: 'ST-2605-000018/P1',
	party: 'Ananya Das',
	amountPaise: null,
	locationId: order().shipsFromLocationId ?? null,
	voucherId: null,
	reason: null,
});
const refusal = (code: string, path: string, more: object = {}) => ({
	response: { issues: [expect.objectContaining({ code, path, ...more })] },
});

describe('the day a parcel left', () => {
	it('is refused before the day the order was made, by India’s day, and after today', async () => {
		const { ship, parcels, status } = build();
		await expect(ship('2026-05-03')).rejects.toMatchObject(
			refusal('shipped_on_before_order', 'shipped.shippedOn', {
				params: expect.objectContaining({ boundary: '2026-05-04', first: '2026-05-04', last: '2026-05-08' }),
			}),
		);
		await expect(ship('2026-05-09')).rejects.toMatchObject(refusal('shipped_on_after_today', 'shipped.shippedOn'));
		// A script that names nobody's rights meets the same limits.
		await expect(ship('2027-05-08', undefined, { id: null, name: null })).rejects.toMatchObject(
			refusal('shipped_on_after_today', 'shipped.shippedOn'),
		);
		expect([parcels, status()]).toEqual([[], 'packed']);
	});

	it('is kept as given from the order’s day on, and listed when it was keyed later', async () => {
		const onTime = build();
		await onTime.ship('2026-05-08');
		expect(onTime.listed()).toEqual([]);
		const { ship, parcels, listed } = build();
		await ship('2026-05-04');
		expect(parcels[0]?.shippedOn).toBe('2026-05-04');
		expect(listed()).toEqual([
			{
				action: 'order.shipped_on',
				by: 'adm_1',
				orderNumber: 'ST-2605-000018',
				parcel: 'ST-2605-000018/P1',
				date: '2026-05-04',
				keyedLate: 4,
				lateKind: 'delivery',
				late: late('shipped'),
			},
		]);
		// An order from before buyers were kept names nobody.
		const { buyer: _buyer, ...unnamed } = order();
		const older = build([], null, unnamed);
		await older.ship('2026-05-04');
		expect(older.listed()).toMatchObject([
			{ action: 'order.shipped_on', late: { ...late('shipped'), party: null } },
		]);
	});

	it('is accepted before the day of its invoice, and listed once by that name with the GST on it', async () => {
		// ₹1,000 a saree, 5% GST in the price: 952.38 + 23.81 + 23.81. Left on the 5th, invoiced at the check on the 7th.
		const taxed = (lineId: string) => ({ lineId, quantity: 1, cgstINR: 23.81, sgstINR: 23.81, igstINR: 0 });
		const invoice = {
			id: 'inv_7',
			number: 'INV/26-27/000007',
			date: '2026-05-07',
			status: 'issued',
			lines: [taxed('a'), taxed('b')],
		} as unknown as TaxInvoice;
		const row = {
			action: 'order.shipped_before_invoice',
			by: 'adm_1',
			orderNumber: 'ST-2605-000018',
			parcel: 'ST-2605-000018/P1',
			invoices: 'INV/26-27/000007 (2026-05-07)',
			later: [{ number: 'INV/26-27/000007', date: '2026-05-07' }],
			taxINR: 47.62,
			date: '2026-05-05',
			keyedLate: 3,
			lateKind: 'delivery',
			late: late('shipped'),
		};
		const { ship, another, parcels, listed } = build([invoice]);
		await ship('2026-05-05', ['a']);
		expect(parcels[0]?.shippedOn).toBe('2026-05-05');
		expect(listed()).toEqual([row]);
		// The other saree left on the invoice's own day: late to be keyed, not before its invoice.
		await another('2026-05-07');
		expect(listed().slice(1)).toMatchObject([{ action: 'order.shipped_on', date: '2026-05-07', keyedLate: 1 }]);

		// The older way: the invoice is made as the parcel is keyed, today.
		const made = { ...invoice, id: 'inv_8', number: 'INV/26-27/000008', date: '2026-05-08' };
		const older = build([], made);
		await older.ship('2026-05-05', ['a']);
		expect(older.listed()).toEqual([
			{
				...row,
				invoices: 'INV/26-27/000008 (2026-05-08)',
				later: [{ number: 'INV/26-27/000008', date: '2026-05-08' }],
			},
		]);
		// The invoice it hands back is one of the order's own already: named once.
		const tied = build([invoice], invoice);
		await tied.ship('2026-05-05', ['a']);
		expect(tied.listed()).toEqual([row]);
	});

	it('is checked and listed for another parcel the same way', async () => {
		const { ship, another, parcels, listed } = build();
		await ship('2026-05-08', ['a']);
		await expect(another('2026-05-09')).rejects.toMatchObject(
			refusal('shipped_on_after_today', 'shipped.shippedOn'),
		);
		expect(parcels).toHaveLength(1);
		await another('2026-05-07');
		expect(listed()).toMatchObject([{ action: 'order.shipped_on', parcel: 'ST-2605-000018/P2', keyedLate: 1 }]);
	});
});

describe('the day a parcel came', () => {
	it('is refused before the day it left and after today, for the order as a whole', async () => {
		const { ship, deliverAll, status, listed } = build();
		await ship('2026-05-06');
		await expect(deliverAll('2026-05-05')).rejects.toMatchObject(
			refusal('delivered_before_shipped', 'delivered.deliveredOn', {
				params: expect.objectContaining({ boundary: '2026-05-06', event: 'shipped' }),
			}),
		);
		await expect(deliverAll('2027-05-07')).rejects.toMatchObject(
			refusal('date_after_today', 'delivered.deliveredOn'),
		);
		expect(status()).toBe('shipped');
		await deliverAll('2026-05-06');
		expect(status()).toBe('delivered');
		expect(listed().at(-1)).toMatchObject({
			action: 'order.delivered_on',
			parcel: 'ST-2605-000018/P1',
			date: '2026-05-06',
			keyedLate: 2,
		});
	});

	it('is judged by its own parcel, not by another that left later', async () => {
		const { ship, another, deliver, parcels, listed } = build();
		await ship('2026-05-05', ['a']);
		await another('2026-05-08');
		await expect(deliver('2026-05-07', 1)).rejects.toMatchObject(
			refusal('delivered_before_shipped', 'deliveredOn'),
		);
		await deliver('2026-05-07', 0);
		expect(parcels.map(({ deliveredOn }) => deliveredOn)).toEqual(['2026-05-07', null]);
		expect(listed().at(-1)).toMatchObject({ action: 'order.delivered_on', parcel: 'ST-2605-000018/P1' });
	});

	it('is kept as the courier sent it, and listed when it can’t be', async () => {
		const right = build();
		await right.ship('2026-05-08');
		await right.courierSays('2026-05-08');
		expect(right.listed()).toEqual([]);

		const wrong = build();
		await wrong.ship('2026-05-08');
		await wrong.courierSays('2026-05-06');
		expect(wrong.status()).toBe('delivered');
		expect(wrong.parcels[0]?.deliveredOn).toBe('2026-05-06');
		expect(wrong.listed()).toEqual([
			{
				action: 'order.courier_day_off',
				by: null,
				orderNumber: 'ST-2605-000018',
				parcel: 'ST-2605-000018/P1',
				deliveredOn: '2026-05-06',
				why: 'before_event',
				boundary: '2026-05-08',
			},
		]);
		// Written in the step's own transaction.
		expect(wrong.auditedIn).toEqual([{ tx: 1 }]);
	});
});
