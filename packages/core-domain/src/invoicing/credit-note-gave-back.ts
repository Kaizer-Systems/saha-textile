import type { CreditNoteBackWay, CreditNoteGaveBack, CreditNoteRefund } from '@saha-textile/contracts';

import { fromPaise, toPaise } from '../purchasing/money';

/**
 * What a credit note's refund really gave back (`CreditNoteRefund.gaveBack`). A note first lowers what its order owes,
 * so its refund may give back less than its total, or nothing. Every reader of the money counts these amounts, never
 * the note's total.
 */

type Refund = Pick<CreditNoteRefund, 'status' | 'gaveBack' | 'setOffINR'>;

/**
 * What the refund gave back so far, by way; null when it is settled and does not say (saved before the amount was kept,
 * and its documents do not prove it). A refund still due has given back nothing but a part set off.
 */
export function noteGaveBack(refund: Refund | null | undefined): readonly CreditNoteGaveBack[] | null {
	if (!refund) return [];
	if (refund.gaveBack) return refund.gaveBack;
	if (refund.status !== 'due') return null;
	return refund.setOffINR ? [{ way: 'set_off', amountINR: refund.setOffINR }] : [];
}

/** The rupees in a list of ways, or only those by the ways named. */
export function gaveBackINR(back: readonly CreditNoteGaveBack[], ways?: readonly CreditNoteBackWay[]): number {
	return fromPaise(
		back.filter((one) => !ways || ways.includes(one.way)).reduce((sum, one) => sum + toPaise(one.amountINR), 0),
	);
}

/** What went back before with what goes back now: each way once, a way with nothing left out. */
export function gaveBackWith(
	before: readonly CreditNoteGaveBack[],
	now: readonly { way: CreditNoteBackWay; amountINR: number }[],
): CreditNoteGaveBack[] {
	const byWay = new Map<CreditNoteBackWay, number>();
	for (const one of [...before, ...now]) byWay.set(one.way, (byWay.get(one.way) ?? 0) + toPaise(one.amountINR));
	return [...byWay].filter(([, paise]) => paise > 0).map(([way, paise]) => ({ way, amountINR: fromPaise(paise) }));
}

/** What is left of a note's total to give back: the order money rule still says how much of it may go back now. */
export function noteLeftINR(note: { totalINR: number; refund: Refund | null | undefined }): number {
	const back = noteGaveBack(note.refund);
	return back ? fromPaise(Math.max(0, toPaise(note.totalINR) - toPaise(gaveBackINR(back)))) : 0;
}

/**
 * What a settled refund moved, for its undo, its words and its entries: what it says it gave back, or the note's total
 * when it does not say (a refund saved before the amount was kept, read as it always was).
 */
export function noteMovedINR(note: { totalINR: number; refund: Refund | null | undefined }): number {
	const back = noteGaveBack(note.refund);
	return back ? gaveBackINR(back) : note.totalINR;
}

/** One entry of a refund as the books took it: the kind of document that posted it, and the rupees it took from Customers. */
export interface RefundEntry {
	source: string;
	fromCustomersINR: number;
}

/**
 * What a settled refund saved before the amount was kept really gave back, read from its own entries: the refund's,
 * each payment's part, the wallet's share and the gift cards' share each took their own rupees from the buyer's
 * balance, and a part set off is written on the refund. Null when an entry it names is missing, or when it names none
 * (kept on an account): its documents do not prove the amount.
 */
export function gaveBackFromEntries(
	refund: CreditNoteRefund,
	entryOf: (voucherId: string) => RefundEntry | null,
): CreditNoteGaveBack[] | null {
	const parts = refund.parts ?? [];
	const shares: { way: CreditNoteBackWay; voucherId: string | null }[] = [
		...parts.map((part) => ({ way: part.how, voucherId: part.voucherId })),
		...(refund.wallet ? [{ way: 'wallet' as const, voucherId: refund.wallet.voucherId }] : []),
		...(refund.giftCard ? [{ way: 'gift_card' as const, voucherId: refund.giftCard.voucherId }] : []),
	];
	// Gone one way, or one way beside the wallet's and the gift cards' shares: the refund names that entry itself.
	const oneWay = refund.method !== null && refund.method !== 'set_off' && refund.method !== 'gift_card';
	if (!parts.length && oneWay) shares.push({ way: refund.method as CreditNoteBackWay, voucherId: refund.voucherId });
	if (!shares.length && !refund.setOffINR) return null;
	const back: { way: CreditNoteBackWay; amountINR: number }[] = refund.setOffINR
		? [{ way: 'set_off', amountINR: refund.setOffINR }]
		: [];
	for (const share of shares) {
		const entry = share.voucherId ? entryOf(share.voucherId) : null;
		if (!entry) return null;
		// Money a lost dispute took reads "paid in PayPal" on the refund; its entry says it was the dispute.
		const way = entry.source === 'paymentDispute' ? 'dispute' : share.way;
		back.push({ way, amountINR: entry.fromCustomersINR });
	}
	return gaveBackWith([], back);
}

/**
 * The same for a note kept on a business buyer's own account, which posts no entry of its own: nothing moved there when
 * nobody ever paid on the order, and all of the note when it is the order's only note and the money received before it
 * covered the order's tax invoices. Null in between: the documents do not say which part was the buyer's money.
 */
export function keptOnAccountFrom(input: {
	noteTotalINR: number;
	onlyNote: boolean;
	invoicedINR: number;
	receivedBeforeINR: number;
	receivedEverINR: number;
}): CreditNoteGaveBack[] | null {
	if (toPaise(input.receivedEverINR) === 0) return [];
	const covered = input.invoicedINR > 0 && toPaise(input.receivedBeforeINR) >= toPaise(input.invoicedINR);
	return input.onlyNote && covered ? [{ way: 'account', amountINR: input.noteTotalINR }] : null;
}
