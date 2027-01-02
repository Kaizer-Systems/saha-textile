import type {
	PurchaseEntryLine,
	PurchaseEntryTotals,
	PurchaseReturn,
	PurchaseReturnLine,
} from '@saha-textile/contracts';

import { roundMoney } from '../pricing/money';
import { standsOnBill } from './kept-out-rules';
import { formatQuantity, fromPaise, roundUnitCost, type SoldBy, toPaise } from './money';
import { type PurchaseTaxType, shareByWeight } from './purchase-entry-math';

/**
 * Purchase returns and debit notes (r01–r04). A return always starts from a posted purchase
 * entry, so the cost that comes off is that entry's own cost; returning goods takes them out of
 * stock when the return is SENT, never when it is drafted. A short-supply claim moves no stock.
 */

export interface ReturnableFacts {
	entryLineId: string;
	/** Good pieces the entry took into stock. */
	accepted: number;
	/** Missing pieces on the goods check (short-supply claims draw from these). */
	missing: number;
	/** Already on returns that are sent or settled, plus other drafts. */
	returnedBefore: number;
	claimedShortBefore: number;
	onHand: number;
	held: number;
	reserved: number;
	/** What is left of this entry line's pieces, in every cost layer they are in, at the location the return is sent from. */
	layerRemaining: number;
	/**
	 * What of the line's pieces sits at other locations (brief "Locations, refunds and money from abroad" §1,
	 * 2026-12-07): a return can't send pieces that are elsewhere. Left out: none.
	 */
	layerElsewhere?: number;
	/**
	 * The place it would be sent from is under another GSTIN than the one the goods were bought under. The supplier's
	 * credit note is made out to the GSTIN on their bill, so the pieces go back to a location of that GSTIN first.
	 */
	otherGstin?: boolean;
	soldBy: SoldBy;
}

/** r02/r03: the most that can go back now, and why it is capped when it is. */
export function freeToReturn(
	facts: ReturnableFacts,
	kind: 'return_goods' | 'short_supply',
	/** `elsewhere`: the hold is at another location than the one the return is sent from. */
	hold: { quantity: number; elsewhere?: boolean } | null = null,
): { max: number; capReason: string | null } {
	if (kind === 'short_supply') {
		const max = Math.max(0, facts.missing - facts.claimedShortBefore);
		// Audit F-10: with nothing missing at the goods check, "already claimed" was wrong; say so plainly.
		const capReason =
			facts.missing === 0
				? 'No piece was missing at the goods check.'
				: 'Every missing piece is already claimed.';
		return { max, capReason: max === 0 ? capReason : null };
	}
	const fromEntry = Math.max(0, facts.accepted - facts.returnedBefore);
	const inLayer = Math.max(0, facts.layerRemaining);
	if (facts.otherGstin && inLayer > 0)
		return {
			max: 0,
			capReason:
				'This entry was bought under another GSTIN. Transfer the pieces to a location of that GSTIN, then return them from there.',
		};
	if (hold?.elsewhere)
		return { max: 0, capReason: 'These pieces are held at another location: send the return from there.' };
	if (hold) {
		const max = Math.min(fromEntry, inLayer, hold.quantity);
		return {
			max,
			capReason:
				max < hold.quantity ? 'Some held pieces came from another entry or have already been returned.' : null,
		};
	}
	const free = Math.max(0, facts.onHand - facts.held - facts.reserved);
	const max = Math.min(fromEntry, inLayer, free);
	const elsewhere = facts.layerElsewhere ?? 0;
	let capReason: string | null = null;
	if (max < Math.min(fromEntry, inLayer)) {
		const parts: string[] = [];
		if (facts.held > 0) parts.push(`${formatQuantity(facts.held, facts.soldBy)} held`);
		if (facts.reserved > 0)
			parts.push(`${formatQuantity(facts.reserved, facts.soldBy)} in paid orders waiting to ship`);
		// Audit 2 A-72: nothing held or in orders, so on hand itself is short: the pieces have sold.
		capReason = parts.length
			? `${formatQuantity(facts.onHand, facts.soldBy)} on hand, but ${parts.join(' and ')}: ${formatQuantity(max, facts.soldBy)} free to return.`
			: max > 0
				? `Only ${formatQuantity(max, facts.soldBy)} is still on hand here; the rest has sold.`
				: 'None is left on hand here; it has sold.';
	} else if (inLayer < fromEntry && elsewhere > 0) {
		capReason = `Only ${formatQuantity(inLayer, facts.soldBy)} from this entry is at this location; ${formatQuantity(elsewhere, facts.soldBy)} is at another.`;
	} else if (inLayer < fromEntry) {
		capReason = `Only ${formatQuantity(inLayer, facts.soldBy)} from this entry is still in stock; the rest has sold.`;
	}
	return { max, capReason };
}

