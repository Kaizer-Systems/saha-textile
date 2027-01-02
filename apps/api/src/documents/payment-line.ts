import {
	type DebitNote,
	type InvoicePaid,
	LAUNCH_CURRENCY_SYMBOLS,
	type Order,
	type OrderPayment,
	type PaperPayment,
	type PaymentMethod,
	type TaxInvoice,
} from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	type OrderMoney,
	type OrderPaymentRepository,
	paymentCameIn,
} from '@saha-textile/core-domain';

import { longDate } from '../purchasing/purchase-order-document';
import { money, paymentMethodWords } from './record-prints';

/**
 * The Payment line of a tax invoice and of a supplementary invoice (Order to Invoice brief, pictures 22 and 24): "Paid ·
 * UPI · ref 425519904417".
 *
 * A tax invoice keeps how its order was paid when it is made (`paidNow`), and its line never changes afterwards. Only what
 * it says of money still to come on credit is read when it prints. A supplementary invoice is made in the same step that
 * charges the extra delivery, so its money comes after it: it keeps what the order held by then, and the rest is read from
 * the order's payments when it prints (`supplementaryPaymentLine`).
 */

const paise = (rupees: number): number => Math.round(rupees * 100);

/** How an order has been paid at this moment, read in the step that makes its paper (`paidNow`). */
export type PaidNow = () => Promise<InvoicePaid>;

/** The shop's own money for the buyer: nothing of it has a reference to quote (a gift card's would be its own digits). */
const NO_REFERENCE: ReadonlySet<PaymentMethod> = new Set<PaymentMethod>(['wallet', 'giftCard', 'heldMoney']);

/** What a payment must say to be named on a paper: a saved payment, or one a counter sale is about to save. */
export type PaidWith = Pick<OrderPayment, 'method' | 'amountINR' | 'currency' | 'amount' | 'reference'> &
	Partial<Pick<OrderPayment, 'id' | 'gateway' | 'methodName'>>;

/** Copied values, kept as issued on purpose: a payment as the paper names it, at what was left of it. */
export function paperPayment(payment: PaidWith, leftINR = payment.amountINR): PaperPayment {
	return {
		...(payment.id ? { paymentId: payment.id } : {}),
		method: payment.method,
		...(payment.gateway ? { gateway: payment.gateway.id } : {}),
		...(payment.methodName ? { name: payment.methodName } : {}),
		amountINR: leftINR,
		...(payment.currency !== 'INR' && leftINR === payment.amountINR
			? { paidIn: { currency: payment.currency, amount: payment.amount } }
			: {}),
		...(payment.reference && !NO_REFERENCE.has(payment.method) ? { reference: payment.reference } : {}),
	};
}

/** When a payment came in: for a transfer recorded before it arrived, the moment it was marked received. */
const cameAt = (order: Pick<Order, 'history'> | null, payment: OrderPayment): string =>
	order?.history.find(
		(entry) =>
			entry.kind === 'payment' && entry.detail['paymentId'] === payment.id && entry.detail['received'] === true,
	)?.at ?? payment.recordedAt;

const oldestFirst = (order: Pick<Order, 'history'> | null, payments: readonly OrderPayment[]) =>
	payments
		.map((payment) => ({ payment, at: cameAt(order, payment) }))
		.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

/**
 * How an order has been paid at this moment, for the tax invoice being made in this step: the payments whose money is
 * still here, oldest first, and what the order owes. A payment that was given back in full, bounced or was reversed
 * before isn't named; one given back in part counts with what is left of it.
 */
export function paidNow(
	order: Pick<Order, 'history' | 'placedWith'>,
	now: { money: Pick<OrderMoney, 'dueINR' | 'payments'>; payments: readonly OrderPayment[] },
): InvoicePaid {
	const back = new Map(now.money.payments.map((payment) => [payment.id, payment.goneBackINR]));
	return {
		payments: oldestFirst(
			order,
			now.payments.filter((payment) => paymentCameIn(payment.state)),
		).flatMap(({ payment }) => {
			const left = paise(payment.amountINR) - paise(back.get(payment.id) as number);
			return left > 0 ? [paperPayment(payment, left / 100)] : [];
		}),
		dueINR: now.money.dueINR,
		...(order.placedWith === 'cashOnDelivery' ? { cashOnDelivery: true as const } : {}),
	};
}

