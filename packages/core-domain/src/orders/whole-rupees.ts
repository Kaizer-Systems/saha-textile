import { fromPaise, toPaise } from '../purchasing/money';

/**
 * The owner's whole-rupee rule (19 Dec 2026; Order to Invoice brief, pictures 25 to 28, approved 22 Dec 2026): what we
 * ask a buyer to pay on our own papers (an order's total, a tax invoice, a payment link, what goes to a gateway) is a
 * whole rupee. Under 50 paise goes down, 50 paise and over goes up, and the paise are shown as a "Round off" row and
 * posted to the Rounding off ledger. Bills that come from outside are never rounded (contracts `EnteredINR`).
 *
 * Pure, in whole paise. This is the only place the rounding is written: the order money rule, the checkouts, the
 * counter, the tax invoice and the credit note all call it.
 */

/** Paise to the nearest whole rupee, half up (a negative amount like its positive: −50 paise goes to −₹1). */
export function wholeRupeePaise(paise: number): number {
	const whole = Math.floor((Math.abs(paise) + 50) / 100) * 100;
	return paise < 0 ? -whole : whole;
}

/** An exact amount as a buyer is asked for it: the whole-rupee total, and the round off that takes it there. */
export function wholeRupees(exactINR: number): { totalINR: number; roundOffINR: number } {
	const exact = toPaise(exactINR);
	const total = wholeRupeePaise(exact);
	return { totalINR: fromPaise(total), roundOffINR: fromPaise(total - exact) };
}

/** A balance (a wallet, a gift card) pays whole rupees: its paise stay where they are. */
export function wholeRupeesDown(paise: number): number {
	return Math.floor(Math.max(0, paise) / 100) * 100;
}

/**
 * What a balance held for the buyer (their wallet, money held on another order) takes off an amount due: all of it
 * when the balance covers it, else the balance's whole rupees, so what is left for a gateway is a whole rupee too.
 */
export function balanceTake(balanceINR: number, dueINR: number): number {
	const balance = Math.max(0, toPaise(balanceINR));
	const due = Math.max(0, toPaise(dueINR));
	return fromPaise(balance >= due ? due : wholeRupeesDown(balance));
}

/** What the papers issued before one add up to: the exact amounts on them, and the whole rupees they state. */
export interface PapersBefore {
	exactPaise: number;
	totalPaise: number;
}

/**
 * The total of one of several papers that must add up to the whole-rupee figure of the whole (an order's tax
 * invoices, one from each place it leaves from): the running total is rounded, never each paper alone. The paper comes
 * to the whole rupees of everything up to and with it, less what the papers before it state.
 *
 * So after every paper the papers state exactly the whole-rupee figure of what they bill, however many there are, and
 * each one's round off is under a rupee either way: the running total is never more than 50 paise from its whole
 * rupee, before the paper or after it. No paper needs to know whether it is the last. Papers before it that were each
 * rounded alone are taken at what they really state, and this one puts the sum right.
 */
export function runningTotalPaise(exactPaise: number, before: PapersBefore): number {
	return Math.max(0, wholeRupeePaise(before.exactPaise + exactPaise) - before.totalPaise);
}

/** How far a paper's total may be moved from its own rounding to close an invoice to the rupee. */
const CLOSING_REACH_PAISE = 100;

/**
 * The total of a paper that closes something to the rupee (a credit note that takes all its invoice has left):
 * `targetPaise` when that is within one rupee of the paper's own rounding, else its own rounding. The reach keeps a
 * paper from ever being moved by more than a rupee, whatever else is wrong with the figures it is given. A tax
 * invoice's round off is under ₹1 (`runningTotalPaise`), so its own total is always within reach.
 */
export function closingTotalPaise(exactPaise: number, targetPaise: number | null): number {
	const own = wholeRupeePaise(exactPaise);
	if (targetPaise === null || targetPaise <= 0 || targetPaise % 100 !== 0) return own;
	return Math.abs(targetPaise - own) <= CLOSING_REACH_PAISE ? targetPaise : own;
}
