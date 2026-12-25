import type { OrderBalance, OrderPayment, PaymentRequestStatus } from '@saha-textile/contracts';

import { roundMoney } from '../pricing/money';

import { smsDestination } from './order-notices';

/**
 * Payment policies for admin orders (brief K1–K3, K7, K9, K10; ck01–ck08, oo03–oo07, pl01–pl05).
 */

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (amount: number): number => roundMoney(amount);

/* ---------------------------------------------------------------------------------------------- */
/* Manual payments (K3)                                                                            */
/* ---------------------------------------------------------------------------------------------- */

/** The amount Record payment opens with: what is due now, in rupees, without the PayPal markup. */
export function manualPaymentPrefill(balance: OrderBalance): number {
	return balance.dueINR;
}

/** What a typed amount does to the order: pays it up, leaves the rest due, or pays ahead. */
export function manualPaymentEffect(
	balance: OrderBalance,
	amountINR: number,
): { kind: 'paysUp' } | { kind: 'leavesDue'; dueINR: number } | { kind: 'paysAhead'; aheadINR: number } {
	const due = balance.dueINR;
	if (Math.abs(amountINR - due) < 0.005) return { kind: 'paysUp' };
	if (amountINR < due) return { kind: 'leavesDue', dueINR: round2(due - amountINR) };
	return { kind: 'paysAhead', aheadINR: round2(amountINR - due + balance.paidAheadINR) };
}

/* ---------------------------------------------------------------------------------------------- */
/* Payment requests (K1, K2, K10)                                                                  */
/* ---------------------------------------------------------------------------------------------- */

export type RequestRefusal = 'nothingDue' | 'moreThanDue' | 'wholeRupees' | 'noGateway' | 'noContact';

/**
 * An online request is never for more than is due (oo07). The whole-rupee rule (owner, 19 Dec 2026): a link for all
 * that is due asks for exactly that; a part amount typed by staff is whole rupees. `typed`: false for a request the
 * system makes for the rest of another (a wallet part-payment), which keeps that link's own figures.
 */
export function checkRequestAmount(balance: OrderBalance, amountINR: number, typed = true): RequestRefusal | null {
	if (balance.dueINR <= 0) return 'nothingDue';
	if (amountINR > balance.dueINR + 0.005) return 'moreThanDue';
	const paise = Math.round(amountINR * 100);
	if (typed && paise % 100 !== 0 && paise !== Math.round(balance.dueINR * 100)) return 'wholeRupees';
	return null;
}

/** The request's expiry: now plus the link validity (Saha Textile: 7 days). */
export function requestExpiry(now: Date, validDays: number): string {
	return new Date(now.getTime() + validDays * 86_400_000).toISOString();
}

/** £ and $ links (owner, 1 Dec): one price for a fixed number of hours from the moment it is sent. */
export function requestExpiryHours(now: Date, hours: number): string {
	return new Date(now.getTime() + hours * 3_600_000).toISOString();
}

