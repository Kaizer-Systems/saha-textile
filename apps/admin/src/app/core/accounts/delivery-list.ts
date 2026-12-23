/**
 * Split-charge brief DB1 (approved 30 Nov): a delivery partner's list, read in the browser as other imports are (a CSV;
 * Excel saved as CSV first). Its tracking-number and amount columns are picked once per partner and remembered; until
 * then they are guessed from the headings.
 */

export interface DeliveryListColumnPick {
	tracking: number | null;
	amount: number | null;
}

const TRACKING = /awb|tracking|waybill|consignment|docket|shipment|cn.?no/i;
const AMOUNT = /freight|amount|charge|total|cost|value|rate/i;

/** The columns to use: the partner's remembered headings when the file has them, else a guess from the headings. */
export function pickDeliveryColumns(
	heading: readonly string[],
	remembered: { tracking: string; amount: string } | null,
): DeliveryListColumnPick {
	const exact = (name: string | undefined) => {
		const at = heading.findIndex((cell) => cell.trim().toLowerCase() === name?.trim().toLowerCase());
		return at >= 0 ? at : null;
	};
	const guess = (pattern: RegExp, not: number | null) => {
		const at = heading.findIndex((cell, index) => index !== not && pattern.test(cell));
		return at >= 0 ? at : null;
	};
	const tracking = exact(remembered?.tracking) ?? guess(TRACKING, null);
	return { tracking, amount: exact(remembered?.amount) ?? guess(AMOUNT, tracking) };
}

/** "₹1,234.50", "1234.5" or "Rs 1,234" as rupees; null when it isn't a number. */
export function listAmount(cell: string): number | null {
	const text = cell.replace(/₹|rs\.?|inr|,|\s/gi, '');
	if (!text) return null;
	const value = Number(text);
	return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : null;
}

/** The list's rows under its heading row: each with a tracking number and an amount; the row numbers it had to skip. */
export function readDeliveryList(
	table: readonly (readonly string[])[],
	columns: DeliveryListColumnPick,
): { rows: { trackingNumber: string; amountINR: number }[]; skipped: number[] } {
	const rows: { trackingNumber: string; amountINR: number }[] = [];
	const skipped: number[] = [];
	if (columns.tracking === null || columns.amount === null) return { rows, skipped };
	for (const [index, cells] of table.slice(1).entries()) {
		const trackingNumber = (cells[columns.tracking] ?? '').replace(/^'/, '').trim();
		const amountINR = listAmount(cells[columns.amount] ?? '');
		if (trackingNumber && amountINR !== null) rows.push({ trackingNumber, amountINR });
		// Row numbers as a spreadsheet shows them: the heading is row 1.
		else skipped.push(index + 2);
	}
	return { rows, skipped };
}
