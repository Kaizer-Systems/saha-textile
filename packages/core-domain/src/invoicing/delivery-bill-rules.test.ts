import type { BillParcelRow, BillParcels } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	addPicked,
	billNet,
	billParcelTotals,
	giveReason,
	invoiceShipping,
	matchUpload,
	monthRange,
	noteDelivery,
	type ParcelFact,
	sameCourier,
	trackingKey,
} from './delivery-bill-rules';

/** Split-charge brief DB1–DB2 and MS1 (approved 30 Nov): a delivery partner's list matched to our parcels. */

const parcel = (n: number, patch: Partial<ParcelFact> = {}): ParcelFact => ({
	shipmentId: `shp_${n}`,
	orderId: `ord_${n}`,
	parcelNumber: `ST-2611-77535${n}/P1`,
	trackingNumber: `1432998765001${n}`,
	sentOn: '2026-11-28',
	chargedINR: 0,
	...patch,
});
const row = (patch: Partial<BillParcelRow>): BillParcelRow => ({
	trackingNumber: 'X',
	amountINR: 0,
	shipmentId: null,
	orderId: null,
	parcelNumber: null,
	sentOn: null,
	chargedINR: null,
	reason: null,
	note: null,
	matchedBy: null,
	...patch,
});
const link = (patch: Partial<BillParcels>): BillParcels => ({
	id: 'bpl_1',
	expenseBillId: 'eb_1',
	supplierId: 'sup_1',
	month: '2026-11',
	mode: 'itemised',
	source: null,
	rows: [],
	version: 0,
	updatedAt: '2026-11-30T10:00:00.000Z',
	updatedBy: null,
	...patch,
});

describe('a delivery partner’s list matched to our parcels (DB1)', () => {
	it('reads a tracking number however the list writes it', () => {
		expect(trackingKey(" 'dl-1432 9987 ")).toBe('DL14329987');
	});

	it('matches by tracking number, keeps an earlier reason for a row it can’t match, and keeps parcels picked by hand', () => {
		const previous = [
			row({ trackingNumber: '9990', reason: 'weight_difference', amountINR: 96 }),
			row({ trackingNumber: '9991', reason: 'other', note: 'Fuel surcharge' }),
			row({ trackingNumber: '9992', amountINR: 20 }),
			row({ trackingNumber: parcel(3).trackingNumber, shipmentId: 'shp_3', matchedBy: 'hand', amountINR: 140 }),
			row({ trackingNumber: parcel(4).trackingNumber, shipmentId: 'shp_4', matchedBy: 'hand', amountINR: 120 }),
		];
		const rows = matchUpload(
			[
				{ trackingNumber: ` ${parcel(1).trackingNumber.toLowerCase()} `, amountINR: 168 },
				{ trackingNumber: '9990', amountINR: 96 },
				{ trackingNumber: '9991', amountINR: 40 },
				{ trackingNumber: '9992', amountINR: 20 },
				{ trackingNumber: parcel(4).trackingNumber, amountINR: 130 },
			],
			[parcel(1, { chargedINR: 100 }), parcel(4)],
			previous,
		);
		expect(rows).toEqual([
			row({
				trackingNumber: parcel(1).trackingNumber,
				amountINR: 168,
				shipmentId: 'shp_1',
				orderId: 'ord_1',
				parcelNumber: parcel(1).parcelNumber,
				sentOn: '2026-11-28',
				chargedINR: 100,
				matchedBy: 'tracking',
			}),
			row({ trackingNumber: '9990', amountINR: 96, reason: 'weight_difference' }),
			row({ trackingNumber: '9991', amountINR: 40, reason: 'other', note: 'Fuel surcharge' }),
			row({ trackingNumber: '9992', amountINR: 20 }),
			// Parcel 4 is on the list now: matched by tracking, no longer a second row by hand.
			expect.objectContaining({ shipmentId: 'shp_4', amountINR: 130, matchedBy: 'tracking' }),
			// Parcel 3 isn't on the list: picked by hand, it stays.
			previous[3],
		]);
	});

	it('adds parcels picked by hand, and changes the amount of one already on the bill', () => {
		const listed = row({ trackingNumber: parcel(1).trackingNumber, shipmentId: 'shp_1', matchedBy: 'tracking' });
		const byHand = row({ trackingNumber: parcel(2).trackingNumber, shipmentId: 'shp_2', matchedBy: 'hand' });
		const rows = addPicked(
			[listed, byHand],
			[
				{ parcel: parcel(1), amountINR: 170 },
				{ parcel: parcel(2), amountINR: 90 },
				{ parcel: parcel(5), amountINR: 212 },
			],
		);
		expect(rows.map((r) => [r.shipmentId, r.amountINR, r.matchedBy])).toEqual([
			['shp_1', 170, 'tracking'],
			['shp_2', 90, 'hand'],
			['shp_5', 212, 'hand'],
		]);
	});

	it('gives a reason to a row that matches no parcel, keeps a note only for “other”, and refuses a matched row', () => {
		const rows = [row({ trackingNumber: 'RT-1' }), row({ trackingNumber: 'P1', shipmentId: 'shp_1' })];
		expect(giveReason(rows, 'rt1', 'return_to_us', 'ignored')?.[0]).toMatchObject({
			reason: 'return_to_us',
			note: null,
		});
		expect(giveReason(rows, 'RT-1', 'other', 'Fuel')?.[0]).toMatchObject({ reason: 'other', note: 'Fuel' });
		expect(giveReason(rows, 'RT-1', null, null)?.[1]).toBe(rows[1]);
		expect(giveReason(rows, 'P1', 'other', 'x')).toBeNull();
		expect(giveReason(rows, 'NONE', 'other', 'x')).toBeNull();
	});
});

