import { dayMonth } from '@core/gift-cards/gift-card-words';

import type { RefundTable, RefundTableRow } from './refund-table';
import type { OrderPayment, RefundVoucher } from '@saha-textile/contracts';

/**
 * Brief "Refunds, fees and draft entries" B7-RF3 (owner, 22 Dec 2026: "Yes, as drawn"; pictures r7-rf3-result and
 * r7-rf3-order): what Cancel and refund says once the server has answered. Each refund voucher went through (refunded, or
 * set off) or not (the gateway refused it, or has not answered); the popup stays open while any did not, with each row's
 * result, what is still due and the next steps, and the order page's amber toast names what was refused.
 */

type Translate = (key: string, params?: Record<string, unknown>) => string;
type Money = (value: number) => string;
type Voucher = Pick<
	RefundVoucher,
	| 'id'
	| 'number'
	| 'paymentId'
	| 'how'
	| 'status'
	| 'refusal'
	| 'amountINR'
	| 'markupINR'
	| 'receiptNumber'
	| 'giftCardLots'
	| 'date'
>;

/** The voucher's money has gone back: refunded, or set off against what the buyer owes. */
export const wentThrough = (voucher: Pick<RefundVoucher, 'status'>): boolean =>
	voucher.status === 'refunded' || voucher.status === 'kept';

/** What reached the buyer: the money and, on a PayPal refund to the wallet, its mark-up. */
const reached = (voucher: Pick<RefundVoucher, 'amountINR' | 'markupINR'>): number =>
	Math.round((voucher.amountINR + voucher.markupINR) * 100) / 100;

const sum = (vouchers: readonly Voucher[], of: (voucher: Voucher) => number): number =>
	vouchers.reduce((total, voucher) => total + Math.round(of(voucher) * 100), 0) / 100;

/**
 * Round 10: what a refund put back. A gift card refund puts back only what its new lots hold, promotional balance among
 * them (B10-PROMO); a promotion that had ended makes none, so the voucher reads Refunded with nothing on the card. All of
 * it when the server named no lots, and for every other way.
 */
const putBack = (voucher: Voucher): number =>
	voucher.how === 'gift_card' && voucher.giftCardLots
		? voucher.giftCardLots.reduce((total, lot) => total + Math.round(lot.backINR * 100), 0) / 100
		: reached(voucher);

/**
 * B10-PROMO (owner, 22 Dec 2026): the promotional balance a gift card refund put back on its card, usable until the
 * promotion's own date, and the latest of those dates; nothing for the other ways.
 */
const promoOf = (voucher: Voucher): { paise: number; until: string; cards: string } => {
	const lots =
		voucher.how === 'gift_card' ? (voucher.giftCardLots ?? []).filter((l) => l.why.rule === 'promotional') : [];
	return {
		paise: lots.reduce((total, lot) => total + Math.round(lot.backINR * 100), 0),
		until:
			lots
				.map((lot) => lot.until)
				.sort()
				.at(-1) ?? '',
		cards: [...new Set(lots.map((lot) => lot.last4))].join(', '),
	};
};

/** What a refund put back as money (or money's worth on a card): all it put back less its promotional balance. */
const moneyBack = (voucher: Voucher): number => (Math.round(putBack(voucher) * 100) - promoOf(voucher).paise) / 100;

/** A gift card refund that put back promotional balance and nothing else. */
const promoOnly = (voucher: Voucher): boolean => promoOf(voucher).paise > 0 && moneyBack(voucher) <= 0;

/** What a gift card refund that went through did not put back on a card: promotional money whose promotion ended. */
const keptBack = (voucher: Voucher): number =>
	wentThrough(voucher)
		? Math.max(0, Math.round(reached(voucher) * 100) - Math.round(putBack(voucher) * 100)) / 100
		: 0;

/** A refund that went through with nothing put back: all of it was promotional gift card money. */
const nothingBack = (voucher: Voucher): boolean => keptBack(voucher) > 0 && putBack(voucher) <= 0;

/** One voucher in a row's Result cell: its pill, what happened, and what is still due when it did not go through. */
export interface RefundResultItem {
	id: string;
	number: string;
	through: boolean;
	/**
	 * The pill's class: `status-success`, `status-danger` (refused) or `status-pending` (no answer yet, or round 10:
	 * promotional money not given back).
	 */
	pill: 'success' | 'danger' | 'pending';
	/** The pill's word key: the refund voucher's own status words. */
	status: string;
	line: string;
	due: string | null;
}

/** A row of the table once answered: what went back of it, and its vouchers. */
export interface RefundRowResult {
	backINR: number;
	items: RefundResultItem[];
}

