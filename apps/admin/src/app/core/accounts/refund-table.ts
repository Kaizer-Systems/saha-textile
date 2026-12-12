import { giftCardBackLines } from '@core/gift-cards/refund-split-rows';

import { giftCardBound, rupeeChosen, walletBound } from './refund-choice';

import type { GiftCardRefundLot, OrderPayment } from '@saha-textile/contracts';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * One row of a refund's "Paid by · Paid · Back · Goes to" table: a gift card (back to the card, dated with why), the
 * rupee money (where it goes is chosen in its own cell) or the customer's wallet (a PayPal payment or the wallet's share).
 */
export interface RefundTableRow {
	kind: 'card' | 'rupee' | 'wallet';
	by: string;
	paidINR: number;
	backINR: number;
	/** A gift card's "usable until 5 Apr 2027"; empty when not known yet. */
	until: string;
	/** Why that date. */
	why: string;
}

/** The table and its last line: each way of paying gets back the share it paid. */
export interface RefundTable {
	rows: RefundTableRow[];
	share: string;
}

const paise = (rupees: number): number => Math.round(rupees * 100);
const sumINR = (list: readonly number[]): number => list.reduce((sum, value) => sum + paise(value), 0) / 100;

/**
 * What goes back of each payment: all of it, or its share of `partINR` as the order was paid (pieces, a return), less
 * what a set-off takes first, payment by payment in order, as the server does (W24).
 */
export function paymentBacks<T extends Pick<OrderPayment, 'amountINR'>>(
	payments: readonly T[],
	partINR: number | null,
	offINR: number,
): (T & { backINR: number })[] {
	const all = payments.reduce((sum, p) => sum + paise(p.amountINR), 0);
	let off = paise(offINR);
	return payments.map((p) => {
		const share =
			partINR === null || all === 0
				? paise(p.amountINR)
				: Math.round((paise(partINR) * paise(p.amountINR)) / all);
		const taken = Math.min(share, off);
		off -= taken;
		return { ...p, backINR: (share - taken) / 100 };
	});
}

/**
 * Owner, 12 Dec 2026 (option B, the table of brief "Gift cards" A3, picture gc-a3-refund.png): a refund split the way the
 * order was paid, one row per way. Each gift card's share comes back to its card (with its new date and why when the
 * server has said, else one row for the payment); the rupee money is one row whose cell holds the choice; PayPal money and
 * the wallet's own share go to the customer's wallet, a PayPal mark-up on top when it goes back. Null without money paid.
 */
export function refundTableOf(input: {
	payments: readonly OrderPayment[];
	partINR: number | null;
	offINR: number;
	lots: Readonly<Record<string, readonly GiftCardRefundLot[]>> | undefined;
	markup: { percent: number; ours: boolean };
	t: Translate;
	money: (value: number) => string;
}): RefundTable | null {
	const { t } = input;
	const paid = input.payments.filter((p) => p.amountINR > 0);
	if (!paid.length) return null;
	const payments = paymentBacks(paid, input.partINR, input.offINR);
	const back = (list: readonly { backINR: number }[]) => sumINR(list.map((p) => p.backINR));
	const rows: RefundTableRow[] = [];
	for (const p of payments.filter(giftCardBound)) {
		const lines = giftCardBackLines(input.lots?.[p.id] ?? [], back([p]), t);
		// No dates from the server (Start a return: they are set when the credit note is refunded): one row, named by the
		// cards it drew from when the payment says.
		const cards = [...new Set((p.giftCardDraws ?? []).map((draw) => draw.last4))].join(', ');
		if (!lines.length)
			rows.push({
				kind: 'card',
				by: cards ? t('gc_split_by_card', { last4: cards }) : t('ord_method_giftCard'),
				paidINR: p.amountINR,
				backINR: back([p]),
				until: '',
				why: '',
			});
		for (const line of lines)
			rows.push({
				kind: 'card',
				by: t('gc_split_by_card', { last4: line.last4 }),
				paidINR: line.paidINR,
				backINR: line.amountINR,
				until: line.until,
				why: line.why,
			});
	}
	const rupee = payments.filter(rupeeChosen);
	const [first] = rupee;
	if (first)
		rows.push({
			kind: 'rupee',
			by: t(`ord_method_${first.method}`),
			paidINR: sumINR(rupee.map((p) => p.amountINR)),
			backINR: back(rupee),
			until: '',
			why: '',
		});
	const wallet = payments.filter(walletBound);
	if (wallet.length) {
		const paypal = wallet.filter((p) => p.method === 'gateway');
		const markupINR = input.markup.ours ? Math.round(back(paypal) * input.markup.percent) / 100 : 0;
		rows.push({
			kind: 'wallet',
			by: t(paypal.length ? 'ord_gateway_paypal' : 'ord_method_wallet'),
			paidINR: sumINR(wallet.map((p) => p.amountINR)),
			backINR: sumINR([back(wallet), markupINR]),
			until: '',
			why: '',
		});
	}
	const paidINR = sumINR(payments.map((p) => p.amountINR));
	const returned = sumINR(rows.map((row) => row.backINR));
	const percent = Math.round((returned / paidINR) * 100);
	return { rows, share: t('gc_split_share', { back: input.money(returned), paid: input.money(paidINR), percent }) };
}
