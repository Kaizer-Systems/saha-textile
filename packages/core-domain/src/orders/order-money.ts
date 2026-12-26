import type {
	CreditNote,
	OrderBalance,
	OrderLine,
	OrderPayment,
	PaymentDispute,
	PaymentRecordState,
	RefundVoucher,
	TaxInvoice,
} from '@saha-textile/contracts';

import { gaveBackINR, noteGaveBack } from '../invoicing/credit-note-gave-back';
import { takesPiecesOffOrder } from '../invoicing/credit-note-rules';
import { fromPaise, toPaise } from '../purchasing/money';
import { wholeRupeePaise } from './whole-rupees';

/**
 * The one "order money" rule (audit verdict, 23 Dec 2026: A-38, A-58, A-39, L-06, NA-31, OS-01, OS-08, RR-05, RR-11).
 * From the order's lines, its payments, every refund voucher, every credit note, its lost disputes, the gift cards
 * bought on it and its held-money records, it works out what the order is worth now, what was received, what has gone
 * back, what is on its way back, what is held for the buyer, what is owed back and what the buyer still owes.
 *
 * Pure, in whole paise. Every place that shows or uses these figures reads this rule. The summary an order keeps
 * (`order.balance`, `order.paymentStatus`) is a copy for lists: `orderSummary` below makes it, and the API works it out
 * again in the same transaction as every event that moves an input (a payment, a refund voucher's intent and its
 * answer, a credit note's issue, cancel, refund and undo, a debit note, a lost dispute, an invoice with left-out pieces,
 * held money used or given back, pieces or the order cancelled).
 */

/** Payment states whose money came in. */
const CAME_IN: ReadonlySet<PaymentRecordState> = new Set(['received', 'partRefunded', 'refunded']);

/** A payment whose money came in, whether or not some of it has gone back since. */
export const paymentCameIn = (state: PaymentRecordState): boolean => CAME_IN.has(state);

export type MoneyLine = Pick<OrderLine, 'lineTotalINR' | 'quantity'> & {
	lineId?: string;
	couponINR?: number;
	/** Pieces a stock-out note left out: they stay on the line, never invoiced or sent. */
	leftOut?: readonly { quantity: number }[];
};

export type MoneyPayment = Pick<OrderPayment, 'id' | 'amountINR' | 'state'> & {
	/** Gone back so far, as the payment's own counter keeps it (a Refunded payment counts in full). */
	refundedINR?: number;
	/** Claimed by refund intents so far (the database's cap), when the payment carries it. */
	refundClaimedINR?: number;
};

export type MoneyVoucher = Pick<RefundVoucher, 'paymentId' | 'amountINR' | 'status' | 'reason'> & {
	chargeINR?: number;
};

/** One tax invoice as the rule reads it; `invoiceMoney` makes it from the invoice. */
export interface MoneyInvoice {
	status: TaxInvoice['status'];
	/** What its lines and delivery add up to before its round off. */
	exactINR: number;
	/** The delivery it bills, a split's extra charge included. */
	shippingINR: number;
	/** The order lines it bills; a line is billed once. */
	lineIds: readonly string[];
}

/** One credit note as the rule reads it; `noteMoney` makes it from the note. */
export interface MoneyNote {
	status: CreditNote['status'];
	/** Undone by a debit note. */
	undone: boolean;
	/**
	 * A note for pieces invoiced and then cancelled before they left: a "not sent" credit note (OS-03, OS-04: issued in
	 * the cancel's own step, its goods back in stock), or an older price-adjustment note that cancels pieces. The cancel
	 * already took those pieces off the order's lines, so this note never lowers the order's worth a second time; its
	 * money is owed back from the moment it is made.
	 */
	piecesCancelled: boolean;
	totalINR: number;
	/**
	 * What the note's lines add up to before its own round off (`noteMoney` gives it). A whole-rupee order reads it for
	 * a note that cancelled invoiced pieces, to know what those pieces had added to the order before they left its lines.
	 */
	exactINR?: number;
	/** `due`: issued, not refunded yet. `paid` or `kept`: settled (paid out, set off, or kept on the account). */
	refund: 'due' | 'paid' | 'kept' | null;
	/**
	 * What its refund really gave back, whatever way the money left the order. It stays counted when a debit note undoes
	 * the note: the buyer has the money, so the order owes it again. Left out on a settled refund that does not say.
	 */
	gaveBackINR?: number;
	/** What it kept on the business buyer's own account: gone from the order while the note stands, back when undone. */
	onAccountINR?: number;
}

