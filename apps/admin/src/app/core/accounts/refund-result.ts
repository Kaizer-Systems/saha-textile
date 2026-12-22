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
>;

/** The voucher's money has gone back: refunded, or set off against what the buyer owes. */
export const wentThrough = (voucher: Pick<RefundVoucher, 'status'>): boolean =>
	voucher.status === 'refunded' || voucher.status === 'kept';

/** What reached the buyer: the money and, on a PayPal refund to the wallet, its mark-up. */
const reached = (voucher: Pick<RefundVoucher, 'amountINR' | 'markupINR'>): number =>
	Math.round((voucher.amountINR + voucher.markupINR) * 100) / 100;

const sum = (vouchers: readonly Voucher[], of: (voucher: Voucher) => number): number =>
	vouchers.reduce((total, voucher) => total + Math.round(of(voucher) * 100), 0) / 100;

/** One voucher in a row's Result cell: its pill, what happened, and what is still due when it did not go through. */
export interface RefundResultItem {
	id: string;
	number: string;
	through: boolean;
	/** The pill's class: `status-success`, `status-danger` (refused) or `status-pending` (no answer yet). */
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

/** One voucher as its Result cell words it (picture r7-rf3-result: "RF/26-27/000017 · back to the card"). */
function itemOf(voucher: Voucher, t: Translate, money: Money): RefundResultItem {
	const through = wentThrough(voucher);
	const line = through
		? t(`rf_res_row_${voucher.how}`, { number: voucher.number })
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
		const own = vouchersOf(row, vouchers, payments);
		const done = own.filter(wentThrough);
		const backINR =
			row.kind === 'rupee' ? sum(done, reached) : own.length && done.length === own.length ? row.backINR : 0;
		return { backINR, items: own.map((voucher) => itemOf(voucher, t, money)) };
	});
}

/** The vouchers not gone through, refused ones first (the footer's Try again and Pay by bank transfer act on the first). */
export const stillOpen = <V extends Voucher>(vouchers: readonly V[]): V[] => [
	...vouchers.filter((v) => v.status === 'failed'),
	...vouchers.filter((v) => v.status === 'waiting_for_gateway'),
];

/** "₹1,750 went back to the gift card." for each voucher that went through. */
const wentLines = (vouchers: readonly Voucher[], t: Translate, money: Money): string[] =>
	vouchers.filter(wentThrough).map((v) => t(`rf_res_went_${v.how}`, { amount: money(reached(v)) }));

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
	const done = vouchers.filter(wentThrough).length;
	const refused = vouchers.filter((v) => v.status === 'failed');
	const waiting = vouchers.filter((v) => v.status === 'waiting_for_gateway');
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

/** Under the table: "Gone back: ₹1,750 of ₹5,000. Still due: ₹3,250." */
export function goneBack(vouchers: readonly Voucher[], paidINR: number, t: Translate, money: Money): string {
	const back = sum(vouchers.filter(wentThrough), reached);
	const due = sum(stillOpen(vouchers), reached);
	return t('rf_res_gone_back', { back: money(back), paid: money(paidINR), due: money(due) });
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
	const rows: HappenedRow[] = vouchers.filter(wentThrough).map((v) => {
		const amount = money(reached(v));
		if (v.how === 'gift_card') {
			const draws = payments.find((p) => p.id === v.paymentId)?.giftCardDraws ?? [];
			const cards = [...new Set((v.giftCardLots ?? draws).map((card) => card.last4))].join(', ');
			return {
				done: true,
				title: t('rf_how_gift_card'),
				text: cards ? t('rf_res_gift_card', { amount, cards }) : t('rf_res_gift_card_plain', { amount }),
			};
		}
		return {
			done: true,
			title: t(v.how === 'wallet' ? 'rf_change_wallet_title' : 'rf_change_payment_title'),
			text: t(`rf_res_went_${v.how}`, { amount }),
		};
	});
	for (const v of stillOpen(vouchers)) {
		const amount = money(reached(v));
		rows.push({
			done: false,
			title: t('rf_change_payment_title'),
			text:
				v.status === 'waiting_for_gateway'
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
					? t(`rf_res_voucher_${v.status}`, { number: v.number })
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
			v.status === 'waiting_for_gateway'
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
