import { dayMonth, whyText } from '@core/gift-cards/gift-card-words';
import { giftCardBackLines, untilWords } from '@core/gift-cards/refund-split-rows';

import {
	giftCardBound,
	originalChoice,
	ownChoice,
	type OwnWay,
	ownWayOf,
	paidFromOf,
	type RefundRowChoice,
	rupeeChosen,
	wayWrite,
} from './refund-choice';

import type {
	CreditNoteRefundSplit,
	GiftCardDraw,
	GiftCardRefundLot,
	OrderPayment,
	PaymentMethod,
	RefundWay,
} from '@saha-textile/contracts';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * One row of a refund's "Paid by · Paid · Back · Goes to" table (brief "Refunds, fees and draft entries" §1, pictures
 * a1–a6): a gift card (back to the card, dated with why), one rupee payment (back its own way, "Change" offering the
 * others), the customer's wallet (the wallet's own share) or PayPal money (to the wallet, with its rate and mark-up).
 */
export interface RefundTableRow {
	kind: 'card' | 'rupee' | 'wallet' | 'paypal';
	/** The payment a rupee row's choice is kept under; empty for the others. */
	paymentId: string;
	by: string;
	/** Under "Paid by": "card machine", "to our account"; empty when none. */
	sub: string;
	paidINR: number;
	backINR: number;
	/** A gift card's "usable until 5 Apr 2027"; empty when not known yet. */
	until: string;
	/** Why that date. */
	why: string;
	/** A rupee row's own way back; null for the others. */
	own: OwnWay | null;
	/** What the cell says: a rupee row's own way, or where a wallet or PayPal row's money goes. */
	label: string;
	/** The line under it while closed. */
	help: string;
	/** The line under its own way once "Change" is open. */
	openHelp: string;
	/** More small lines under a PayPal row: never through PayPal, its rupee value, its mark-up. */
	notes: string[];
	/**
	 * Round 10, B10-PROMO (owner, 22 Dec 2026): a gift card share that does not go back, and the cards it was on:
	 * promotional money whose promotion has ended, which can come back as no usable balance. Its row gives back nothing.
	 * Null on every other row.
	 */
	kept: { amountINR: number; cards: string } | null;
	/**
	 * B10-PROMO screens (proposal, 23 Dec 2026): the order's promotional gift card money, taken off at checkout as its
	 * discount (never a payment), going back to its card as promotional balance; no refund voucher carries it. Its card
	 * and the promotion's own date; null on every other row.
	 */
	promo: { last4: string; until: string } | null;
}

/** The table and its last line: each way of paying gets back the share it paid. */
export interface RefundTable {
	rows: RefundTableRow[];
	share: string;
}

const paise = (rupees: number): number => Math.round(rupees * 100);

/** A rupee row's choice: the one picked in its cell, else its own way. */
export const rowChoice = (
	row: Pick<RefundTableRow, 'paymentId' | 'own'>,
	choices: Readonly<Record<string, RefundRowChoice>>,
): RefundRowChoice => choices[row.paymentId] ?? ownChoice(row.own as OwnWay);

/** Each rupee row with its instruction as it stands (null while not ready), for Save and for "What this changes". */
export function tableWays(
	table: RefundTable | null,
	choices: Readonly<Record<string, RefundRowChoice>>,
	ledgers: { cash: readonly { id: string }[]; bank: readonly { id: string }[] },
): { row: RefundTableRow; choice: RefundRowChoice; way: RefundWay | null }[] {
	return (table?.rows ?? [])
		.filter((row) => row.kind === 'rupee')
		.map((row) => {
			const choice = rowChoice(row, choices);
			return { row, choice, way: wayWrite(choice, ledgers) };
		});
}
const sumINR = (list: readonly number[]): number => list.reduce((sum, value) => sum + paise(value), 0) / 100;

/** A row with nothing to choose and nothing under it yet. */
const row = (patch: Partial<RefundTableRow> & Pick<RefundTableRow, 'kind' | 'by' | 'paidINR' | 'backINR'>) => ({
	paymentId: '',
	sub: '',
	until: '',
	why: '',
	own: null,
	label: '',
	help: '',
	openHelp: '',
	notes: [],
	kept: null,
	promo: null,
	...patch,
});

type Draw = NonNullable<OrderPayment['giftCardDraws']>[number];
const promotional = (draw: Pick<Draw, 'lotKind'>): boolean => draw.lotKind === 'promotional';
const cardsOf = (list: readonly { last4: string }[]): string => [...new Set(list.map((item) => item.last4))].join(', ');

/**
 * Round 10, B10-PROMO: the row of a gift card share that does not go back (its promotion ended on `endedOn`, when known).
 * It names the cards, gives back nothing and says why, so no screen promises a new lot that is never made.
 */