export interface OrderMoneyInput {
	/** A cancelled order is worth only what it can no longer give back: gift cards bought on it and already spent. */
	cancelled: boolean;
	/**
	 * The order was placed under the whole-rupee rule (owner, 19 Dec 2026; `Order.wholeRupees`): its goods less coupons
	 * plus delivery come to a whole rupee, half up, and so does what it is worth once pieces are left out. An order from
	 * before the rule keeps its paise and is worked out exactly as before.
	 */
	wholeRupees?: boolean;
	lines: readonly MoneyLine[];
	/** The order's own coupon and delivery, as the order keeps them. */
	couponINR: number;
	shippingINR: number;
	/** Delivery money taken off by a free-delivery coupon. */
	deliveryCouponINR?: number;
	/** Gift cards bought on the order, less any undone or given back to the buyer: money for a card, never goods. */
	giftCardsINR?: number;
	payments: readonly MoneyPayment[];
	refundVouchers?: readonly MoneyVoucher[];
	creditNotes?: readonly MoneyNote[];
	/**
	 * The order's tax invoices (`invoiceMoney`). A whole-rupee order's billed lines are read from them, to the paisa, so
	 * its worth is what its papers say. Left out: the lines alone decide, as for an order with no invoice yet.
	 */
	invoices?: readonly MoneyInvoice[];
	/** Lost disputes: what the gateway took of each payment's advance, with no voucher (`close.advanceINR`). */
	disputesLost?: readonly { paymentId: string; advanceINR: number }[];
	/** What the buyer still owes on each lost dispute, for goods already invoiced (`disputeOwedINR`, A-46). */
	owedOnDisputesINR?: readonly number[];
	/** Held money used on the buyer's other orders (each a `heldMoney` payment there). */
	heldUsedINR?: number;
}

export interface PaymentMoney {
	id: string;
	receivedINR: number;
	/** Gone back on this payment: its vouchers refunded or set off, a lost dispute's part, or its own counter. */
	goneBackINR: number;
	/** Claimed by every refund intent on it (vouchers in any state; the database's cap when it is higher). */
	claimedINR: number;
	/** What a new refund may still take from this payment. */
	leftINR: number;
}

export interface OrderMoney {
	goodsINR: number;
	couponINR: number;
	shippingINR: number;
	giftCardsINR: number;
	/**
	 * Goods less coupons, plus delivery and gift cards: the order as placed (and as its lines stand). For a
	 * whole-rupee order the goods, coupons and delivery together are rounded to the rupee first.
	 */
	totalINR: number;
	/**
	 * The paise the whole-rupee rule added (+) or took off (−): what the order comes to now (after left-out pieces)
	 * less its exact goods, coupons and delivery. The Summary's "Round off" row; 0 for an order from before the rule.
	 */
	roundOffINR: number;
	/**
	 * What the order's tax invoices come to together once every piece is decided: its goods less coupons and left-out
	 * pieces, plus delivery (and the pieces a credit note cancelled after their invoice), in whole rupees for a
	 * whole-rupee order, its billed lines read from their invoices.
	 */
	invoicesINR: number;
	/** Pieces left out by stock-out notes, at what was paid for them. */
	leftOutINR: number;
	/** Credit notes in force that left the lines untouched (returns, price cuts, parcels back or lost). */
	creditedINR: number;
	/** What the order is worth now: total less left-out pieces and credit notes; a cancelled order, its kept cards. */
	worthINR: number;
	receivedINR: number;
	/** Money that has left: vouchers refunded or set off, what credit notes really gave back, disputes. */
	goneBackINR: number;
	/** Held money used on the buyer's other orders. */
	usedElsewhereINR: number;
	/** Owed back and already on a document: vouchers to send, waiting or refused, and credit notes not refunded yet. */
	onItsWayINR: number;
	/** Of that, the credit notes' part: only what was received can be refunded (A-58). */
	notesRefundableINR: number;
	/** What is left of the credit notes whose refund is still open, before that cap; 0 when none is. */
	notesWaitingINR: number;
	/** Money for left-out pieces, held for the buyer until it is given back or used on another order. */
	heldINR: number;
	/** Everything the order holds above its worth: on its way, held, and `toRefundINR`. */
	owedBackINR: number;
	/** Owed back with no document yet: what a cancel or a cancel of pieces gives back now. */
	toRefundINR: number;
	/** What the buyer still owes. */
	dueINR: number;
	/**
	 * A-46: owed on lost disputes, for invoiced goods whose payment the gateway took back. Collected on the dispute, never
	 * by a payment on the order, so `dueINR` leaves it out; the order's payment status counts it.
	 */
	disputeOwedINR: number;
	payments: PaymentMoney[];
}

