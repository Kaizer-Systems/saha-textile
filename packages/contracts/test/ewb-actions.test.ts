import { describe, expect, it } from 'vitest';

import { EWayBillActionsQuery, EWayBillCancelWrite, EWayBillExtendWrite, EWayBillPartBWrite } from '../src/edocs';

/** E-way bill actions brief (EW2–EW4): what each pop-up sends, and what it refuses before the server is asked. */
const message = (result: { error?: { issues: { message: string }[] } }) => result.error?.issues[0]?.message;
const road = {
	mode: 'road',
	vehicleNo: 'wb 02-ak 4410',
	fromPlace: 'Kharagpur',
	fromStateCode: '19',
	reason: 'breakdown',
};
const moving = {
	goods: 'moving',
	vehicleNo: 'WB02AK4410',
	place: 'Baleshwar',
	pin: '756001',
	stateCode: '21',
	remainingKm: 205,
	reason: 'accident',
};

describe('Update vehicle (EW2)', () => {
	it('writes a vehicle number as the system wants it, and refuses one of the wrong shape', () => {
		expect(EWayBillPartBWrite.parse(road)).toMatchObject({ vehicleNo: 'WB02AK4410', byHand: false, remark: '' });
		expect(message(EWayBillPartBWrite.safeParse({ ...road, vehicleNo: 'W/B' }))).toBe('vehicle_shape');
	});

	it('needs a vehicle by road, and the transport document by rail, air or ship', () => {
		expect(message(EWayBillPartBWrite.safeParse({ ...road, vehicleNo: null }))).toBe('vehicle_needed');
		expect(message(EWayBillPartBWrite.safeParse({ ...road, mode: 'air', vehicleNo: null }))).toBe(
			'transport_document_needed',
		);
		const rail = {
			...road,
			mode: 'rail',
			vehicleNo: null,
			transportDocNo: 'RR44120987',
			transportDocDate: '2026-12-01',
		};
		expect(EWayBillPartBWrite.parse(rail).transportDocNo).toBe('RR44120987');
	});
});

describe('Extend (EW3)', () => {
	it('on the move needs the vehicle or document; held in transit needs neither', () => {
		expect(EWayBillExtendWrite.parse(moving)).toMatchObject({ mode: 'road', heldAt: 'warehouse', byHand: false });
		expect(message(EWayBillExtendWrite.safeParse({ ...moving, vehicleNo: null }))).toBe('vehicle_needed');
		expect(message(EWayBillExtendWrite.safeParse({ ...moving, mode: 'ship', vehicleNo: null }))).toBe(
			'transport_document_needed',
		);
		expect(
			message(EWayBillExtendWrite.safeParse({ ...moving, mode: 'rail', vehicleNo: null, transportDocNo: 'RR1' })),
		).toBe('transport_document_needed');
		expect(
			EWayBillExtendWrite.parse({
				...moving,
				mode: 'rail',
				vehicleNo: null,
				transportDocNo: 'RR1',
				transportDocDate: '2026-12-03',
			}).transportDocNo,
		).toBe('RR1');
		expect(EWayBillExtendWrite.parse({ ...moving, goods: 'inTransit', vehicleNo: null }).goods).toBe('inTransit');
	});

	it('by hand needs the portal’s new valid-until, and a PIN of six digits', () => {
		expect(message(EWayBillExtendWrite.safeParse({ ...moving, byHand: true }))).toBe('valid_until_needed');
		expect(
			EWayBillExtendWrite.parse({ ...moving, byHand: true, validUntil: '2026-12-05T18:29:59.000Z' }).validUntil,
		).toBe('2026-12-05T18:29:59.000Z');
		expect(message(EWayBillExtendWrite.safeParse({ ...moving, pin: '75600' }))).toBe('pin_shape');
	});
});

describe('Cancel and the actions read (EW4, EW1)', () => {
	it('cancels with a reason, sent unless said by hand', () => {
		expect(EWayBillCancelWrite.parse({ reason: 'orderCancelled' })).toEqual({
			reason: 'orderCancelled',
			remark: '',
			byHand: false,
		});
	});

	it('reads an order’s or a transfer’s bill, never both or neither', () => {
		expect(EWayBillActionsQuery.parse({ orderId: 'ord_1' })).toEqual({ orderId: 'ord_1' });
		expect(EWayBillActionsQuery.safeParse({ orderId: 'ord_1', transferId: 'tr_1' }).success).toBe(false);
		expect(EWayBillActionsQuery.safeParse({}).success).toBe(false);
	});
});