const IST_MS = 5.5 * 3_600_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** An instant as India writes it on the link (Q1 A): `2 Dec 2026, 17:11`. */
export function indiaDateTime(iso: string): string {
	const at = new Date(Date.parse(iso) + IST_MS);
	const time = `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`;
	return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}, ${time}`;
}

/**
 * The note on a £/$ link's PayPal request (brief L4; PayPal shows it as typed, in English): how long it is open, until
 * when in India time, and what happens after.
 */
export function foreignLinkNote(orderNumber: string, hours: number, expiresAt: string): string {
	return (
		`Order ${orderNumber}. This request is open for ${hours} hours, until ${indiaDateTime(expiresAt)} India time. ` +
		"If it isn't paid by then, it is cancelled; ask us and we'll send a new one straight away."
	);
}

/** A request that is still usable now. */
export function isRequestActive(request: { status: PaymentRequestStatus; expiresAt: string }, now: Date): boolean {
	return request.status === 'active' && Date.parse(request.expiresAt) > now.getTime();
}

/** A request the buyer can pay now, or one being made at its gateway this moment: the order has a link, or is getting one. */
export function isRequestOpen(request: { status: PaymentRequestStatus; expiresAt: string }, now: Date): boolean {
	return request.status === 'making' || isRequestActive(request, now);
}

/**
 * The open requests that ask for more than their order still owes (delivery charges brief SC6: a request is never for
 * more than is due). `dueINR` is nothing for a cancelled order, so its links all end with it. What a request has
 * already brought in counts as paid on it.
 */
export function requestsBeyondDue<T extends { id: string; status: PaymentRequestStatus; amountINR: number }>(
	requests: readonly T[],
	payments: readonly Pick<OrderPayment, 'amountINR' | 'gateway'>[],
	dueINR: number,
): T[] {
	return requests.filter((request) => {
		if (request.status !== 'active' && request.status !== 'making') return false;
		const paid = payments
			.filter((payment) => payment.gateway?.requestId === request.id)
			.reduce((sum, payment) => sum + payment.amountINR, 0);
		return roundMoney(request.amountINR - paid) > dueINR;
	});
}

/** How long a request the gateway gave no answer about is left before it is looked up there, and between looks. */
export const REQUEST_MAKING_ASK_MS = 2 * 60_000;
/** After this long a request the gateway holds no trace of was never made. */
export const REQUEST_MAKING_GIVE_UP_MS = 10 * 60_000;
/** How often a gateway is asked about a link that has ended here and can still be paid there. */
export const REQUEST_ASK_AGAIN_MS = 30 * 60_000;
/** The last ask comes this long after the gateway's own link ended: a payment made at its last minute is seen too. */
export const REQUEST_LAST_ASK_AFTER_MS = 10 * 60_000;

/**
 * When a request that has ended here is asked about next. A gateway that stops requests (`stops`) is asked every half hour
 * until it has stopped this one. One that can't keeps its own link payable for the days it was made for, whatever ended
 * the request here: it is asked every half hour until then, once more just after, then never (null).
 */
export function nextRequestAsk(request: { expiresAt: string }, stops: boolean, now: Date): string | null {
	const next = now.getTime() + REQUEST_ASK_AGAIN_MS;
	if (stops) return new Date(next).toISOString();
	const last = Date.parse(request.expiresAt) + REQUEST_LAST_ASK_AFTER_MS;
	return now.getTime() >= last ? null : new Date(Math.min(next, last)).toISOString();
}

/**
 * The request our forwarding link leads to: the newest active request of the order. A replaced
 * request forwards to its replacement, so a link sent earlier still works after a part payment
 * changed the amount (K1).
 */
export function currentRequest<
	T extends {
		id: string;
		status: PaymentRequestStatus;
		expiresAt: string;
		createdAt: string;
		replacedBy: string | null;
	},
>(requests: readonly T[], linked: T, now: Date): T | null {
	let at: T | undefined = linked;
	const seen = new Set<string>();
	while (at && at.status === 'replaced' && at.replacedBy && !seen.has(at.id)) {
		seen.add(at.id);
		at = requests.find((request) => request.id === at?.replacedBy);
	}
	return at && isRequestActive(at, now) ? at : null;
}

/**
 * Whether our own SMS can go to this mobile: any country (owner, 24 Dec 2026, replacing pr01's Indian numbers only),
 * by the same check as order messages (`smsDestination`).
 */
export function canSendSms(mobile: { countryCallingCode: string; number: string } | null): boolean {
	return !!mobile && smsDestination(`+${mobile.countryCallingCode}${mobile.number}`) !== null;
}

/** K2: a foreign-currency request to a buyer billed in India (PayPal India takes payers outside India only). */
export function warnIndiaBillingForeignCurrency(
	billingCountry: string,
	currency: string,
	homeCountry = 'IN',
	homeCurrency = 'INR',
): boolean {
	return billingCountry === homeCountry && currency !== homeCurrency;
}

/* ---------------------------------------------------------------------------------------------- */
/* Credit and standing (K9)                                                                        */
/* ---------------------------------------------------------------------------------------------- */

export type CreditRefusal = 'creditOnHold' | 'blocked' | 'overLimit' | 'accountsOff';

export interface CreditCheckInput {
	standing: 'active' | 'creditOnHold' | 'blocked';
	limitINR: number;
	/** What the business owes us on account now. */
	outstandingINR: number;
	orderINR: number;
	businessAccounts: boolean;
}

export interface CreditCheck {
	availableINR: number;
	refusal: CreditRefusal | null;
	/** By how much the order goes over the limit, when it does. */
	overByINR: number;
}

/** Whether an order may go on account: enforced on the server; over the limit only with the override. */
export function checkCredit(input: CreditCheckInput): CreditCheck {
	const availableINR = round2(input.limitINR - input.outstandingINR);
	const overByINR = round2(Math.max(0, input.orderINR - availableINR));
	if (!input.businessAccounts) return { availableINR, refusal: 'accountsOff', overByINR };
	if (input.standing === 'blocked') return { availableINR, refusal: 'blocked', overByINR };
	if (input.standing === 'creditOnHold') return { availableINR, refusal: 'creditOnHold', overByINR };
	if (overByINR > 0) return { availableINR, refusal: 'overLimit', overByINR };
	return { availableINR, refusal: null, overByINR: 0 };
}

/** A blocked business can't order at all; credit on hold still orders when paid (bz05). */
export function canOrderAtAll(standing: 'active' | 'creditOnHold' | 'blocked'): boolean {
	return standing !== 'blocked';
}

/** The due date of an order on account: the order day plus the business's credit days. */
export function onAccountDueDate(orderDay: string, creditDays: number): string {
	const date = new Date(`${orderDay}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + creditDays);
	return date.toISOString().slice(0, 10);
}