/** A posted bill, as much of it as its returns are worked out from. */
export interface ReturnedBill {
	taxType: PurchaseTaxType;
	lines: readonly Pick<PurchaseEntryLine, 'lineId' | 'quantity' | 'taxableINR' | 'taxINR' | 'freightShareINR'>[];
	totals: Pick<PurchaseEntryTotals, 'cgstINR' | 'sgstINR' | 'igstINR'>;
}

/** A return of the bill, as much of it as says what it took. */
export type ReturnOfBill = Pick<PurchaseReturn, 'status' | 'writeOff' | 'cgstINR' | 'sgstINR'> & {
	id: string;
	lines: readonly Pick<PurchaseReturnLine, 'entryLineId' | 'quantity' | 'taxableINR' | 'taxINR'>[];
};

/**
 * What one stock unit of a bill's line was charged before GST, its share of the freight included: per piece, or per tenth
 * of a metre. It is the cost of the unit too, unless the GST can't be claimed: then the cost carries the GST as well.
 */
export function billedUnitValue(line: Pick<PurchaseEntryLine, 'quantity' | 'taxableINR' | 'freightShareINR'>): number {
	return roundUnitCost((toPaise(line.taxableINR) + toPaise(line.freightShareINR)) / 100 / line.quantity);
}

/** What the returns in force leave of a bill's line, in paise. */
interface BillLineLeft {
	line: ReturnedBill['lines'][number];
	pieces: number;
	value: number;
	tax: number;
}

const sumOf = (amounts: readonly number[]): number => amounts.reduce((sum, amount) => sum + amount, 0);

/**
 * A return's lines and totals, in the bill's own figures: the value before GST with the line's share of the freight, and
 * the GST the bill charged on both, each at its own rate. One rule whoever bought the goods: a company that can't claim
 * the GST gives the same paper back, and its books fold the GST into the cost (`billTotals`).
 *
 * What the returns in force took is off first (sent, settled or written off: `standsOnBill`; drafts and `but` are not).
 * Some pieces take an equal share of what is left for each piece left on the line, in every column, and the last ones
 * take all of it. So a line that goes back piece by piece gives back exactly what the bill charged, in any order, and a
 * return worked out again when it is sent never counts on a draft.
 */