/** A line's money for some of its pieces, after its coupon share, in paise; all of them take the whole line. */
function piecesPaise(line: MoneyLine, quantity: number): number {
	const total = toPaise(line.lineTotalINR) - toPaise(line.couponINR ?? 0);
	return quantity >= line.quantity ? total : Math.round((total * quantity) / line.quantity);
}

/** The pieces of a line that a stock-out note left out, at what was paid for them. */
export const leftOutPaise = (line: MoneyLine): number =>
	piecesPaise(
		line,
		(line.leftOut ?? []).reduce((count, piece) => count + piece.quantity, 0),
	);

const voucherPaise = (voucher: MoneyVoucher): number => toPaise(voucher.amountINR) + toPaise(voucher.chargeINR ?? 0);

/** A voucher whose money has left the order: paid back, or set off against what the buyer owed elsewhere. */
const settled = (voucher: MoneyVoucher): boolean => voucher.status === 'refunded' || voucher.status === 'kept';

/**
 * A credit note as the rule reads it. Older notes for cancelled pieces are known by their reason. A note "kept on the
 * account" is settled only for a buyer who has an account (a business); for a person nothing was kept anywhere, so its
 * refund is still due (F-17).
 */
export function noteMoney(
	note: Pick<CreditNote, 'status' | 'kind' | 'reason' | 'debitNoteId' | 'totalINR' | 'refund'> & {
		lines: readonly { piecesCancelled?: number }[];
		roundOffINR?: number;
	},
	buyerHasAccount = true,
): MoneyNote {
	const status = note.refund?.status ?? null;
	const refund = status === 'kept' && !note.refund?.method && !buyerHasAccount ? 'due' : status;
	const back = refund === 'due' && status !== 'due' ? [] : noteGaveBack(note.refund);
	return {
		status: note.status,
		undone: !!note.debitNoteId,
		piecesCancelled: takesPiecesOffOrder(note),
		totalINR: note.totalINR,
		...(note.roundOffINR === undefined
			? {}
			: { exactINR: fromPaise(toPaise(note.totalINR) - toPaise(note.roundOffINR)) }),
		refund,
		...(back
			? {
					gaveBackINR: gaveBackINR(back.filter((one) => one.way !== 'account')),
					onAccountINR: gaveBackINR(back, ['account']),
				}
			: {}),
	};
}

/** A tax invoice as the rule reads it. */
export const invoiceMoney = (
	invoice: Pick<TaxInvoice, 'status' | 'totalINR' | 'roundOffINR' | 'shippingINR'> & {
		lines: readonly Pick<TaxInvoice['lines'][number], 'lineId'>[];
	},
): MoneyInvoice => ({
	status: invoice.status,
	exactINR: fromPaise(toPaise(invoice.totalINR) - toPaise(invoice.roundOffINR)),
	shippingINR: invoice.shippingINR,
	lineIds: invoice.lines.map((line) => line.lineId),
});

/** From this much apart, the lines and the papers differ by more than the paise of shared-out amounts. */
const SHARES_APART_PAISE = 100;

