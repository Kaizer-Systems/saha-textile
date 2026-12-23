import { Order, OrderSettings } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL, StaleRevisionError } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import type { EWayBillChange, EWayBillChangeListener } from '../src/edocs/edocs.service';

/** E-way bill actions brief (EW1–EW7, approved 1 Dec): the order keeps step with its e-way bill's Part B, extend and cancel. */

const eWayBill = {
	number: '331001234567',
	generatedOn: '2026-11-29T05:00:00.000Z',
	validUntil: '2026-11-30T18:29:00.000Z',
	transporterName: null,
	transporterId: null,
	vehicleOrDocumentNo: 'WB02AK1111',
	distanceKm: 200,
	source: 'manual' as const,
	by: 'adm_1',
	at: '2026-11-29T05:00:00.000Z',
};
const address = {
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700029',
	country: 'IN',
};
const base = Order.parse({
	id: 'ord_1',
	orderNumber: 'ST-2611-482190',
	currency: 'INR',
	lines: [],
	subtotalINR: 0,
	subtotalPaid: 0,
	totalINR: 0,
	totalPaid: 0,
	status: 'packed',
	paymentStatus: 'paid',
	channel: 'admin',
	buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das' },
	addresses: { billing: address, delivery: address },
	eWayBill,
	createdAt: '2026-11-27T05:00:00.000Z',
});
const change = (patch: Partial<EWayBillChange>): EWayBillChange => ({
	orderId: 'ord_1',
	transferId: null,
	action: 'partB',
	ewbNumber: '331001234567',
	validUntil: '2026-12-01T18:29:00.000Z',
	vehicleOrDocumentNo: 'WB02AK4410',
	reason: 'breakdown',
	place: 'Kharagpur',
	remainingKm: null,
	remark: '',
	byHand: true,
	by: 'adm_2',
	at: '2026-11-30T10:00:00.000Z',
	...patch,
});

function harness(start: Order = base, withEdocs = true, failures: Error[] = []) {
	let stored = start;
	let listener: EWayBillChangeListener | null = null;
	const service = new AdminOrdersService(
		{
			findById: async () => stored,
			update: async (next: Order) => {
				const failure = failures.shift();
				if (failure) throw failure;
				stored = { ...next, revision: next.revision + 1 };
				return stored;
			},
		} as never,
		{ listByOrder: async () => [] } as never,
		{ listByOrder: async () => [] } as never,
		{ listByOrder: async () => [], courierNames: async () => [] } as never,
		{ get: async () => OrderSettings.parse({}) } as never,
		{ findById: async () => null } as never,
		{ balance: async () => 0, append: async () => undefined } as never,
		NOT_CONNECTED_EINVOICE,
		NOT_CONNECTED_EWAYBILL,
		{ childNumber: async () => 'x', issue: async () => 'y' } as never,
		{ check: async (input: object) => input } as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({ tx: 1 }) } as never,
		{ release: async () => undefined, sell: async () => new Map() } as never,
	);
	if (withEdocs)
		(service as unknown as { edocs: unknown }).edocs = {
			onEWayBillChange: (registered: EWayBillChangeListener) => void (listener = registered),
		};
	service.onModuleInit();
	return { service, stored: () => stored, announce: (c: EWayBillChange) => (listener as EWayBillChangeListener)(c) };
}

describe('the order follows its e-way bill (EW1–EW7)', () => {
	it('takes a new vehicle and a longer validity, and keeps what an extension leaves out', async () => {
		const made = harness();
		await made.announce(change({}));
		expect(made.stored().eWayBill).toMatchObject({
			vehicleOrDocumentNo: 'WB02AK4410',
			validUntil: '2026-12-01T18:29:00.000Z',
		});
		await made.announce(
			change({
				action: 'extend',
				vehicleOrDocumentNo: null,
				validUntil: '2026-12-05T18:29:00.000Z',
				reason: 'accident',
			}),
		);
		expect(made.stored().eWayBill).toMatchObject({
			vehicleOrDocumentNo: 'WB02AK4410',
			validUntil: '2026-12-05T18:29:00.000Z',
		});
		expect(made.stored().history.at(-1)).toMatchObject({
			kind: 'eDocument',
			by: 'adm_2',
			detail: {
				kind: 'eWayBill',
				action: 'extend',
				number: '331001234567',
				reason: 'accident',
				byHand: true,
				place: 'Kharagpur',
			},
		});
	});

	it('clears the e-way bill on a cancel, so Shipped waits for a new one, and records why', async () => {
		const made = harness();
		await made.announce(
			change({ action: 'cancel', validUntil: null, vehicleOrDocumentNo: null, reason: 'dataEntryMistake' }),
		);
		expect(made.stored().eWayBill).toBeNull();
		expect(made.stored().history.at(-1)).toMatchObject({
			detail: { action: 'cancel', reason: 'dataEntryMistake' },
		});
		// A later change to an order with no e-way bill leaves it without one.
		await made.announce(change({}));
		expect(made.stored().eWayBill).toBeNull();
		// A validity the change doesn't carry keeps the stored one.
		const kept = harness();
		await kept.announce(change({ validUntil: null }));
		expect(kept.stored().eWayBill?.validUntil).toBe(eWayBill.validUntil);
	});

	it('ignores a transfer’s e-way bill, and listens only when the e-documents service is there', async () => {
		const made = harness();
		await made.announce(change({ orderId: null, transferId: 'trf_1' }));
		expect(made.stored()).toBe(base);
		expect(() => harness(base, false)).not.toThrow();
	});

	it('applies again once when someone saved the order at that moment, and lets any other failure through', async () => {
		const stale = harness(base, true, [new StaleRevisionError('order', 'ord_1')]);
		await stale.announce(change({}));
		expect(stale.stored().eWayBill?.vehicleOrDocumentNo).toBe('WB02AK4410');
		const broken = harness(base, true, [new Error('disk full')]);
		await expect(broken.announce(change({}))).rejects.toThrow('disk full');
	});
});
