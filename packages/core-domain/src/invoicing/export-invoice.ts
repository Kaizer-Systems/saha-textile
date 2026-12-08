import type { GstLut, InvoiceExport, OrderCurrencyRecord } from '@saha-textile/contracts';

/**
 * Export invoices (locations and money brief §6, decision 7, approved 7 Dec 2026). Pure. Made only while export is on,
 * for goods going abroad (place of supply 96):
 * - under the GSTIN's LUT in force on the invoice day the supply is zero-rated, without IGST; with none it pays IGST,
 *   claimed back later;
 * - the invoice is endorsed as Rule 46 asks;
 * - it shows the order's currency and its rate in rupees; the rupee value is what goes to the returns.
 */

/** The LUT that covers a day: furnished for the year, in force until its last day. */
export function lutInForce(lut: GstLut | null | undefined, day: string): GstLut | null {
	return lut && lut.validTill >= day ? lut : null;
}

/**
 * The order's currency on the invoice, with rupees per unit: as the order kept it, else worked out from its multiplier;
 * rupees carry no rate.
 */
export function invoiceCurrency(
	currency: string,
	record:
		| (Pick<OrderCurrencyRecord, 'code' | 'rateFromINR'> & Partial<Pick<OrderCurrencyRecord, 'inrPerUnit'>>)
		| null
		| undefined,
): { currency: string; rateINR: number | null } {
	const code = record?.code ?? currency;
	if (code === 'INR' || !record) return { currency: code, rateINR: null };
	return { currency: code, rateINR: record.inrPerUnit ?? Math.round(10_000 / record.rateFromINR) / 10_000 };
}

/** An export invoice's details on the day it is issued. */
export function exportDetails(input: {
	lut: GstLut | null | undefined;
	day: string;
	currency: string;
	currencyRecord?: Parameters<typeof invoiceCurrency>[1];
}): InvoiceExport {
	const lut = lutInForce(input.lut, input.day);
	return {
		basis: lut ? 'lut' : 'igst',
		lut,
		...invoiceCurrency(input.currency, input.currencyRecord),
	};
}

/** The endorsement Rule 46 asks of an export invoice, as it prints. */
export function exportEndorsement(details: Pick<InvoiceExport, 'basis' | 'lut'>): string {
	if (details.basis === 'igst') return 'Supply meant for export with payment of IGST.';
	return `Supply meant for export under LUT without payment of IGST${details.lut ? ` (LUT ARN ${details.lut.arn})` : ''}.`;
}