/**
 * How far an order's money had paid its extra delivery charge when the note for it is made. What the order owes includes
 * the charge, and money goes to the oldest bill first: owing less than the charge, it has paid the rest of it; owing
 * more, something billed before is open too. The payments it came from are the newest ones, since the older ones went to
 * what was billed before.
 */
export function paidAheadOf({ payments, dueINR }: InvoicePaid, totalINR: number): NonNullable<DebitNote['paidAhead']> {
	const open = paise(dueINR) - paise(totalINR);
	const amountINR = Math.max(-open, 0) / 100;
	const from: PaperPayment[] = [];
	let left = paise(amountINR);
	for (const payment of [...payments].reverse()) {
		if (left <= 0) break;
		from.unshift(payment);
		left -= paise(payment.amountINR);
	}
	return { amountINR, payments: from, owedBeforeINR: Math.max(open, 0) / 100 };
}

const nameOf = (payment: PaperPayment): string => {
	if (payment.gateway === 'paypal') return 'PayPal';
	return payment.name?.en ?? paymentMethodWords(payment.method);
};

/** "₹5,000.00", or the money as it moved: "US$21.40". */
const amountOf = ({ amountINR, paidIn }: PaperPayment): string => {
	if (!paidIn) return money(amountINR);
	const symbol = (LAUNCH_CURRENCY_SYMBOLS as Readonly<Record<string, string>>)[paidIn.currency];
	return `${symbol ?? `${paidIn.currency} `}${paidIn.amount.toFixed(2)}`;
};

/**
 * Whether the payments, and what was still owed, come to this paper's own total. Payments belong to the order: where it
 * has two invoices, or money was held for a piece left out, an amount beside each would not add up to the paper, so the
 * names and references stand alone.
 */
const addsUp = (payments: readonly PaperPayment[], owedINR: number, totalINR: number): boolean =>
	payments.reduce((sum, payment) => sum + paise(payment.amountINR), paise(owedINR)) === paise(totalINR);

/** "UPI ₹5,000.00 (ref 425519904417), Cash ₹3,000.00". */
const listed = (payments: readonly PaperPayment[], amounts: boolean): string =>
	payments
		.map((payment) =>
			[nameOf(payment), amounts ? amountOf(payment) : '', payment.reference ? `(ref ${payment.reference})` : '']
				.filter(Boolean)
				.join(' '),
		)
		.join(', ');

/** "Paid · UPI · ref 425519904417"; more than one payment are listed, with amounts where they come to the paper's total. */
function paidWords(payments: readonly PaperPayment[], totalINR: number): string {
	const amounts = addsUp(payments, 0, totalINR);
	const [only, ...others] = payments;
	if (!only || others.length) return `Paid · ${listed(payments, amounts)}`;
	return [
		'Paid',
		nameOf(only),
		// The paper is in rupees, so only money that moved in another currency is said beside one payment.
		amounts && only.paidIn ? amountOf(only) : '',
		only.reference ? `ref ${only.reference}` : '',
	]
		.filter(Boolean)
		.join(' · ');
}

/** "on 30 days’ credit · payment due by 21 Jan 2027": the days and the due day are the invoice's own, kept as issued. */
const creditTerms = ({ days, dueOn }: NonNullable<TaxInvoice['credit']>): string =>
	`on ${days === 1 ? '1 day’s credit' : `${days} days’ credit`} · payment due by ${longDate(dueOn)}`;

/**
 * A tax invoice's Payment line, or null for none. `dueNowINR` is what its order owes at this moment: only an invoice on
 * credit that was not paid in full when it was made reads it, and its line is left out once nothing is due.
 */