/* ---------------------------------------------------------------------------------------------- */
/* Set-off between a business's two accounts (K5, so01–so04)                                       */
/* ---------------------------------------------------------------------------------------------- */

export type SetOffRefusal =
	'notAllowed' | 'agreementExpired' | 'agreementNotYetSigned' | 'moreThanSmallerBalance' | 'nothingToSetOff';

export interface SetOffCheckInput {
	setting: { mode: 'never' } | { mode: 'agreement'; signedOn: string; validUntil: string | null };
	basis: 'standingAgreement' | 'oneOff';
	/** The day the one-off agreement was signed. */
	oneOffSignedOn?: string;
	receivableINR: number;
	payableINR: number;
	amountINR: number;
	/** The set-off's own day, never today: an agreement that has ended since still covers a set-off dated inside it. */
	on: string;
}

/** At most the smaller of the two balances, only under a written agreement (standing or one-off). */
export function checkSetOff(input: SetOffCheckInput): SetOffRefusal | null {
	const limit = Math.min(input.receivableINR, input.payableINR);
	if (limit <= 0) return 'nothingToSetOff';
	if (input.oneOffSignedOn && input.oneOffSignedOn > input.on) return 'agreementNotYetSigned';
	if (input.basis === 'standingAgreement') {
		if (input.setting.mode !== 'agreement') return 'notAllowed';
		if (input.setting.signedOn > input.on) return 'agreementNotYetSigned';
		if (input.setting.validUntil && input.setting.validUntil < input.on) return 'agreementExpired';
	}
	if (input.amountINR > limit + 0.005) return 'moreThanSmallerBalance';
	return null;
}

/**
 * How a receipt on account settles orders: the oldest open orders first unless staff split it by
 * hand (bz06). Returns each order's share and anything left over (kept on the account).
 */
export function allocateReceipt(
	openOrders: ReadonlyArray<{ orderId: string; dueINR: number; placedAt: string }>,
	amountINR: number,
): { allocations: Array<{ orderId: string; amountINR: number }>; unallocatedINR: number } {
	let left = amountINR;
	const allocations: Array<{ orderId: string; amountINR: number }> = [];
	for (const order of [...openOrders].sort((a, b) => a.placedAt.localeCompare(b.placedAt))) {
		if (left <= 0) break;
		const share = round2(Math.min(left, order.dueINR));
		if (share > 0) {
			allocations.push({ orderId: order.orderId, amountINR: share });
			left = round2(left - share);
		}
	}
	return { allocations, unallocatedINR: round2(Math.max(0, left)) };
}

export type ReceiptSplitRefusal = 'unknownOrder' | 'moreThanDue' | 'moreThanReceipt';

/**
 * A split staff changed by hand (bz06): each share must be one of the business's open orders and no
 * more than it owes, and together no more than the receipt. What is left stays on the account.
 */
export function checkReceiptSplit(
	openOrders: ReadonlyArray<{ orderId: string; dueINR: number }>,
	allocations: ReadonlyArray<{ orderId: string; amountINR: number }>,
	amountINR: number,
): ReceiptSplitRefusal | null {
	const due = new Map(openOrders.map((order) => [order.orderId, order.dueINR]));
	for (const share of allocations) {
		const owed = due.get(share.orderId);
		if (owed === undefined) return 'unknownOrder';
		if (share.amountINR > owed + 0.005) return 'moreThanDue';
	}
	const total = allocations.reduce((sum, share) => sum + share.amountINR, 0);
	return total > amountINR + 0.005 ? 'moreThanReceipt' : null;
}

/** The euro countries among PayPal's payers. */
const EURO_COUNTRIES = new Set([
	'AT',
	'BE',
	'HR',
	'CY',
	'EE',
	'FI',
	'FR',
	'DE',
	'GR',
	'IE',
	'IT',
	'LV',
	'LT',
	'LU',
	'MT',
	'NL',
	'PT',
	'SK',
	'SI',
	'ES',
]);
const COUNTRY_CURRENCY: Readonly<Record<string, string>> = {
	US: 'USD',
	GB: 'GBP',
	CA: 'CAD',
	AU: 'AUD',
	SG: 'SGD',
	NZ: 'NZD',
};

/**
 * The currency the picker lists first for a buyer billed in this country (S5/S7; shop04, shop09):
 * their own when the shop sells in it, else US dollars, else the first one on sale.
 */
export function firstCurrencyFor(countryCode: string, enabled: readonly string[]): string | null {
	const code = countryCode.toUpperCase();
	const own = EURO_COUNTRIES.has(code) ? 'EUR' : COUNTRY_CURRENCY[code];
	if (own && enabled.includes(own)) return own;
	if (enabled.includes('USD')) return 'USD';
	return enabled.find((currency) => currency !== 'INR') ?? null;
}
