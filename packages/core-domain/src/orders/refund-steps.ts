import type { RefundVoucher, RefundVoucherAction, RefundVoucherStatus } from '@saha-textile/contracts';

import type { RefundRecord } from '../ports/payment-gateway.port';

/**
 * How a refund voucher moves, and what may be done to it (audit verdict, 23 Dec 2026: RR-01 to RR-04, A-50, A-76).
 *
 * Intent first, then the gateway, then the answer: a voucher is saved "to send" with the order's change and the
 * payment's cap in one transaction; only then is its gateway asked, with the voucher's own reference; the answer is
 * saved on that voucher alone. Whatever fails, the voucher says where it stopped and is resumed from its own row.
 */

/**
 * The key of a refund event, unique with the payment in the database ("one refund voucher per payment and refund
 * event"). Each names the thing that can happen once: an order is cancelled once; one press of Cancel pieces is the
 * order's revision it was pressed on; held money is one record per order (its `since`); a gift card is given back once;
 * an automatic refund is the shop's own gateway reference for it.
 */
export const refundEvent = {
	cancel: (orderId: string): string => `cancel:${orderId}`,
	/** The part of a cancel set off against the business account's unpaid invoices: its own voucher on the payment. */
	cancelSetOff: (orderId: string): string => `cancel:${orderId}:set_off`,
	pieces: (orderId: string, revision: number): string => `pieces:${orderId}~${revision}`,
	held: (orderId: string, since: string): string => `held:${orderId}:${since}`,
	giftCard: (cardId: string): string => `gift_card:${cardId}`,
	automatic: (reference: string): string => `auto:${reference}`,
} as const;

type Voucher = Pick<RefundVoucher, 'how' | 'status'>;

/** Ways that are paid by hand: nothing outside our own books has to answer. */
const BY_HAND: ReadonlySet<RefundVoucher['how']> = new Set(['bank_transfer', 'upi', 'cash', 'card_machine']);

/** Money that goes back only to itself (wallet, gift card) or stays on the business account (set-off). */
const TO_ITSELF: ReadonlySet<RefundVoucher['how']> = new Set(['wallet', 'gift_card', 'set_off']);

/**
 * The actions a voucher offers, for the API and the screens alike:
 * - `send`: a voucher still "to send" is sent (a gateway is asked, or the entry is posted).
 * - `ask_gateway`: a gateway voucher the gateway refused or never answered is asked again, with the same reference.
 * - `pay_by_bank`: only once the gateway has answered that it made no refund (refused), or for a voucher that was to be
 *   paid by hand and has not been posted. Never while the gateway's answer is unknown; never for wallet, gift card or
 *   set-off money (RR-03, RR-04).
 * A voucher whose money has gone (refunded, or kept by set-off) offers nothing.
 */
export function refundVoucherActions(voucher: Voucher): RefundVoucherAction[] {
	if (voucher.status === 'refunded' || voucher.status === 'kept') return [];
	if (TO_ITSELF.has(voucher.how)) return voucher.status === 'to_send' ? ['send'] : [];
	if (BY_HAND.has(voucher.how)) return voucher.status === 'to_send' ? ['send', 'pay_by_bank'] : [];
	if (voucher.status === 'to_send') return ['send'];
	if (voucher.status === 'failed') return ['ask_gateway', 'pay_by_bank'];
	return ['ask_gateway'];
}

/** What the gateway's own refund list says about one of our refunds. */
export type RefundLookup =
	/** The gateway holds the refund and has made it (or is making it). */
	| 'made'
	/** The gateway holds the refund and did not make it (failed or declined). */
	| 'not_made'
	/** The gateway holds the refund and has not decided (under review). */
	| 'undecided'
	/** The gateway was really asked and holds no refund with this reference. */
	| 'none'
	/** The gateway could not be asked, or its answer could not be read. */
	| 'unknown';

/** Reads the gateway's refund list for our reference. `records` is null when the gateway could not be asked. */
export function refundLookup(records: readonly RefundRecord[] | null, reference: string): RefundLookup {
	if (!records) return 'unknown';
	const own = records.filter((record) => record.refundReference === reference);
	if (!own.length) return 'none';
	if (own.some((record) => record.state === 'completed' || record.state === 'pending')) return 'made';
	if (own.some((record) => record.state === 'review')) return 'undecided';
	return 'not_made';
}

/**
 * Why a voucher may not be paid by bank transfer now, or null when it may. For a gateway voucher still to send or
 * waiting, `lookup` is what the gateway's refund list said when it was read for this request: only "none exists" or
 * "not made" lets the bank transfer through (owner's rule: bank transfer never on an unanswered gateway refund).
 */