export function invoicePaymentLine(
	{ credit, paid, totalINR }: Pick<TaxInvoice, 'credit' | 'paid' | 'totalINR'>,
	dueNowINR: number,
): string | null {
	if (credit && paid?.dueINR !== 0) {
		if (dueNowINR <= 0) return null;
		const part = paid?.payments.length
			? `Part paid · ${listed(paid.payments, addsUp(paid.payments, paid.dueINR, totalINR))} · the rest not paid yet`
			: 'Not paid yet';
		return `${part} · ${creditTerms(credit)}`;
	}
	// An invoice made before its payments were kept.
	if (!paid) return null;
	const { payments, dueINR, cashOnDelivery } = paid;
	if (dueINR > 0) {
		if (!cashOnDelivery) return null;
		const amounts = addsUp(payments, dueINR, totalINR);
		return [
			...(payments.length ? ['Part paid', listed(payments, amounts)] : []),
			paymentMethodWords('cashOnDelivery'),
			...(amounts ? [money(dueINR)] : []),
		].join(' · ');
	}
	if (payments.length) return paidWords(payments, totalINR);
	return totalINR === 0 ? 'Nothing to pay: the discounts cover the whole order' : null;
}

/**
 * A supplementary invoice's Payment line: the money that had paid it when it was made comes first, then the payments
 * received after it, in the order they came, until they cover its total. What the order owed before it is paid first.
 *
 * The line belongs to the moment the total was covered, and is worked out as of that moment, so the paper reads the same
 * for good: a later charge, payment, refund or second note never changes it, nor does a payment it names that bounces
 * or is taken back afterwards. One taken back before that moment never counted. Null while the total isn't covered.
 */
export function supplementaryPaymentLine(
	{
		paidAhead,
		totalINR,
		createdAt,
	}: Pick<DebitNote, 'totalINR' | 'createdAt'> & Required<Pick<DebitNote, 'paidAhead'>>,
	order: Pick<Order, 'history'> | null,
	payments: readonly OrderPayment[],
): string | null {
	if (paidAhead.amountINR >= totalINR)
		return paidAhead.payments.length ? paidWords(paidAhead.payments, totalINR) : null;
	const money = oldestFirst(
		order,
		payments.filter((payment) => paymentCameIn(payment.state) || payment.voided),
	).map((one) => ({ ...one, goneAt: one.payment.voided?.at ?? null }));
	const later = money.filter(({ at }) => at > createdAt);
	// Only money coming in can cover it, so each arrival is the one moment to look at.
	for (const { at: moment } of later) {
		const gone = (goneAt: string | null) => goneAt !== null && goneAt <= moment;
		// Money from before the note that was taken back since: the order owes that much again, its oldest bill last paid.
		const lost = money.filter(
			({ at, goneAt }) => at <= createdAt && gone(goneAt) && (goneAt as string) > createdAt,
		);
		const lostPaise = lost.reduce((sum, { payment }) => sum + paise(payment.amountINR), 0);
		const ahead = paise(paidAhead.amountINR) - lostPaise;
		const covering =
			ahead > 0
				? paidAhead.payments.filter((one) => !lost.some(({ payment }) => payment.id === one.paymentId))
				: [];
		let before = paise(paidAhead.owedBeforeINR) + Math.max(-ahead, 0);
		let left = paise(totalINR) - Math.max(ahead, 0);
		for (const { payment, at, goneAt } of later) {
			if (left <= 0 || at > moment) break;
			if (gone(goneAt)) continue;
			const rest = paise(payment.amountINR) - before;
			before = Math.max(-rest, 0);
			if (rest <= 0) continue;
			covering.push(paperPayment(payment));
			left -= rest;
		}
		if (left <= 0) return paidWords(covering, totalINR);
	}
	return null;
}

/**
 * The Payment line of a debit note as it prints, its order's payments read now. Only an extra charge's note keeps what was
 * paid ahead; every other debit note, and one made before that was kept, has no line and nothing is read for it.
 */
export async function notePaymentLine(
	{ paidAhead, ...note }: DebitNote,
	stores: {
		orders: Pick<AdminOrderRepository, 'findById'>;
		payments: Pick<OrderPaymentRepository, 'listByOrder'>;
	},
): Promise<string | null> {
	if (!paidAhead) return null;
	const order = await stores.orders.findById(note.orderId);
	return supplementaryPaymentLine({ ...note, paidAhead }, order, await stores.payments.listByOrder(note.orderId));
}