/**
 * What a whole-rupee order's goods and delivery come to exactly, its left-out pieces off: its billed lines at what
 * their tax invoices bill, the rest at the order's own figures. The lines alone can say a paisa or two less or more: a
 * line whose pieces were cancelled after its invoice keeps a rounded share, and its credit note takes a rounded share
 * of its own. Across 50 paise that is a whole rupee between what the buyer paid and the papers. `linesPaise` is what
 * the lines say; it stands when there is no invoice, or when the two are a rupee or more apart: then a piece left the
 * order with no paper for it (its credit note was taken back), which is not a matter of shares.
 */
function billedPaise(input: OrderMoneyInput, linesPaise: number, shipping: number, coupon: number): number {
	const issued = (input.invoices ?? []).filter((invoice) => invoice.status === 'issued');
	if (!issued.length) return linesPaise;
	const billed = new Set(issued.flatMap((invoice) => invoice.lineIds));
	const invoiced = issued.reduce((sum, invoice) => sum + toPaise(invoice.exactINR), 0);
	const delivered = issued.reduce((sum, invoice) => sum + toPaise(invoice.shippingINR), 0);
	const rest = input.lines
		.filter((line) => !line.lineId || !billed.has(line.lineId))
		.reduce((sum, line) => sum + piecesPaise(line, line.quantity) - leftOutPaise(line), 0);
	// An order coupon that is not wholly on its lines comes off the order, as its total reads it.
	const loose = coupon - input.lines.reduce((sum, line) => sum + toPaise(line.couponINR ?? 0), 0);
	const papers = invoiced + rest + (shipping - delivered) - loose;
	return Math.abs(papers - linesPaise) < SHARES_APART_PAISE ? papers : linesPaise;
}

/** A lost dispute's part taken from the payment's advance, as the rule reads it; none while it is open or won. */
export function disputeMoney(
	dispute: Pick<PaymentDispute, 'paymentId' | 'status' | 'close'>,
): { paymentId: string; advanceINR: number }[] {
	return dispute.status === 'lost' && dispute.close && dispute.close.advanceINR > 0
		? [{ paymentId: dispute.paymentId, advanceINR: dispute.close.advanceINR }]
		: [];
}