const keptRow = (
	by: string,
	paidINR: number,
	keptINR: number,
	cards: string,
	endedOn: string | undefined,
	t: Translate,
): RefundTableRow =>
	row({
		kind: 'card',
		by,
		paidINR,
		backINR: 0,
		why: endedOn ? t('rf_gift_card_kept_why', { date: dayMonth(endedOn, true) }) : t('rf_gift_card_ended_why'),
		kept: { amountINR: keptINR, cards },
	});

/** Under "Paid by" (pictures a3, a4): a card machine's payment and UPI straight to our account say so. */
const SUB: Partial<Record<PaymentMethod, string>> = { card: 'rf_sub_card_machine', upi: 'rf_sub_upi' };

/**
 * A rupee payment's own way in words (pictures a1–a4): back to the online payment through the gateway; refunded on the
 * card machine it was paid on; UPI back to the UPI it came from; back in cash; back by bank transfer.
 */
export function ownWords(
	payment: Pick<OrderPayment, 'method' | 'gateway' | 'reference' | 'receiptNumber' | 'instrumentName'>,
	t: Translate,
): Pick<RefundTableRow, 'own' | 'label' | 'help' | 'openHelp'> {
	const own = ownWayOf(payment);
	if (own === 'gateway') {
		const label = originalChoice([paidFromOf(payment)], t);
		return { own, label, help: t('rf_original_help'), openHelp: t('rf_own_gateway_open_help') };
	}
	const words: Record<Exclude<OwnWay, 'gateway'>, () => string> = {
		card_machine: () =>
			[payment.instrumentName, payment.reference].some(Boolean)
				? t('rf_own_card_machine', {
						details: [
							payment.instrumentName ?? '',
							payment.reference ? t('rf_own_approval', { ref: payment.reference }) : '',
						]
							.filter(Boolean)
							.join(', '),
					})
				: t('rf_own_card_machine_plain'),
		upi: () => (payment.reference ? t('rf_own_upi', { ref: payment.reference }) : t('rf_own_upi_plain')),
		cash: () => t('rf_own_cash'),
		bank_transfer: () => t('rf_own_bank_transfer'),
	};
	const help = t(`rf_own_${own}_help`);
	return { own, label: words[own](), help, openHelp: help };
}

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
 * Brief "Refunds, fees and draft entries" §1 (owner, 16 Dec 2026; R1 approved 18 Dec): a refund split the way the order
 * was paid, one row per payment. Each gift card's share comes back to its card (with its new date and why when the server
 * has said, else one row for the payment); each rupee payment is its own row, going back its own way unless "Change"
 * picks another; the wallet's own share goes back to the wallet; PayPal money goes to the wallet, a mark-up on top when it
 * goes back. A rupee payment with nothing to give back (a set-off took it) has no row. Null without money paid.
 */