describe('what the card and the month page add up (DB1, DB2, MS1)', () => {
	it('counts matched rows, rows with a reason, open rows, and the difference from the bill', () => {
		const match = link({
			rows: [
				row({ shipmentId: 'shp_1', amountINR: 168 }),
				row({ reason: 'return_to_us', amountINR: 240 }),
				row({ amountINR: 96.5 }),
			],
		});
		expect(billParcelTotals(match, 500)).toEqual({
			rows: 3,
			matched: 1,
			withReason: 1,
			open: 1,
			rowsINR: 504.5,
			differenceINR: 4.5,
		});
		// Kept as one sum, or not linked yet: no rows and nothing to add up.
		for (const none of [link({ mode: 'one_sum', rows: [row({ amountINR: 9 })] }), null])
			expect(billParcelTotals(none, 2_840)).toEqual({
				rows: 0,
				matched: 0,
				withReason: 0,
				open: 0,
				rowsINR: 0,
				differenceINR: 0,
			});
	});

	it('takes the delivery charge out of an invoice at its highest line rate', () => {
		const lines = [{ ratePercent: 5 }, { ratePercent: 12 }] as never;
		expect(invoiceShipping({ shippingINR: 112, lines, interState: false })).toEqual({
			taxableINR: 100,
			gstINR: 12,
		});
		expect(invoiceShipping({ shippingINR: 105, lines: [{ ratePercent: 5 }] as never, interState: true })).toEqual({
			taxableINR: 100,
			gstINR: 5,
		});
		expect(invoiceShipping({ shippingINR: 0, lines, interState: false })).toEqual({ taxableINR: 0, gstINR: 0 });
	});

	it('knows a month’s first and last day', () => {
		expect(monthRange('2026-11')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
		expect(monthRange('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
	});

	it('takes a parcel’s typed courier as the partner when either name holds the other', () => {
		expect(sameCourier('Delhivery Surface', 'DELHIVERY')).toBe(true);
		expect(sameCourier('DHL', 'DHL Express (India) Pvt Ltd')).toBe(true);
		expect(sameCourier('DTDC', 'Delhivery')).toBe(false);
		expect(sameCourier('', 'Delhivery')).toBe(false);
		expect(sameCourier('Delhivery', '—')).toBe(false);
	});
});

describe('MS1: notes and credit notes on partners’ bills', () => {
	it('counts only a note’s delivery lines, before GST and the GST on them', () => {
		const line = (delivery: boolean, taxableINR: number, cgstINR: number, sgstINR: number, igstINR = 0) => ({
			delivery,
			taxableINR,
			cgstINR,
			sgstINR,
			igstINR,
		});
		expect(noteDelivery([line(false, 5000, 125, 125), line(true, 150.5, 3.76, 3.76)])).toEqual({
			taxablePaise: 15050,
			gstPaise: 752,
		});
		expect(noteDelivery([line(true, 100, 0, 0, 5)])).toEqual({ taxablePaise: 10000, gstPaise: 500 });
		expect(noteDelivery([line(false, 10, 1, 1)])).toEqual({ taxablePaise: 0, gstPaise: 0 });
	});

	it('takes a bill’s credit notes dated by the day off it, and leaves later ones for their own month', () => {
		const note = (date: string, taxableINR: number, gst: number) => ({
			id: `cn_${date}`,
			number: `CN-${date}`,
			date,
			lines: [{ line: 0, taxableINR }],
			taxableINR,
			cgstINR: gst / 2,
			sgstINR: gst / 2,
			igstINR: 0,
			blockedTaxINR: 0,
			totalINR: taxableINR + gst,
			journalVoucherId: `jv_${date}`,
		});
		const bill = { taxableINR: 600, cgstINR: 54, sgstINR: 54, igstINR: 0 };
		expect(
			billNet({ ...bill, creditNotes: [note('2026-11-20', 100, 18), note('2026-12-02', 50, 9)] }, '2026-11-30'),
		).toEqual({ taxablePaise: 50000, gstPaise: 9000 });
		expect(billNet(bill, '2026-11-30')).toEqual({ taxablePaise: 60000, gstPaise: 10800 });
	});
});
