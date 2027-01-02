import type { KeptParcelRow, Shipment, TaxInvoice } from '@saha-textile/contracts';

import { chance } from './file-import-made-files';

/**
 * Delivery partners' lists made by chance, the parcels the shop knows, and what is to stand for each row, all told by whoever
 * makes them: for core's own test and for the one on a real database (`apps/api/test/parcel-lists-replica-set.test.ts`).
 */

export const DAY = '2026-12-18T06:00:00.000Z';
const shipment = (id: string, trackingNumber: string, shippedOn: string): Shipment => ({
	id,
	orderId: `ord_${id}`,
	number: `ST-${id}/P1`,
	lineIds: ['a'],
	pieces: [{ lineId: 'a', quantity: 1 }],
	mode: 'manual',
	provider: null,
	courierName: 'Delhivery',
	trackingNumber,
	trackingUrl: null,
	shippedOn,
	deliveredOn: null,
	pod: null,
	events: [],
	status: 'shipped',
	endedOn: null,
	corrections: [],
	extraDeliveryINR: 0,
	extraBilledBy: null,
	challans: [],
	createdBy: null,
	createdAt: DAY,
});
/** An invoice at 12 per cent, so a delivery charge of ₹112 is ₹100 before GST. */
const invoice = (shipmentId: string, shippingINR: number, status: TaxInvoice['status']): TaxInvoice => {
	const party = { name: 'Saha Textile', gstin: null, address: '', stateCode: '19' };
	const money = { taxableINR: 1_000, cgstINR: 60, sgstINR: 60, igstINR: 0, totalINR: 1_120 };
	return {
		id: `ti_${shipmentId}_${status}`,
		number: `TI/${shipmentId}`,
		date: '2026-12-18',
		gstRegistrationId: 'gst_wb',
		gstin: '19DBYPS6736R1ZZ',
		locationId: 'loc',
		orderId: `ord_${shipmentId}`,
		orderNumber: 'ST-1',
		shipmentId,
		seller: { ...party, gstin: '19DBYPS6736R1ZZ' },
		buyer: party,
		placeOfSupply: '19',
		interState: false,
		lines: [
			{
				...money,
				lineId: 'a',
				sku: 'S',
				title: 'Saree',
				hsn: '50072010',
				quantity: 1,
				unit: 'PCS',
				unitPriceINR: 1_120,
				ratePercent: 12,
			},
		],
		...money,
		shippingINR,
		extraDeliveryINR: 0,
		roundOffINR: 0,
		ratesPendingCa: false,
		billOfSupply: false,
		status,
		cancellation: null,
		voucherId: null,
		createdBy: null,
		createdAt: DAY,
	};
};

export const SHIPMENTS = [
	shipment('a', 'DL 100-01', '2026-12-01'),
	shipment('b', 'DL10002', '2026-12-02'),
	// The partner used a number a second time: the list means the parcel sent last, whichever comes first here.
	shipment('late', 'DL10003', '2026-12-09'),
	shipment('early', 'dl10003', '2026-12-03'),
	shipment('same-1', 'DL10004', '2026-12-04'),
	shipment('same-2', 'DL10004', '2026-12-04'),
];
export const INVOICES = [
	invoice('a', 112, 'issued'),
	invoice('a', 560, 'cancelled'),
	invoice('b', 0, 'issued'),
	invoice('late', 224, 'cancelled'),
];
/** What the shop knows of each number, written down by hand. */
export const KNOWN: Record<string, { id: string; sentOn: string; chargedPaise: number | null }> = {
	DL10001: { id: 'a', sentOn: '2026-12-01', chargedPaise: 10_000 },
	DL10002: { id: 'b', sentOn: '2026-12-02', chargedPaise: 0 },
	DL10003: { id: 'late', sentOn: '2026-12-09', chargedPaise: null },
	DL10004: { id: 'same-2', sentOn: '2026-12-04', chargedPaise: null },
};

/** One row as whoever made the list knows it. */
export interface Listed {
	tracking: string;
	key: string | null;
	paise: number | null;
	marks: readonly string[];
}

/** A list made by chance: numbers written in many ways, some of them twice, amounts that are none or go beyond the paisa. */
export function madeList(start: number, count: number): { bytes: Uint8Array; rows: Listed[] } {
	const next = chance(start);
	const one = <T>(of: readonly T[]) => of[next(of.length)] as T;
	let text = 'Order,AWB,Zone,Charge\n';
	const rows: Listed[] = [];
	for (let at = 0; at < count; at += 1) {
		if (next(9) === 0) text += '\n';
		const number = one([...Object.keys(KNOWN), 'DL99', 'RTO7', null]);
		const tracking = number ? one([number, `${number.slice(0, 2)}-${number.slice(2)}`, number.toLowerCase()]) : '';
		const paise = next(9) * 1_234 - 3_000;
		const plain = (Math.abs(paise) / 100).toFixed(2);
		const sign = paise < 0 ? '-' : '';
		const [amount, read, mark] = one<[string, number | null, string | null]>([
			[`${sign}${plain}`, paise, null],
			[paise < 0 ? `(${plain})` : `₹ ${plain}`, paise, null],
			[`${sign}${plain}04`, paise, 'amount_rounded'],
			['as agreed', null, 'amount_unreadable'],
			['', null, 'amount_missing'],
		]);
		const before = one(['', "'", '  ']);
		text += `ST-${at},${number ? before : ''}${tracking}${number ? one(['', ' ']) : ''},"A, B",${amount}\n`;
		const marks = [number ? [] : ['tracking_missing'], mark ? [mark] : []].flat();
		rows.push({ tracking, key: number, paise: read, marks });
	}
	return { bytes: new TextEncoder().encode(text), rows };
}

/** What is to stand for each row of a list, told from what its maker knows and the reasons given before. */
export function due(
	listId: string,
	rows: readonly Listed[],
	typed: ReadonlyMap<number, number>,
	before: readonly KeptParcelRow[],
	expenseBillId = 'eb_1',
) {
	return rows.map(({ tracking, key, paise }, at): KeptParcelRow => {
		const time = key === null ? 1 : rows.slice(0, at + 1).filter((row) => row.key === key).length;
		const known = key === null ? undefined : KNOWN[key];
		const given = before.filter((row) => key !== null && row.key === key && row.reason !== null);
		const reason = known ? given.find((row) => row.time === time && row.shipmentId === known.id) : given.at(-1);
		return {
			id: `${listId}:${at + 1}`,
			expenseBillId,
			listId,
			place: at + 1,
			key,
			time,
			trackingNumber: tracking,
			amountPaise: typed.get(at + 1) ?? paise,
			shipmentId: known?.id ?? null,
			orderId: known ? `ord_${known.id}` : null,
			parcelNumber: known ? `ST-${known.id}/P1` : null,
			sentOn: known?.sentOn ?? null,
			chargedPaise: known?.chargedPaise ?? null,
			reason: reason?.reason ?? null,
			note: reason?.note ?? null,
			matchedBy: known ? 'tracking' : null,
		};
	});
}
