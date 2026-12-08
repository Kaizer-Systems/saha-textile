import { dayMonth, whyText } from './gift-card-words';

import type { CreditNoteRefundSplit } from '@saha-textile/contracts';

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
		until: t('gc_split_until', { date: dayMonth(lot.until, true) }),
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
