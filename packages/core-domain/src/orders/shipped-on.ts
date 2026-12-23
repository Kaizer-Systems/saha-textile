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

/** The parcel's invoices dated after the day it is said to have left: accepted, and listed for the accountant. */
export function invoicesAfterShippedOn<T extends { date: string }>(shippedOn: string, invoices: readonly T[]): T[] {
	return invoices.filter((invoice) => invoice.date > shippedOn);
}
