import type { KeptParcelRow, Shipment, TaxInvoice } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import type { ParcelCharge, ParcelSums } from '../ports/index';

import {
	billNet,
	billParcelTotals,
	invoiceShipping,
	monthRange,
	noteDelivery,
	ofParcel,
	type ParcelFact,
	parcelFact,
	pickedRows,
	repeatedRows,
	sameCourier,
	shownParcelRow,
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
const kept = (patch: Partial<KeptParcelRow>): KeptParcelRow => ({
	...ofParcel(null),
	id: 'imp_1:1',
	expenseBillId: 'eb_1',
	listId: 'imp_1',
	place: 1,
	key: 'X',
	time: 1,
	trackingNumber: 'X',
	amountPaise: 0,
	reason: null,
	note: null,
	matchedBy: null,
	...patch,
});

describe('a delivery partner’s list matched to our parcels (DB1)', () => {
	it('reads a tracking number however the list writes it', () => {
		expect(trackingKey(" 'dl-1432 9987 ")).toBe('DL14329987');
	});

	it('knows a parcel with the delivery its own issued invoice charged, before GST', () => {
		const shipment: Pick<Shipment, 'id' | 'orderId' | 'number' | 'trackingNumber' | 'shippedOn'> = {
			id: 'shp_1',
			orderId: 'ord_1',
			number: 'ST-1/P1',
			trackingNumber: 'DL1',
			shippedOn: '2026-11-28',
		};
		const lines: Pick<TaxInvoice, 'lines'>['lines'] = [];
		const invoice = (shipmentId: string | null, status: TaxInvoice['status'], shippingINR: number) => ({
			shipmentId,
			status,
			shippingINR,
			lines,
			interState: false,
		});
		const fact = {
			shipmentId: 'shp_1',
			orderId: 'ord_1',
			parcelNumber: 'ST-1/P1',
			trackingNumber: 'DL1',
			sentOn: '2026-11-28',
		};
		const invoices = [
			invoice('shp_1', 'cancelled', 90),
			invoice(null, 'issued', 80),
			invoice('shp_2', 'issued', 70),
		];
		expect(parcelFact(shipment, invoices)).toEqual({ ...fact, chargedINR: null });
		expect(parcelFact(shipment, [...invoices, invoice('shp_1', 'issued', 60)])).toEqual({
			...fact,
			chargedINR: 60,
		});
	});

	it('shows a row in rupees, and nothing where the list says nothing', () => {
		const row = kept({
			...ofParcel(parcel(1, { chargedINR: 100.5 })),
			trackingNumber: 'dl 1',
			amountPaise: -16_805,
			reason: 'other',
			note: 'Fuel',
			matchedBy: 'tracking',
		});
		const shown = {
			id: 'imp_1:1',
			trackingNumber: 'dl 1',
			amountINR: -168.05,
			shipmentId: 'shp_1',
			orderId: 'ord_1',
			parcelNumber: parcel(1).parcelNumber,
			sentOn: '2026-11-28',
			chargedINR: 100.5,
			reason: 'other',
			note: 'Fuel',
			matchedBy: 'tracking',
		};
		expect(shownParcelRow(row)).toEqual(shown);
		expect(shownParcelRow({ ...row, amountPaise: null, chargedPaise: null })).toEqual({
			...shown,
			amountINR: null,
			chargedINR: null,
		});
		expect(ofParcel(parcel(1, { chargedINR: null })).chargedPaise).toBeNull();
	});

	it('adds parcels picked by hand, and changes the amount of one already on the bill', () => {
		const listed = kept({
			...ofParcel(parcel(1)),
			key: 'K1',
			time: 2,
			matchedBy: 'tracking',
			reason: 'other',
			note: 'a',
		});
		const byHand = kept({ ...ofParcel(parcel(2)), id: 'eb_1:shp_2', listId: null, place: 5, matchedBy: 'hand' });
		const now = new Date('2026-11-30T10:00:00.000Z');
		const { changed, added } = pickedRows(
			'eb_1',
			[listed, byHand],
			[
				{ parcel: parcel(1, { chargedINR: 90.25 }), amountINR: 170 },
				{ parcel: parcel(5), amountINR: 200 },
				{ parcel: parcel(2), amountINR: 90.1 },
				{ parcel: parcel(6, { trackingNumber: '—' }), amountINR: 7 },
				// Named twice in one save: what was said last counts.
				{ parcel: parcel(5), amountINR: 212 },
			],
			now,
		);
		// The listed one stays matched by its tracking number, as the second of it; a reason given before no longer stands.
		expect(changed).toEqual([
			{ ...listed, chargedPaise: 9_025, amountPaise: 17_000, reason: null, note: null },
			{ ...byHand, amountPaise: 9_010 },
		]);
		const fresh = { listId: null, time: 1, matchedBy: 'hand' as const };
		expect(added).toEqual([
			kept({
				...ofParcel(parcel(5)),
				...fresh,
				id: 'eb_1:shp_5',
				place: now.getTime() + 1,
				key: '14329987650015',
				trackingNumber: '14329987650015',
				amountPaise: 21_200,
			}),
			kept({
				...ofParcel(parcel(6)),
				...fresh,
				id: 'eb_1:shp_6',
				place: now.getTime() + 3,
				key: null,
				trackingNumber: '—',
				amountPaise: 700,
			}),
		]);
	});
});

describe('a parcel charged for twice (audit A-53)', () => {
	const row = (id: string, n: number) => ({ id, shipmentId: `shp_${n}` });
	const charge = (n: number, bill: number, plain: number): ParcelCharge => ({
		shipmentId: `shp_${n}`,
		expenseBillId: `eb_${bill}`,
		supplierId: 'sup_1',
		plain,
		paise: 100,
	});

	it('names each charge for a parcel while two of them have no reason, on one bill or on two', () => {
		const table: [string, ReturnType<typeof row>[], ParcelCharge[], [string, string | null][]][] = [
			['once', [row('r1', 1)], [charge(1, 1, 1)], []],
			[
				'twice on one bill',
				[row('r1', 1), row('r3', 1), row('r2', 2)],
				[charge(1, 1, 2), charge(2, 1, 1)],
				[
					['r1', null],
					['r3', null],
				],
			],
			['on another bill', [row('r1', 1), row('r2', 2)], [charge(1, 1, 1), charge(1, 2, 1)], [['r1', 'eb_2']]],
			['on another bill, explained there', [row('r1', 1)], [charge(1, 1, 1), charge(1, 2, 0)], []],
			['on two others: the first is named', [row('r1', 1)], [charge(1, 3, 1), charge(1, 2, 1)], [['r1', 'eb_3']]],
			['on this and on another', [row('r1', 1)], [charge(1, 1, 2), charge(1, 2, 1)], [['r1', 'eb_2']]],
		];
		for (const [what, rows, charges, named] of table)
			expect(
				repeatedRows(rows, charges, 'eb_1').map((each) => [each.row, each.expenseBillId]),
				what,
			).toEqual(named);
		// Two bills matched at the same moment: whichever is read, each names the other, so neither says all is well.
		const both = [charge(1, 1, 1), charge(1, 2, 1)];
		expect(repeatedRows([row('r1', 1)], both, 'eb_1')).toEqual([{ row: 'r1', expenseBillId: 'eb_2' }]);
		expect(repeatedRows([row('r2', 1)], both, 'eb_2')).toEqual([{ row: 'r2', expenseBillId: 'eb_1' }]);
	});
});

describe('what the card and the month page add up (DB1, DB2, MS1)', () => {
	it('counts matched rows, rows with a reason, open rows, and the difference from the bill', () => {
		const sums: ParcelSums = {
			rows: 9,
			plain: 4,
			paise: '50450',
			reasons: [
				{ reason: 'return_to_us', rows: 2, paise: '24000' },
				{ reason: 'other', rows: 1, paise: '-50' },
			],
		};
		const totals = { rows: 9, matched: 4, withReason: 3, repeated: 0, open: 2, rowsINR: 504.5, differenceINR: 4.5 };
		expect(billParcelTotals(sums, 500, 0)).toEqual(totals);
		expect(billParcelTotals(sums, 504.6, 3)).toEqual({ ...totals, matched: 1, repeated: 3, differenceINR: -0.1 });
		// Kept as one sum, or not matched yet: no rows and nothing to add up.
		expect(billParcelTotals(null, 2_840, 0)).toEqual({
			rows: 0,
			matched: 0,
			withReason: 0,
			repeated: 0,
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
