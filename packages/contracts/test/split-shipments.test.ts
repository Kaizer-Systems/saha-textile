import { describe, expect, it } from 'vitest';

import { ParcelStatusWrite, ParcelWrite, Shipment } from '../src/index';

/** Split shipments (owner OD11, 27 Nov; brief approved 28 Nov): parcels by quantity, and a parcel's details corrected. */

const shipped = {
	courierName: 'DTDC',
	trackingNumber: 'D1',
	shippedOn: '2026-11-28',
};

describe('split shipments (OD11)', () => {
	it('takes another parcel by lines or by counts, never with nothing picked', () => {
		expect(ParcelWrite.safeParse({ shipped: { ...shipped, lineIds: ['a'] }, revision: 1 }).success).toBe(true);
		const byCount = ParcelWrite.parse({
			shipped: { ...shipped, pieces: [{ lineId: 'a', quantity: 1 }] },
			revision: 1,
		});
		expect(byCount.shipped).toMatchObject({ pieces: [{ lineId: 'a', quantity: 1 }], extraDeliveryINR: 0 });
		const none = ParcelWrite.safeParse({ shipped: { ...shipped, lineIds: [] }, revision: 1 });
		expect(none.success).toBe(false);
		expect(none.error?.issues[0]?.path).toEqual(['shipped', 'pieces']);
	});

	it('moves a parcel on, corrects its courier, or both, but not neither', () => {
		expect(ParcelStatusWrite.parse({ to: 'delivered', deliveredOn: '2026-11-30', revision: 2 })).toMatchObject({
			to: 'delivered',
			courier: null,
		});
		const fix = ParcelStatusWrite.parse({
			courier: { courierName: 'Delhivery', trackingNumber: 'DL9' },
			revision: 2,
		});
		expect(fix).toMatchObject({ to: null, courier: { trackingUrl: null } });
		expect(ParcelStatusWrite.safeParse({ revision: 2 }).success).toBe(false);
	});

	it('reads a parcel saved before quantities with no pieces of its own', () => {
		const old = Shipment.parse({
			id: 'shp_1',
			orderId: 'ord_1',
			number: 'ST-1/P1',
			lineIds: ['a'],
			mode: 'manual',
			courierName: 'DTDC',
			trackingNumber: 'D1',
			shippedOn: '2026-11-20',
			createdBy: null,
			createdAt: '2026-11-20T05:00:00.000Z',
		});
		expect(old).toMatchObject({ pieces: [], status: null, extraDeliveryINR: 0 });
	});
});
