import type { ParcelChallan, ParcelChallanRow, Shipment } from '@saha-textile/contracts';
import { documentQuantityText } from '@saha-textile/core-domain';

import { longDate } from '../purchasing/purchase-order-document';
import type { DocumentData } from './document-data';
import { money } from './record-prints';

const paise = (inr: number): number => Math.round(inr * 100);

/**
 * The tax rows of a challan's totals: CGST and SGST at half each rate (IGST at the rate to another State), one pair per
 * rate its rows carry, as the invoice charged them; a rate that charged nothing (an export under a LUT) prints none.
 */
function taxRows(challan: ParcelChallan): { label: string; value: string }[] {
	if (challan.billOfSupply) return [];
	const rates = [...new Set(challan.rows.map((row) => row.ratePercent))].sort((a, b) => a - b);
	const sum = (rows: readonly ParcelChallanRow[], pick: 'cgstINR' | 'sgstINR' | 'igstINR') =>
		rows.reduce((total, row) => total + paise(row[pick]), 0);
	return rates.flatMap((rate) => {
		const at = challan.rows.filter((row) => row.ratePercent === rate);
		const pairs: [string, number][] = challan.interState
			? [[`IGST ${rate}%`, sum(at, 'igstINR')]]
			: [
					[`CGST ${rate / 2}%`, sum(at, 'cgstINR')],
					[`SGST ${rate / 2}%`, sum(at, 'sgstINR')],
				];
		return pairs.filter(([, value]) => value > 0).map(([label, value]) => ({ label, value: money(value / 100) }));
	});
}

/**
 * A parcel's delivery challan as its print reads it (Order to Invoice brief, picture 23, approved 2026-12-22), on the
 * delivery challan's saved format: the place it left from heads it (the caller's seller lines), Purpose names the tax
 * invoice it is part of and "parcel n of N", Transport the courier and AWB, and the totals this parcel's share of the
 * invoice. The invoice's delivery charge, on its first parcel's challan, prints as the invoice prints it.
 */
export function deliveryChallanData(
	shipment: Pick<Shipment, 'createdAt'>,
	challan: ParcelChallan,
	seller: DocumentData['seller'],
): DocumentData {
	const date = longDate(challan.date);
	const delivery = challan.rows.find((row) => row.kind === 'delivery');
	return {
		doc: 'deliveryChallan',
		title: 'Delivery challan',
		number: challan.number,
		date,
		seller,
		issuedAt: shipment.createdAt,
		values: {
			challanNo: challan.number,
			date,
			purpose: `Part of tax invoice ${challan.invoiceNumber} · parcel ${challan.parcelNo} of ${challan.parcelsOf}`,
			transport: [challan.courierName, challan.trackingNumber].filter(Boolean).join(' · '),
		},
		parties: { consignee: { heading: 'Sent to', lines: challan.sentTo } },
		rows: challan.rows
			.filter((row) => row.kind === 'goods')
			.map((row, at) => ({
				kind: 'line' as const,
				depth: 0 as const,
				cells: {
					index: String(at + 1),
					item: row.title,
					hsn: row.hsn,
					qty: documentQuantityText(row),
					value: money(row.totalINR),
				},
				sku: row.sku,
			})),
		totals: {
			totals: [
				{ label: 'Taxable value', value: money(challan.taxableINR) },
				...taxRows(challan),
				...(delivery ? [{ label: 'Delivery (incl. GST)', value: money(delivery.totalINR) }] : []),
				{ label: 'This parcel’s share of the invoice', value: money(challan.totalINR) },
			],
		},
		signatures: {},
	};
}