export function computeReturnTotals(
	bill: ReturnedBill,
	picks: readonly { entryLineId: string; quantity: number }[],
	returned: readonly ReturnOfBill[] = [],
	but: string | null = null,
) {
	const before = returned.filter((doc) => standsOnBill(doc) && doc.id !== but);
	const heads = { cgst: toPaise(bill.totals.cgstINR), sgst: toPaise(bill.totals.sgstINR) };
	const billTax = heads.cgst + heads.sgst + toPaise(bill.totals.igstINR);
	const freightTax = billTax - sumOf(bill.lines.map((line) => toPaise(line.taxINR)));
	const freightTaxes = shareByWeight(
		Math.max(0, freightTax),
		bill.lines.map((line) => toPaise(line.taxableINR)),
	);
	const left = new Map(
		bill.lines.map((line, at) => {
			const taken = before.flatMap((doc) => doc.lines).filter((row) => row.entryLineId === line.lineId);
			const value = toPaise(line.taxableINR) + toPaise(line.freightShareINR);
			const tax = toPaise(line.taxINR) + (freightTaxes[at] as number);
			const row: BillLineLeft = {
				line,
				pieces: line.quantity - sumOf(taken.map(({ quantity }) => quantity)),
				value: Math.max(0, value - sumOf(taken.map(({ taxableINR }) => toPaise(taxableINR)))),
				tax: Math.max(0, tax - sumOf(taken.map(({ taxINR }) => toPaise(taxINR)))),
			};
			return [line.lineId, row] as const;
		}),
	);
	const computed = picks.map(({ entryLineId, quantity }) => {
		// Every pick is checked against the bill's lines before it is worked out.
		const row = left.get(entryLineId) as BillLineLeft;
		const part = (whole: number) => (quantity >= row.pieces ? whole : Math.round((whole * quantity) / row.pieces));
		const given = { value: part(row.value), tax: part(row.tax), unitCostINR: billedUnitValue(row.line) };
		row.pieces -= quantity;
		row.value -= given.value;
		row.tax -= given.tax;
		return given;
	});
	const taxable = sumOf(computed.map((line) => line.value));
	const tax = sumOf(computed.map((line) => line.tax));
	const cgst = bill.taxType === 'intra_state' ? centralPart(heads, before, tax) : 0;
	return {
		lines: computed.map((line) => ({
			taxableINR: fromPaise(line.value),
			taxINR: fromPaise(line.tax),
			totalINR: fromPaise(line.value + line.tax),
			unitCostINR: line.unitCostINR,
		})),
		taxableINR: fromPaise(taxable),
		cgstINR: fromPaise(cgst),
		sgstINR: fromPaise(bill.taxType === 'intra_state' ? tax - cgst : 0),
		igstINR: fromPaise(bill.taxType === 'inter_state' ? tax : 0),
		totalINR: fromPaise(taxable + tax),
	};
}

/**
 * A return with its figures by what is left of its bill now (`computeReturnTotals`), for the step that sends it or writes
 * it off: another return may have been sent, or cancelled, since its draft was made.
 */
export function returnByItsBill(
	doc: PurchaseReturn,
	bill: ReturnedBill,
	returned: readonly ReturnOfBill[],
): PurchaseReturn {
	const { lines, ...totals } = computeReturnTotals(bill, doc.lines, returned, doc.id);
	return { ...doc, ...totals, lines: doc.lines.map((line, at) => ({ ...line, ...lines[at] })) };
}

/**
 * How much of a return's GST is CGST, the rest being SGST. Half of a bill's GST is a paisa off when it is an odd number
 * of paise, so the halves follow the bill's own two: what stays on the bill keeps the bill's share of each, and the
 * return that takes the last of the GST takes what is left of both.
 */
function centralPart(
	bill: { cgst: number; sgst: number },
	before: readonly Pick<ReturnOfBill, 'cgstINR' | 'sgstINR'>[],
	tax: number,
): number {
	const cgst = Math.max(0, bill.cgst - sumOf(before.map((doc) => toPaise(doc.cgstINR))));
	const sgst = Math.max(0, bill.sgst - sumOf(before.map((doc) => toPaise(doc.sgstINR))));
	const stays = Math.max(0, cgst + sgst - tax);
	const keeps = stays ? Math.round((bill.cgst * stays) / (bill.cgst + bill.sgst)) : 0;
	return Math.min(tax, cgst, Math.max(0, tax - sgst, cgst - keeps));
}

/** A part settlement leaves the rest open on the supplier's statement (r04). */
export function settlementOpen(totalINR: number, settledINR: number): number {
	return Math.max(0, roundMoney(totalINR - settledINR));
}