/** The vouchers a row of the refund table gave back: its payment's, the gift card ones, the wallet's or PayPal's. */
function vouchersOf(
	row: Pick<RefundTableRow, 'kind' | 'paymentId'>,
	vouchers: readonly Voucher[],
	payments: readonly Pick<OrderPayment, 'id' | 'method' | 'gateway'>[],
): Voucher[] {
	const paymentOf = (voucher: Voucher) => payments.find((payment) => payment.id === voucher.paymentId);
	return vouchers.filter((voucher) => {
		if (row.kind === 'rupee') return voucher.paymentId === row.paymentId;
		if (row.kind === 'card') return voucher.how === 'gift_card';
		const payment = paymentOf(voucher);
		return row.kind === 'wallet'
			? payment?.method === 'wallet'
			: payment?.method === 'gateway' && payment.gateway?.id === 'paypal';
	});
}

/**
 * Round 10: a gift card refund that put nothing back, as its Result cell words it: never "Refunded", but the promotional
 * money not given back.
 */
function keptItem(voucher: Voucher, t: Translate): RefundResultItem {
	return {
		id: voucher.id,
		number: voucher.number,
		through: true,
		pill: 'pending',
		status: 'rf_res_pill_kept',
		line: t('rf_res_row_gift_card_kept', { number: voucher.number }),
		due: null,
	};
}

/** One voucher as its Result cell words it (picture r7-rf3-result: "RF/26-27/000017 · back to the card"). */
function itemOf(voucher: Voucher, t: Translate, money: Money): RefundResultItem {
	if (nothingBack(voucher)) return keptItem(voucher, t);
	const through = wentThrough(voucher);
	const line = through
		? promoOnly(voucher)
			? t('rf_res_row_gift_card_promo', {
					number: voucher.number,
					date: dayMonth(promoOf(voucher).until, true),
				})
			: t(`rf_res_row_${voucher.how}`, { number: voucher.number })
		: voucher.status === 'failed'
			? voucher.refusal
				? t('rf_res_row_refused', { number: voucher.number, reason: voucher.refusal })
				: t('rf_res_row_refused_plain', { number: voucher.number })
			: t('rf_res_row_waiting', { number: voucher.number });
	return {
		id: voucher.id,
		number: voucher.number,
		through,
		pill: through ? 'success' : voucher.status === 'failed' ? 'danger' : 'pending',
		status: `rf_status_${voucher.status}`,
		line,
		due: through ? null : t('rf_res_row_due', { amount: money(reached(voucher)) }),
	};
}

/**
 * B10-PROMO screens (proposal, 23 Dec 2026): the row of the order's promotional gift card money once the cancel is done:
 * given back to its card as promotional balance until the promotion's date, or not given back because it had ended.
 * There is no voucher to open.
 */
function promoResult(
	row: Pick<RefundTableRow, 'backINR' | 'kept'>,
	promo: { last4: string; until: string },
	t: Translate,
	money: Money,
): RefundRowResult {
	const date = dayMonth(promo.until, true);
	const item = (pill: RefundResultItem['pill'], status: string, line: string): RefundResultItem => ({
		id: '',
		number: '',
		through: true,
		pill,
		status,
		line,
		due: null,
	});
	return row.kept
		? {
				backINR: 0,
				items: [
					item(
						'pending',
						'rf_res_pill_kept',
						t('rf_res_gift_card_kept', { amount: money(row.kept.amountINR), cards: promo.last4, date }),
					),
				],
			}
		: {
				backINR: row.backINR,
				items: [
					item(
						'success',
						'rf_res_pill_promo_back',
						t('rf_res_went_gift_card_promo', { amount: money(row.backINR), date }),
					),
				],
			};
}

/**
 * Each row of the refund table with its answer: a rupee row gets back what its vouchers paid out; a gift card, wallet or
 * PayPal row what the table planned once its vouchers went through, else nothing yet.
 */
export function rowResults(
	table: RefundTable,
	vouchers: readonly Voucher[],
	payments: readonly Pick<OrderPayment, 'id' | 'method' | 'gateway'>[],
	t: Translate,
	money: Money,
): RefundRowResult[] {
	return table.rows.map((row) => {
		// B10-PROMO screens: the order's promotional money went back in the cancel's own step, with no voucher.
		if (row.promo) return promoResult(row, row.promo, t, money);
		const own = vouchersOf(row, vouchers, payments);
		// Round 10: the row of a promotional share gives back nothing; its vouchers say so.
		if (row.kept) return { backINR: 0, items: own.filter((v) => keptBack(v) > 0).map((v) => keptItem(v, t)) };
		const done = own.filter(wentThrough);
		const backINR =
			row.kind === 'rupee' ? sum(done, reached) : own.length && done.length === own.length ? row.backINR : 0;
		return { backINR, items: own.map((voucher) => itemOf(voucher, t, money)) };
	});
}

