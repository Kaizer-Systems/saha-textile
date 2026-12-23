import { dayMonth, whyText } from './gift-card-words';

import type { CreditNoteRefundSplit, GiftCardRefundLot } from '@saha-textile/contracts';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** One row of a refund's "Paid by · Paid · Back · Goes to" table. */
export interface RefundSplitRow {
	by: string;
	paidINR: number;
	backINR: number;
	to: string;
	/** A gift card lot's "usable until 5 Apr 2027", in bold after `to`. */
	until: string;
	/** Why that date, under it. */
	why: string;
}

/** The table and its last line: each way of paying gets back the share it paid. */
export interface RefundSplitView {
	rows: RefundSplitRow[];
	share: string;
}

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * "usable until 5 Apr 2027"; B10-PROMO (owner, 22 Dec 2026): a promotional share goes back to its card as promotional
 * balance, usable until the promotion's own date, and says so.
 */
export function untilWords(lot: Pick<GiftCardRefundLot, 'until' | 'why'>, t: Translate): string {
	const date = dayMonth(lot.until, true);
	return lot.why.rule === 'promotional' ? t('gc_split_until_promo', { date }) : t('gc_split_until', { date });
}

/**
 * A credit note's refund, split by how its order was paid (brief "Gift cards" A3, approved 7 Dec 2026): each gift card's
 * share comes back as a dated lot, the rest goes where the choice below sends it, the wallet's share to the wallet. Null
 * when no gift card paid: the popup stays as it was.
 */
export function refundSplitView(
	split: CreditNoteRefundSplit | null,
	restTo: string,
	t: Translate,
	money: (value: number) => string,
): RefundSplitView | null {
	if (!split?.giftCardINR || !split.paidINR) return null;
	const rows: RefundSplitRow[] = (split.giftCardLots ?? []).map((lot) => ({
		by: t('gc_split_by_card', { last4: lot.last4 }),
		paidINR: lot.paidINR,
		backINR: lot.backINR,
		to: t('gc_split_to_card'),
		until: untilWords(lot, t),
		why: whyText(lot.why, t),
	}));
	// Older servers leave the payments out (the contract's default fills them only when parsed).
	const method = (split.paidFrom ?? [])[0]?.method ?? 'gateway';
	if (split.paidINR.rest > 0)
		rows.push({
			by: t(`ord_method_${method}`),
			paidINR: split.paidINR.rest,
			backINR: split.restINR,
			to: restTo,
			until: '',
			why: '',
		});
	if (split.paidINR.wallet > 0)
		rows.push({
			by: t('ord_method_wallet'),
			paidINR: split.paidINR.wallet,
			backINR: round(split.walletINR + split.markupINR),
			to: t('rf_how_wallet'),
			until: '',
			why: '',
		});
	const paid = round(split.paidINR.giftCard + split.paidINR.wallet + split.paidINR.rest);
	const back = round(split.giftCardINR + split.walletINR + split.restINR);
	const percent = paid > 0 ? Math.round((back / paid) * 100) : 0;
	return { rows, share: t('gc_split_share', { back: money(back), paid: money(paid), percent }) };
}

/** All of the refund goes back to gift cards: nothing to choose. */
export const giftCardOnly = (split: CreditNoteRefundSplit | null): boolean =>
	!!split?.giftCardINR && split.walletINR === 0 && split.restINR === 0;

/** One card's share of a Cancel and refund, as the gift card choice's help line says it. */
export interface GiftCardBackLine {
	last4: string;
	/** What that card paid of the order. */
	paidINR: number;
	amountINR: number;
	/** "usable until 5 Apr 2027". */
	until: string;
	/** Why that date. */
	why: string;
}

/**
 * The gift card share of a Cancel and refund (brief "Gift cards" A3, approved 7 Dec 2026): `shareINR` over the lots the
 * server says it comes back as, spread as the server spreads it (the latest expiry first, each up to what it can take),
 * each with its new date and why. Cancelling pieces gives back a part, so fewer lots may take it.
 */
export function giftCardBackLines(
	lots: readonly GiftCardRefundLot[],
	shareINR: number,
	t: Translate,
): GiftCardBackLine[] {
	let left = Math.round(shareINR * 100);
	const lines: GiftCardBackLine[] = [];
	for (const lot of lots) {
		const take = Math.min(left, Math.round(lot.backINR * 100));
		if (take <= 0) break;
		left -= take;
		lines.push({
			last4: lot.last4,
			paidINR: lot.paidINR,
			amountINR: take / 100,
			until: untilWords(lot, t),
			why: whyText(lot.why, t),
		});
	}
	return lines;
}
