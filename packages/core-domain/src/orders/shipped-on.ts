import type { Shipment, TaxInvoice } from '@saha-textile/contracts';

import { roundMoney } from '../pricing/money';

/**
 * The day a parcel left, as staff type it (OS-16, audit verdict 23 Dec 2026; lead's decision). It is the parcel's own
 * fact: never before the day the order was made, never after today in India. A day earlier than the parcel's tax
 * invoice is accepted (the invoice may have been made after the courier took the parcel) and listed for the
 * accountant; it never dates, or back-dates, a tax invoice or a supplementary invoice, which carry the day they are made.
 * India days, as `YYYY-MM-DD`, compare as text.
 */
export type ShippedOnProblem = 'before_order' | 'after_today';

export function shippedOnProblem(input: {
	shippedOn: string;
	orderDay: string | null;
	today: string;
}): ShippedOnProblem | null {
	if (input.shippedOn > input.today) return 'after_today';
	if (input.orderDay && input.shippedOn < input.orderDay) return 'before_order';
	return null;
}

/**
 * A parcel that left before the invoice its pieces are on was made: accepted, and listed for the accountant with those
 * invoices, their days and the GST of the parcel's own lines on them. Null for a parcel whose invoice came first.
 */
export function leftBeforeInvoice(
	parcel: Pick<Shipment, 'shippedOn' | 'lineIds'>,
	invoices: readonly Pick<TaxInvoice, 'number' | 'date' | 'lines'>[],
): { invoices: string; later: { number: string; date: string }[]; taxINR: number } | null {
	const later = invoices
		.map(({ number, date, lines }) => ({
			number,
			date,
			lines: lines.filter(({ lineId }) => parcel.lineIds.includes(lineId)),
		}))
		.filter(({ date, lines }) => lines.length > 0 && date > parcel.shippedOn);
	if (!later.length) return null;
	return {
		invoices: later.map(({ number, date }) => `${number} (${date})`).join(', '),
		later: later.map(({ number, date }) => ({ number, date })),
		taxINR: roundMoney(
			later
				.flatMap(({ lines }) => lines)
				.reduce((sum, { cgstINR, sgstINR, igstINR }) => sum + cgstINR + sgstINR + igstINR, 0),
		),
	};
}