export function refundTableOf(input: {
	payments: readonly OrderPayment[];
	partINR: number | null;
	offINR: number;
	lots: Readonly<Record<string, readonly GiftCardRefundLot[]>> | undefined;
	markup: { percent: number; ours: boolean };
	/** The PayPal row's small lines, as the popup words them (its rate and its mark-up). */
	paypalNotes?: readonly string[];
	/** Why a gift card row has no date yet (Start a return: set when the credit note is refunded). */
	undatedWhy?: string;
	/**
	 * B10-PROMO: the order's promotional gift card money (its `giftCardDiscounts`) and the day, for a whole order cancelled:
	 * what of it is still out goes back to its card, or is kept when its promotion ended before the day.
	 */
	promo?: { draws: readonly GiftCardDraw[]; today: string };
	t: Translate;
	money: (value: number) => string;
}): RefundTable | null {
	const { t } = input;
	const paid = input.payments.filter((p) => p.amountINR > 0);
	if (!paid.length) return null;
	const promoRows = input.partINR === null && input.promo ? promoBackRows(input.promo, t) : [];
	const payments = paymentBacks(paid, input.partINR, input.offINR);
	const rows: RefundTableRow[] = [];
	for (const p of payments.filter(giftCardBound)) {
		const named = input.lots?.[p.id];
		const lots = named ?? [];
		const lines = giftCardBackLines(lots, p.backINR, t);
		const draws = p.giftCardDraws ?? [];
		const promo = draws.filter(promotional);
		const own = draws.filter((draw) => !promotional(draw));
		// B10-PROMO: what the cards take back, as the server spreads it (core-domain refundShares): the lots it named, the
		// money first and then promotional balance until the promotion's own date. A promotional share whose promotion has
		// ended makes no lot, so the rest of the share is kept, on a row of its own. With no lots named, what the payment's
		// own money draws can take; none asked for yet (Start a return: set when the credit note is refunded), all of it.
		const room = own.reduce((sum, draw) => sum + paise(draw.amountINR) - paise(draw.refundedINR), 0);
		const carried = lines.length
			? lines.reduce((sum, line) => sum + paise(line.amountINR), 0)
			: Math.min(paise(p.backINR), named && promo.length ? room : paise(p.backINR));
		const promoPaid = promo.reduce((sum, draw) => sum + paise(draw.amountINR), 0);
		// No dates from the server: one row, named by the cards it drew from when the payment says.
		const cards = cardsOf(named ? own : draws);
		if (!lines.length && (carried > 0 || !promo.length))
			rows.push(
				row({
					kind: 'card',
					by: cards ? t('gc_split_by_card', { last4: cards }) : t('ord_method_giftCard'),
					paidINR: (paise(p.amountINR) - (named ? promoPaid : 0)) / 100,
					backINR: carried / 100,
					why: input.undatedWhy ?? '',
				}),
			);
		for (const line of lines)
			rows.push(
				row({
					kind: 'card',
					by: t('gc_split_by_card', { last4: line.last4 }),
					paidINR: line.paidINR,
					backINR: line.amountINR,
					until: line.until,
					why: line.why,
				}),
			);
		const keptINR = (paise(p.backINR) - carried) / 100;
		if (promo.length && keptINR > 0) {
			// The promotions that made no lot ended: the latest of their dates is the one named.
			const endedOn = promo
				.filter((draw) => !lots.some((lot) => lot.cardId === draw.cardId && lot.until === draw.expiresOn))
				.map((draw) => draw.expiresOn)
				.sort()
				.at(-1);
			const named = cardsOf(promo);
			rows.push(keptRow(t('gc_split_by_card', { last4: named }), promoPaid / 100, keptINR, named, endedOn, t));
		}
	}
	for (const p of payments.filter(rupeeChosen))
		if (p.backINR > 0)
			rows.push(
				row({
					kind: 'rupee',
					paymentId: p.id,
					by: t(`ord_method_${p.method}`),
					sub: SUB[p.method] ? t(SUB[p.method] as string) : '',
					paidINR: p.amountINR,
					backINR: p.backINR,
					...ownWords(p, t),
				}),
			);
	const own = payments.filter((p) => p.method === 'wallet');
	if (own.length)
		rows.push(
			row({
				kind: 'wallet',
				by: t('ord_method_wallet'),
				paidINR: sumINR(own.map((p) => p.amountINR)),
				backINR: sumINR(own.map((p) => p.backINR)),
				label: t('rf_back_to_wallet'),
			}),
		);
	const paypal = payments.filter((p) => p.method === 'gateway' && p.gateway?.id === 'paypal');
	if (paypal.length) {
		const backINR = sumINR(paypal.map((p) => p.backINR));
		const markupINR = input.markup.ours ? Math.round(backINR * input.markup.percent) / 100 : 0;
		rows.push(
			row({
				kind: 'paypal',
				by: t('ord_gateway_paypal'),
				paidINR: sumINR(paypal.map((p) => p.amountINR)),
				backINR: sumINR([backINR, markupINR]),
				label: t('rf_choose_wallet'),
				notes: [t('rf_wallet_paypal_help'), ...(input.paypalNotes ?? [])],
			}),
		);
	}
	// B10-PROMO: the promotional money's rows come first, as the gift card balance does; the share counts them too.
	rows.unshift(...promoRows);
	const paidINR = sumINR([...payments.map((p) => p.amountINR), ...promoRows.map((r) => r.paidINR)]);
	const returned = sumINR(rows.map((r) => r.backINR));
	const percent = Math.round((returned / paidINR) * 100);
	return { rows, share: t('gc_split_share', { back: input.money(returned), paid: input.money(paidINR), percent }) };
}

/**
 * B10-PROMO screens (proposal, 23 Dec 2026): the order's promotional gift card money still out, one row per card it was
 * drawn from: back to that card as promotional balance until the promotion's own date (the server's rule, never a fresh
 * date), or, its promotion ended before the day, kept with why. Its "Paid by" says it was the discount taken off at
 * checkout, not a payment.
 */
function promoBackRows(promo: { draws: readonly GiftCardDraw[]; today: string }, t: Translate): RefundTableRow[] {
	return promo.draws
		.filter((draw) => draw.lotKind === 'promotional' && paise(draw.amountINR) > paise(draw.refundedINR))
		.map((draw) => {
			const by = t('gc_split_by_card', { last4: draw.last4 });
			const leftINR = (paise(draw.amountINR) - paise(draw.refundedINR)) / 100;
			const sub = t('rf_sub_promo');
			const card = { last4: draw.last4, until: draw.expiresOn };
			if (draw.expiresOn < promo.today)
				return { ...keptRow(by, draw.amountINR, leftINR, draw.last4, draw.expiresOn, t), sub, promo: card };
			return row({
				kind: 'card',
				by,
				sub,
				paidINR: draw.amountINR,
				backINR: leftINR,
				until: t('gc_split_until_promo', { date: dayMonth(draw.expiresOn, true) }),
				why: t('gc_why_promotional'),
				promo: card,
			});
		});
}

