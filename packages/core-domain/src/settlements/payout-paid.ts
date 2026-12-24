import type { OrderPayment, SettlementRow, SettlementRowBeyond } from '@saha-textile/contracts';

/**
 * Whether a payout row pays a payment more than is left of it (audit C-13): the same payment met in two payouts is
 * either the gateway's mistake, a file imported by mistake or a payment paid again after a dispute was won, so a person
 * says which before it is booked.
 *
 * What was paid out so far is always added up from the payouts in the books, when it is asked; it is never kept on the
 * payment. Only what rows PAY counts (their gross): a refund or a chargeback taken out of a later payout pays nothing,
 * so it is never a second payment, and a payment paid out in parts is right until the parts come to more than the whole.
 */

/** What a payout row would pay beyond its payment, in the payment's own currency (rupees when its rate isn't known). */
export type PaidBeyond = Omit<SettlementRowBeyond, 'by'>;

type Payment = Pick<OrderPayment, 'amountINR' | 'currency' | 'amount' | 'expected'>;

/** What one row of a payout in the books paid of an order payment. */
export interface PaidByPayout {
	paymentId: string;
	paise: number;
	provider: string;
	payoutReference: string;
	date: string;
}

/** The smallest parts one unit of a currency has: 100 paise, 100 cents, 1 yen, 1,000 fils. */
function partsOf(currency: string): number {
	const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
	return 10 ** Number(digits);
}

/** A payment beside the rupees a payout file pays it in. */
interface Measure {
	currency: string;
	/** The whole payment in its currency's smallest parts. */
	whole: number;
	parts: number;
	/** The rupees the whole payment came to at the gateway's own rate. */
	worthPaise: number;
	/** Whether the gateway told that rate. */
	known: boolean;
	/** Rupees of the file read back into the payment's currency. */
	own: (paise: number) => number;
}

/**
 * A payment in another currency is turned into rupees by the gateway at its own rate, not the order's, so the file's
 * rupees are read back into the payment's currency at that rate (its rupee value and the exchange result it was recorded
 * with) and compared there, to its smallest part. A payment whose rate the gateway never told is compared in rupees.
 */
function measure(payment: Payment): Measure {
	const rupeesPaise = Math.round(payment.amountINR * 100);
	// What the gateway's own rate brought above or below the order's rupees; undefined when it never told its rate.
	const exchangePaise = payment.currency === 'INR' ? 0 : payment.expected?.exchangePaise;
	const currency = exchangePaise === undefined ? 'INR' : payment.currency;
	const parts = partsOf(currency);
	const whole = currency === 'INR' ? rupeesPaise : Math.round(payment.amount * parts);
	const worthPaise = rupeesPaise + (exchangePaise ?? 0);
	return {
		currency,
		whole,
		parts,
		worthPaise,
		known: exchangePaise !== undefined,
		own: (paise) => (worthPaise > 0 ? Math.round((paise * whole) / worthPaise) : paise),
	};
}

/**
 * `beforePaise`: what standing payouts paid of the payment. `rowPaise`: what this row pays. Both are the file's rupees.
 * A payment whose rate was never told is asked about only once a payout has paid some of it: its first payout says what
 * it came to. Null: nothing beyond the payment.
 */
export function paidBeyond(payment: Payment, beforePaise: number, rowPaise: number): PaidBeyond | null {
	if (rowPaise <= 0) return null;
	const { currency, whole, parts, known, own } = measure(payment);
	if ((!known && beforePaise === 0) || own(beforePaise + rowPaise) <= whole) return null;
	const paid = own(beforePaise);
	return {
		currency,
		amount: whole / parts,
		paid: paid / parts,
		left: Math.max(0, whole - paid) / parts,
		pays: own(rowPaise) / parts,
	};
}

/**
 * What a gateway still has to pay out of a payment, in rupees at its own rate: nothing once it paid the whole of it, to
 * the smallest part of its currency, less what was refunded meanwhile (a gateway pays the rest only). A payment whose
 * rate was never told is whole with its first payout.
 */
export function stillToPayOut(payment: Payment & Pick<OrderPayment, 'refundedINR'>, paidPaise: number): number {
	const { whole, worthPaise, known, own } = measure(payment);
	if (paidPaise <= 0) return worthPaise;
	if (!known || own(paidPaise) >= whole) return 0;
	return Math.max(0, worthPaise - paidPaise - Math.round((payment.refundedINR ?? 0) * 100));
}

/** Payments a gateway has not paid out, or only in part: each with what it paid and what is still to come, in rupees. */
export function stillWaiting<P extends Payment & Pick<OrderPayment, 'id' | 'refundedINR'>>(
	payments: readonly P[],
	paidOut: readonly PaidByPayout[],
): { payment: P; paidPaise: number; leftPaise: number }[] {
	const paid = new Map<string, number>();
	for (const entry of paidOut) paid.set(entry.paymentId, (paid.get(entry.paymentId) ?? 0) + entry.paise);
	return payments
		.map((payment) => {
			const paidPaise = paid.get(payment.id) ?? 0;
			return { payment, paidPaise, leftPaise: stillToPayOut(payment, paidPaise) };
		})
		.filter((waiting) => waiting.leftPaise > 0);
}

/**
 * The rows of new payouts that pay a payment beyond what is left of it, payout by payout in the order they are booked:
 * each is asked with what the payouts in the books paid (`earlier`) and what the rows before it in the file pay. One
 * entry for each row; null: nothing beyond.
 */
export function rowsPaidBeyond(
	payouts: readonly {
		payoutReference: string;
		date: string;
		rows: readonly Pick<SettlementRow, 'paymentId' | 'grossPaise'>[];
	}[],
	provider: string,
	payments: ReadonlyMap<string, Payment>,
	earlier: readonly PaidByPayout[],
): (SettlementRowBeyond | null)[][] {
	const paid = new Map<string, PaidByPayout[]>();
	const add = (entry: PaidByPayout) => paid.set(entry.paymentId, [...(paid.get(entry.paymentId) ?? []), entry]);
	earlier.forEach(add);
	return payouts.map(({ payoutReference, date, rows }) =>
		rows.map(({ paymentId, grossPaise }) => {
			const payment = paymentId ? payments.get(paymentId) : undefined;
			if (!paymentId || !payment || grossPaise <= 0) return null;
			const before = paid.get(paymentId) ?? [];
			const beyond = paidBeyond(
				payment,
				before.reduce((sum, entry) => sum + entry.paise, 0),
				grossPaise,
			);
			add({ paymentId, paise: grossPaise, provider, payoutReference, date });
			return (
				beyond && {
					...beyond,
					by: before.map((entry) => ({
						provider: entry.provider,
						payoutReference: entry.payoutReference,
						date: entry.date,
					})),
				}
			);
		}),
	);
}