export function orderMoney(input: OrderMoneyInput): OrderMoney {
	const vouchers = input.refundVouchers ?? [];
	const allNotes = input.creditNotes ?? [];
	const notes = allNotes.filter((note) => !note.undone && note.status !== 'cancelled');
	const disputes = input.disputesLost ?? [];

	const goods = input.lines.reduce((sum, line) => sum + toPaise(line.lineTotalINR), 0);
	const coupon = Math.min(toPaise(input.couponINR), goods);
	const shipping = Math.max(0, toPaise(input.shippingINR) - toPaise(input.deliveryCouponINR ?? 0));
	const giftCards = Math.max(0, toPaise(input.giftCardsINR ?? 0));
	// What is supplied: the goods less their coupons, plus delivery. Gift cards bought are money for a card, added as
	// they are, never rounded with the goods.
	const sale = goods - coupon + shipping;
	const leftOut = input.cancelled ? 0 : input.lines.reduce((sum, line) => sum + leftOutPaise(line), 0);
	const issued = notes.filter((note) => note.status === 'issued');
	const credited = input.cancelled
		? 0
		: issued.filter((note) => !note.piecesCancelled).reduce((sum, note) => sum + toPaise(note.totalINR), 0);
	// The whole-rupee rule. Pieces invoiced and then cancelled left the lines, but their invoice still bills them and
	// their credit note gives back a whole-rupee figure of its own: so the rounding is done on the sale as its invoices
	// bill it (the lines as they stand plus what those notes' lines came to), and the notes' own totals come off after.
	// That keeps the order's worth equal to its papers to the rupee: invoices less credit notes.
	const whole = input.wholeRupees === true;
	const cancelledNotes = whole && !input.cancelled ? notes.filter((note) => note.piecesCancelled) : [];
	const cancelledExact = cancelledNotes.reduce((sum, note) => sum + toPaise(note.exactINR ?? note.totalINR), 0);
	const cancelledStated = cancelledNotes.reduce((sum, note) => sum + toPaise(note.totalINR), 0);
	const round = (paise: number) => (whole ? wholeRupeePaise(paise) : paise);
	// What it comes to now, with its left-out pieces off: its billed lines are read from their tax invoices, so the
	// order's worth is its invoices less its credit notes, never a rupee beside them.
	const lines = sale + cancelledExact - leftOut;
	const exact = whole && !input.cancelled ? billedPaise(input, lines, shipping, coupon) : lines;
	const bill = round(exact) - cancelledStated;
	// The order as placed, all its pieces: as the buyer was asked for it. Pieces cancelled after their invoice are back
	// in it at what that invoice billed.
	const placed = round(cancelledNotes.length ? exact + leftOut : sale + cancelledExact) - cancelledStated;
	const total = placed + giftCards;
	const worth = input.cancelled ? giftCards : Math.max(0, bill + giftCards - credited);
	// What the left-out pieces took off the order's worth: their exact share, or for a whole-rupee order the drop
	// between the two whole-rupee figures (so held money is a whole rupee too, never a paisa more or less).
	const leftOutWorth = placed - bill;

	const payments: PaymentMoney[] = [];
	let received = 0;
	let gonePayments = 0;
	for (const payment of input.payments) {
		if (!CAME_IN.has(payment.state)) continue;
		const amount = toPaise(payment.amountINR);
		const own = vouchers.filter((voucher) => voucher.paymentId === payment.id);
		const lost = disputes
			.filter((dispute) => dispute.paymentId === payment.id)
			.reduce((sum, dispute) => sum + toPaise(dispute.advanceINR), 0);
		const counter = payment.state === 'refunded' ? amount : toPaise(payment.refundedINR ?? 0);
		const gone = Math.min(
			amount,
			Math.max(counter, own.filter(settled).reduce((sum, voucher) => sum + voucherPaise(voucher), 0) + lost),
		);
		const claimed = Math.min(
			amount,
			Math.max(
				gone,
				toPaise(payment.refundClaimedINR ?? 0),
				own.reduce((sum, voucher) => sum + voucherPaise(voucher), 0) + lost,
			),
		);
		received += amount;
		gonePayments += gone;
		payments.push({
			id: payment.id,
			receivedINR: fromPaise(amount),
			goneBackINR: fromPaise(gone),
			claimedINR: fromPaise(claimed),
			leftINR: fromPaise(amount - claimed),
		});
	}

	const usedElsewhere = Math.max(0, toPaise(input.heldUsedINR ?? 0));
	// What the credit notes' refunds really gave back, each as its note keeps it: undone notes too, whose money did go.
	// Money kept on the buyer's own account counts only while its note stands.
	const backOf = (note: MoneyNote) => toPaise(note.gaveBackINR ?? 0) + toPaise(note.onAccountINR ?? 0);
	const goneSaid =
		allNotes.reduce((sum, note) => sum + toPaise(note.gaveBackINR ?? 0), 0) +
		notes.reduce((sum, note) => sum + toPaise(note.onAccountINR ?? 0), 0);
	const holding = received - gonePayments - usedElsewhere - goneSaid;
	const surplus = Math.max(0, holding - worth);
	// A settled refund that does not say what it gave back is read as before the amount was kept: up to the note's
	// total, and never more than the money received above the order's worth (A-58). So such a note on an order never
	// paid for takes nothing out of it.
	const unsaid = issued
		.filter((note) => note.gaveBackINR === undefined && (note.refund === 'paid' || note.refund === 'kept'))
		.reduce((sum, note) => sum + toPaise(note.totalINR), 0);
	const goneUnsaid = Math.min(unsaid, surplus);
	const goneNotes = goneSaid + goneUnsaid;
	const owedBack = surplus - goneUnsaid;
	// Notes still to refund: issued and due, each with what is left of it, and a draft for cancelled pieces (its pieces
	// have left the lines already).
	const notesWaiting = notes
		.filter((note) => (note.status === 'issued' ? note.refund === 'due' : note.piecesCancelled))
		.reduce((sum, note) => sum + Math.max(0, toPaise(note.totalINR) - backOf(note)), 0);
	const notesRefundable = Math.min(notesWaiting, owedBack);
	const vouchersWaiting = Math.min(
		owedBack - notesRefundable,
		vouchers.filter((voucher) => !settled(voucher)).reduce((sum, voucher) => sum + voucherPaise(voucher), 0),
	);
	const onItsWay = notesRefundable + vouchersWaiting;
	// Held: the left-out pieces' money, less what was used on other orders and what was (or is being) given back for them.
	const heldGivenBack = vouchers
		.filter((voucher) => voucher.reason === 'pieces_left_out')
		.reduce((sum, voucher) => sum + voucherPaise(voucher), 0);
	const held = Math.max(0, Math.min(owedBack - onItsWay, leftOutWorth - usedElsewhere - heldGivenBack));

	return {
		goodsINR: fromPaise(goods),
		couponINR: fromPaise(coupon),
		shippingINR: fromPaise(shipping),
		giftCardsINR: fromPaise(giftCards),
		totalINR: fromPaise(total),
		roundOffINR: fromPaise(bill - (sale - leftOut)),
		invoicesINR: fromPaise(bill + cancelledStated),
		leftOutINR: fromPaise(leftOut),
		creditedINR: fromPaise(credited),
		worthINR: fromPaise(worth),
		receivedINR: fromPaise(received),
		goneBackINR: fromPaise(gonePayments + goneNotes),
		usedElsewhereINR: fromPaise(usedElsewhere),
		onItsWayINR: fromPaise(onItsWay),
		notesRefundableINR: fromPaise(notesRefundable),
		notesWaitingINR: fromPaise(notesWaiting),
		heldINR: fromPaise(held),
		owedBackINR: fromPaise(owedBack),
		toRefundINR: fromPaise(owedBack - onItsWay - held),
		dueINR: fromPaise(Math.max(0, worth - (holding - goneUnsaid))),
		disputeOwedINR: fromPaise((input.owedOnDisputesINR ?? []).reduce((sum, owed) => sum + toPaise(owed), 0)),
		payments,
	};
}