export function payByBankRefusal(
	voucher: Voucher,
	lookup: RefundLookup | null,
):
	| `refund_voucher_${'already_refunded' | 'set_off' | 'to_balance' | 'gateway_refunded' | 'gateway_unanswered'}`
	| null {
	if (voucher.status === 'refunded' || voucher.status === 'kept') return 'refund_voucher_already_refunded';
	if (voucher.how === 'set_off') return 'refund_voucher_set_off';
	if (TO_ITSELF.has(voucher.how)) return 'refund_voucher_to_balance';
	if (BY_HAND.has(voucher.how)) return voucher.status === 'to_send' ? null : 'refund_voucher_already_refunded';
	if (voucher.status === 'failed') return null;
	if (lookup === 'none' || lookup === 'not_made') return null;
	return lookup === 'made' ? 'refund_voucher_gateway_refunded' : 'refund_voucher_gateway_unanswered';
}

/**
 * The voucher's status after the gateway was asked to refund. `accepted`: the money is going back. `refused`: no refund
 * was made. `duplicate`: the gateway already holds this reference, so its refund list says what became of it. No answer
 * (`null`): asked, outcome unknown, so it waits; it is never read as a refusal.
 */
export function statusAfterAsking(
	outcome: 'accepted' | 'duplicate' | 'refused' | null,
	lookup: RefundLookup | null,
): RefundVoucherStatus {
	if (outcome === 'accepted') return 'refunded';
	if (outcome === 'refused') return 'failed';
	if (outcome === 'duplicate') return statusAfterLookup(lookup ?? 'unknown') ?? 'waiting_for_gateway';
	return 'waiting_for_gateway';
}

/**
 * The voucher's status after only reading the gateway's refund list, or null when the list settles nothing and the
 * refund has to be asked for again ("none": the gateway never got it).
 */
export function statusAfterLookup(lookup: RefundLookup): RefundVoucherStatus | null {
	if (lookup === 'made') return 'refunded';
	if (lookup === 'not_made') return 'failed';
	if (lookup === 'none') return null;
	return 'waiting_for_gateway';
}

/* ------------------------------------------------------------------ refunds still waiting for their gateway (L-09) */

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

type WaitingVoucher = Pick<RefundVoucher, 'how' | 'status' | 'askedAt' | 'createdAt' | 'updatedAt'>;

/** A refund whose gateway owes an answer: asked and not answered, or saved "to send" and never sent. */
export function waitsForGateway(voucher: Pick<RefundVoucher, 'how' | 'status'>): boolean {
	return voucher.how === 'gateway' && (voucher.status === 'waiting_for_gateway' || voucher.status === 'to_send');
}

/**
 * A refund the system goes on with by itself: its gateway owes an answer, or it was saved "to send" and the server
 * stopped before it was sent, whichever way its money goes (the wallet, a gift card, a set-off, money paid by hand).
 */
export function refundUnfinished(voucher: Pick<RefundVoucher, 'how' | 'status'>): boolean {
	return voucher.status === 'to_send' || waitsForGateway(voucher);
}

/**
 * Whether an unfinished refund is due to be gone on with: `afterMinutes` (Settings › Orders, `refundReaskAfterMinutes`)
 * have passed since its gateway was last asked or, for one never sent, since its voucher was last saved.
 */
export function refundReaskDue(voucher: WaitingVoucher, now: Date, afterMinutes: number): boolean {
	return refundUnfinished(voucher) && now.getTime() - lastAskedMs(voucher) >= afterMinutes * MINUTE_MS;
}

/** When a waiting refund's gateway was last asked; for one never sent, when its voucher was last saved. */
function lastAskedMs(voucher: WaitingVoucher): number {
	return Date.parse(voucher.status === 'to_send' ? voucher.updatedAt : (voucher.askedAt ?? voucher.createdAt));
}

/** The refund left alone the longest first, so a round that is stopped has always begun with the ones owed most. */
export function byLongestUnasked(a: WaitingVoucher, b: WaitingVoucher): number {
	return lastAskedMs(a) - lastAskedMs(b);
}

/** Whole days a waiting refund has gone without an answer, counted from when its voucher was made. */
export function daysWithoutAnswer(voucher: Pick<RefundVoucher, 'createdAt'>, now: Date): number {
	return Math.max(0, Math.floor((now.getTime() - Date.parse(voucher.createdAt)) / DAY_MS));
}