/**
 * Not answered yet: waiting for the gateway, or (23 Dec 2026) saved "to send" and not sent yet. Neither has gone back,
 * and neither is a refusal.
 */
const notAnswered = (v: Pick<Voucher, 'status'>): boolean =>
	v.status === 'waiting_for_gateway' || v.status === 'to_send';

/** The vouchers not gone through, refused ones first (the footer's Try again and Pay by bank transfer act on the first). */
export const stillOpen = <V extends Voucher>(vouchers: readonly V[]): V[] => [
	...vouchers.filter((v) => v.status === 'failed'),
	...vouchers.filter((v) => notAnswered(v)),
];

/**
 * "₹1,750 went back to the gift card." for each voucher that went through; round 10: only what was put back, and the
 * promotional money not given back on its own line; B10-PROMO: promotional balance given back on a line of its own,
 * with the promotion's date.
 */
const wentLines = (vouchers: readonly Voucher[], t: Translate, money: Money): string[] =>
	vouchers.filter(wentThrough).flatMap((v) => {
		const promo = promoOf(v);
		return [
			...(nothingBack(v) || promoOnly(v) ? [] : [t(`rf_res_went_${v.how}`, { amount: money(moneyBack(v)) })]),
			...(promo.paise > 0
				? [
						t('rf_res_went_gift_card_promo', {
							amount: money(promo.paise / 100),
							date: dayMonth(promo.until, true),
						}),
					]
				: []),
			...(keptBack(v) > 0 ? [t('rf_res_kept_gift_card', { amount: money(keptBack(v)) })] : []),
		];
	});

const counted = (key: string, count: number): [string, Record<string, unknown>] => [
	count === 1 ? `${key}_one` : `${key}_other`,
	{ count },
];

/**
 * The popup's amber alert (picture r7-rf3-result): "Order cancelled. One refund went through; one was refused.", what went
 * where and what the gateway said, what is still due and to whom, and the next steps.
 */
export function refundAlert(
	vouchers: readonly Voucher[],
	payee: string,
	t: Translate,
	money: Money,
): { title: string; detail: string; next: string } {
	// A refund that put nothing back (promotional gift card money) did not go through to the buyer.
	const done = vouchers.filter((v) => wentThrough(v) && !nothingBack(v)).length;
	const refused = vouchers.filter((v) => v.status === 'failed');
	const waiting = vouchers.filter((v) => notAnswered(v));
	const open = [
		...(refused.length ? [t(...counted('rf_res_refused', refused.length))] : []),
		...(waiting.length ? [t(...counted('rf_res_waiting', waiting.length))] : []),
	];
	const detail = [
		...wentLines(vouchers, t, money),
		...refused.map((v) =>
			v.refusal
				? t('rf_res_refused_line', { amount: money(reached(v)), reason: v.refusal })
				: t('rf_res_refused_line_plain', { amount: money(reached(v)) }),
		),
		...waiting.map((v) => t('rf_res_waiting_line', { amount: money(reached(v)) })),
		t('rf_res_due_to', { amount: money(sum([...refused, ...waiting], reached)), payee }),
	];
	return {
		title: t('rf_res_title', {
			done: done ? t(...counted('rf_res_done', done)) : t('rf_res_done_none'),
			open: open.join('; '),
		}),
		detail: detail.join(' '),
		next: t('rf_res_next'),
	};
}

/**
 * Under the table: "Gone back: ₹1,750 of ₹5,000. Still due: ₹3,250."; round 10: only what was put back, and the
 * promotional money not given back when there is some.
 */
export function goneBack(vouchers: readonly Voucher[], paidINR: number, t: Translate, money: Money): string {
	const back = sum(vouchers.filter(wentThrough), putBack);
	const kept = sum(vouchers, keptBack);
	const due = sum(stillOpen(vouchers), reached);
	return kept > 0
		? t('rf_res_gone_back_kept', { back: money(back), paid: money(paidINR), kept: money(kept), due: money(due) })
		: t('rf_res_gone_back', { back: money(back), paid: money(paidINR), due: money(due) });
}

/** One row of "What happened": done (a tick) or still waiting (a clock), its title and its words. */
export interface HappenedRow {
	done: boolean;
	title: string;
	text: string;
}

/**
 * "What happened" between the order's row and the customer's (picture r7-rf3-result): what went back and where, what the
 * gateway refused or has not answered, and what became of each refund voucher.
 */