/**
 * A credit note's Refund now (picture a6): the same table from what the server says the refund splits into. Each gift
 * card lot back to its card with its date and why, each payment the rest goes back to as its own row, and the wallet's
 * share (PayPal money and the wallet's own, with any mark-up) to the wallet. Null with nothing in it.
 */
export function creditNoteTableOf(
	split: CreditNoteRefundSplit | null,
	t: Translate,
	money: (value: number) => string,
): RefundTable | null {
	if (!split?.paidINR) return null;
	const lots = split.giftCardLots ?? [];
	const rows: RefundTableRow[] = lots.map((lot) =>
		row({
			kind: 'card',
			by: t('gc_split_by_card', { last4: lot.last4 }),
			paidINR: lot.paidINR,
			backINR: lot.backINR,
			until: untilWords(lot, t),
			why: whyText(lot.why, t),
		}),
	);
	const giftINR = split.giftCardINR ?? 0;
	// A server that names no lots (older ones leave the list out): one row for the share, as it was.
	if (!split.giftCardLots && giftINR > 0)
		rows.push(
			row({ kind: 'card', by: t('ord_method_giftCard'), paidINR: split.paidINR.giftCard, backINR: giftINR }),
		);
	// B10-PROMO: the lots the server names are all that come back, promotional balance among them. The rest of the share
	// is promotional money whose promotion has ended, so it has its own row giving back nothing.
	const carried = split.giftCardLots ? sumINR(lots.map((lot) => lot.backINR)) : giftINR;
	const keptINR = (paise(giftINR) - paise(carried)) / 100;
	if (keptINR > 0) {
		const paid = (paise(split.paidINR.giftCard) - paise(sumINR(lots.map((lot) => lot.paidINR)))) / 100;
		rows.push(keptRow(t('ord_method_giftCard'), Math.max(0, paid), keptINR, '', undefined, t));
	}
	for (const p of split.rest ?? [])
		rows.push(
			row({
				kind: 'rupee',
				paymentId: p.paymentId,
				by: t(`ord_method_${p.method}`),
				sub: SUB[p.method] ? t(SUB[p.method] as string) : '',
				paidINR: p.paidINR,
				backINR: p.backINR,
				...ownWords(
					{
						method: p.method,
						gateway: p.gateway
							? { id: p.gateway, attemptId: '', reference: p.reference, requestId: null }
							: null,
						reference: p.reference,
						receiptNumber: null,
						instrumentName: p.instrumentName,
					},
					t,
				),
			}),
		);
	if (split.paidINR.wallet > 0)
		rows.push(
			row({
				kind: 'wallet',
				by: t(split.markupPercent > 0 ? 'ord_gateway_paypal' : 'ord_method_wallet'),
				paidINR: split.paidINR.wallet,
				backINR: Math.round((split.walletINR + split.markupINR) * 100) / 100,
				label: t('rf_back_to_wallet'),
			}),
		);
	if (!rows.length) return null;
	const paid = sumINR([split.paidINR.giftCard, split.paidINR.wallet, split.paidINR.rest]);
	const back = sumINR([carried, split.walletINR, split.restINR]);
	const percent = paid > 0 ? Math.round((back / paid) * 100) : 0;
	return { rows, share: t('gc_split_share', { back: money(back), paid: money(paid), percent }) };
}

/**
 * B10-PROMO screens: "What happened" after Cancel and refund names the order's promotional gift card money given back,
 * card by card, with the promotion's date (or the promotion that had ended), as the server's cancel step did it.
 */
export function promoHappened(
	table: RefundTable | null,
	t: Translate,
	money: (value: number) => string,
): { done: boolean; title: string; text: string }[] {
	return (table?.rows ?? []).flatMap((row) =>
		row.promo
			? [
					{
						done: true,
						title: t('rf_how_gift_card'),
						text: row.kept
							? t('rf_res_gift_card_kept', {
									amount: money(row.kept.amountINR),
									cards: row.promo.last4,
									date: dayMonth(row.promo.until, true),
								})
							: t('rf_res_gift_card_promo', {
									amount: money(row.backINR),
									cards: row.promo.last4,
									date: dayMonth(row.promo.until, true),
								}),
					},
				]
			: [],
	);
}
