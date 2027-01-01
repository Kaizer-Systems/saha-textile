/**
 * Split-charge brief DB1 (approved 30 Nov): which columns of a delivery partner's list hold the tracking number and the
 * amount. They are picked once per partner and remembered; until then they are guessed from the headings.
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