export function happenedRows(
	vouchers: readonly Voucher[],
	payments: readonly Pick<OrderPayment, 'id' | 'giftCardDraws'>[],
	t: Translate,
	money: Money,
): HappenedRow[] {
	const rows: HappenedRow[] = vouchers.filter(wentThrough).flatMap((v): HappenedRow[] => {
		const amount = money(moneyBack(v));
		if (v.how === 'gift_card') {
			const draws = payments.find((p) => p.id === v.paymentId)?.giftCardDraws ?? [];
			// The cards its money went back to: its new lots, else (round 10: an empty list counts as none) what the payment
			// drew; promotional balance is named on its own row (B10-PROMO).
			const own = (v.giftCardLots ?? []).filter((lot) => lot.why.rule !== 'promotional');
			const lots = own.length ? own : draws.filter((d) => d.lotKind !== 'promotional');
			const cards = [...new Set(lots.map((card) => card.last4))].join(', ');
			const kept = keptBack(v);
			const promo = promoOf(v);
			// B10-PROMO: a promotion that ended before the refund put nothing back; it says so with its card and date.
			const ended = draws.filter((d) => d.lotKind === 'promotional' && d.expiresOn < v.date);
			const endedOn = ended
				.map((d) => d.expiresOn)
				.sort()
				.at(-1);
			const keptText = endedOn
				? t('rf_res_gift_card_kept', {
						amount: money(kept),
						cards: [...new Set(ended.map((d) => d.last4))].join(', '),
						date: dayMonth(endedOn, true),
					})
				: t('rf_res_kept_gift_card', { amount: money(kept) });
			return [
				...(nothingBack(v) || promoOnly(v)
					? []
					: [
							{
								done: true,
								title: t('rf_how_gift_card'),
								text: cards
									? t('rf_res_gift_card', { amount, cards })
									: t('rf_res_gift_card_plain', { amount }),
							},
						]),
				...(promo.paise > 0
					? [
							{
								done: true,
								title: t('rf_how_gift_card'),
								text: t('rf_res_gift_card_promo', {
									amount: money(promo.paise / 100),
									cards: promo.cards,
									date: dayMonth(promo.until, true),
								}),
							},
						]
					: []),
				...(kept > 0 ? [{ done: true, title: t('rf_how_gift_card'), text: keptText }] : []),
			];
		}
		return [
			{
				done: true,
				title: t(v.how === 'wallet' ? 'rf_change_wallet_title' : 'rf_change_payment_title'),
				text: t(`rf_res_went_${v.how}`, { amount }),
			},
		];
	});
	for (const v of stillOpen(vouchers)) {
		const amount = money(reached(v));
		rows.push({
			done: false,
			title: t('rf_change_payment_title'),
			text: notAnswered(v)
				? t('rf_res_payment_waiting', { amount })
				: v.refusal
					? t('rf_res_payment_refused', { amount, reason: v.refusal })
					: t('rf_res_payment_refused_plain', { amount }),
		});
	}
	rows.push({
		done: stillOpen(vouchers).length === 0,
		title: t('rf_change_voucher_title'),
		text: vouchers
			.map((v) =>
				wentThrough(v)
					? t(nothingBack(v) ? 'rf_res_voucher_not_given_back' : `rf_res_voucher_${v.status}`, {
							number: v.number,
						})
					: t('rf_res_voucher_open', {
							number: v.number,
							receipt: v.receiptNumber ?? '—',
							status: t(`rf_status_${v.status}`),
						}),
			)
			.join(' '),
	});
	return rows;
}

/**
 * The order page's amber toast after the popup closes (picture r7-rf3-order): "Cancelled; one refund was refused", what
 * went back and what the gateway refused, and the first open voucher to open. Null when every refund went through.
 */
export function refundToast(
	vouchers: readonly Voucher[],
	t: Translate,
	money: Money,
): { title: string; message: string; fix: { label: string; link: string } } | null {
	const open = stillOpen(vouchers);
	const [first] = open;
	if (!first) return null;
	const refused = open.filter((v) => v.status === 'failed').length;
	const title = refused ? t(...counted('rf_toast_refused', refused)) : t(...counted('rf_toast_waiting', open.length));
	const message = [
		...wentLines(vouchers, t, money),
		...open.map((v) =>
			notAnswered(v)
				? t('rf_toast_waiting_line', { amount: money(reached(v)) })
				: v.refusal
					? t('rf_toast_refused_line', { amount: money(reached(v)), reason: v.refusal })
					: t('rf_toast_refused_line_plain', { amount: money(reached(v)) }),
		),
	].join(' ');
	return {
		title,
		message,
		fix: { label: t('rf_res_open', { number: first.number }), link: `/accounts/refund-vouchers/${first.id}` },
	};
}