/**
 * The summary an order keeps for lists and its own page (`order.balance`). Copied value: it follows its sources in the
 * same transaction as each event that moves one (see the top of this file); nothing reads it to decide a refund.
 * A cancelled order owes nothing and is never "paid ahead": what it still holds goes back through its refund vouchers
 * (owner, 22 Dec 2026, B7-RF3).
 */
export function orderSummary(money: OrderMoney, cancelled: boolean): OrderBalance {
	return {
		goodsINR: money.goodsINR,
		couponINR: money.couponINR,
		shippingINR: money.shippingINR,
		totalINR: money.totalINR,
		paidINR: money.receivedINR,
		dueINR: cancelled ? 0 : money.dueINR,
		paidAheadINR: cancelled ? 0 : money.toRefundINR,
		refundedINR: money.goneBackINR,
		giftCardsINR: money.giftCardsINR,
		...(money.roundOffINR !== 0 ? { roundOffINR: money.roundOffINR } : {}),
		...(money.creditedINR > 0 ? { creditedINR: money.creditedINR } : {}),
		...(money.leftOutINR > 0 ? { leftOutINR: money.leftOutINR } : {}),
		...(money.usedElsewhereINR > 0 ? { usedElsewhereINR: money.usedElsewhereINR } : {}),
		...(money.onItsWayINR > 0 ? { onItsWayINR: money.onItsWayINR } : {}),
		...(money.notesWaitingINR > 0 ? { notesDueINR: money.notesRefundableINR } : {}),
		...(money.heldINR > 0 ? { heldINR: money.heldINR } : {}),
	};
}

/**
 * How much of one credit note may be refunded now (A-58): what is left of the note (`noteLeftINR`: its total, less what
 * its refund gave back already), never more than the order still owes back once its refund vouchers on their way are set
 * aside, and what the refunds of its other credit notes are sending at this moment (`sendingElsewhereINR`). `money` is
 * worked out with the note counted.
 */
export function noteRefundableINR(money: OrderMoney, noteLeftINR: number, sendingElsewhereINR = 0): number {
	const vouchersWaiting = toPaise(money.onItsWayINR) - toPaise(money.notesRefundableINR);
	const room = toPaise(money.owedBackINR) - vouchersWaiting - toPaise(sendingElsewhereINR);
	return fromPaise(Math.max(0, Math.min(toPaise(noteLeftINR), room)));
}
