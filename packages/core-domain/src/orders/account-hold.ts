import type { LedgerEntry, Order, OrderPayment, PaymentDispute, RefundVoucher } from '@saha-textile/contracts';

import { fromPaise, toPaise } from '../purchasing/money';
import { disputeMoney, paymentCameIn } from './order-money';

/**
 * An order on account and the business's own account (OS-09, audit verdict 23 Dec 2026; lead's decision): the business
 * is charged from its tax invoices. The order's own row (`orderOnAccount`, written when it is placed on account) is
 * only a hold against the credit limit; it is let go of as invoices are made, pieces are left out, or the order is
 * cancelled, each time with an `orderHoldRelease` row (entries are never edited). So "credit used" is always the hold
 * still standing plus the invoices not yet paid, and a piece left out is never owed.
 *
 * Pure, in whole paise.
 */

type HoldRow = Pick<LedgerEntry, 'id' | 'kind' | 'amountINR' | 'documentType' | 'documentId' | 'reversalOf'>;

/**
 * What an order still holds of its buyer's credit limit: its on-account rows not reversed, less every release. Rows
 * of other documents, and the order's own receipts, count for nothing here.
 */
export function holdLeftPaise(entries: readonly HoldRow[], orderId: string): number {
	const own = entries.filter((row) => row.documentType === 'order' && row.documentId === orderId);
	const reversed = new Set(own.flatMap((row) => (row.reversalOf ? [row.reversalOf] : [])));
	const held = own
		.filter((row) => row.kind === 'orderOnAccount' && !reversed.has(row.id))
		.reduce((sum, row) => sum + toPaise(row.amountINR), 0);
	const released = own
		.filter((row) => row.kind === 'orderHoldRelease')
		.reduce((sum, row) => sum - toPaise(row.amountINR), 0);
	return Math.max(0, held - released);
}

/**
 * How much of the hold to let go of now. An invoice lets go of its own total (never more than is held); once every
 * piece of the order is decided (on an invoice or left out), or the order is cancelled, all that is left goes.
 */
export function holdReleasePaise(input: { holdLeftPaise: number; invoicePaise?: number; allDecided: boolean }): number {
	const left = Math.max(0, input.holdLeftPaise);
	return input.allDecided ? left : Math.min(left, Math.max(0, input.invoicePaise ?? 0));
}

/** The two rows an invoice of an on-account order writes, in rupees: the hold let go of, and the charge. */
export function invoiceOnAccount(input: { holdLeftPaise: number; invoiceTotalINR: number; allDecided: boolean }): {
	releaseINR: number;
	chargeINR: number;
} {
	const invoicePaise = toPaise(input.invoiceTotalINR);
	return {
		releaseINR: fromPaise(
			holdReleasePaise({ holdLeftPaise: input.holdLeftPaise, invoicePaise, allDecided: input.allDecided }),
		),
		chargeINR: fromPaise(invoicePaise),
	};
}

/* ---------------------------------------------------------------------------------------------- */
/* The money of a business's orders, on its account                                                */
/* ---------------------------------------------------------------------------------------------- */

/** What an order's own papers put on its buyer's account: a payment, a refund voucher, a lost dispute. */
export interface AccountMoney {
	documentType: 'payment' | 'refundVoucher' | 'paymentDispute';
	documentId: string;
	documentNumber: string | null;
	/** What the paper comes to on the account, in paise: money in is negative (it lowers what the business owes). */
	paise: number;
	/** Why a payment came off again, for the row's kind. */
	takenBack: 'bounced' | 'entered_wrongly' | null;
	note: string;
}

/**
 * The turn of one business's account (`CashRepository.takeTurns`), taken first in every transaction that reads its
 * balance and writes by it (an order going on account, a set-off), so two at once never both pass on the same balance.
 */
export const accountTurn = (businessId: string): string => `account:${businessId}`;

/** An order whose tax invoices are charged to its business's account. */
export const chargedToAccount = (order: Pick<Order, 'buyer' | 'placedWith'>): boolean =>
	order.placedWith === 'onAccount' && order.buyer?.kind === 'business' && !!order.buyer.businessId;

/**
 * R1-02 (review R1, 24 Dec 2026): what each payment, refund voucher and lost dispute of a business's order comes to on
 * the business's account. The one rule for every way money reaches or leaves an order (typed in, our payment link, the
 * wallet, held money, a refund), whenever it did: before the order went on account, at that moment or after, and before
 * its tax invoice or after.
 *
 * The account holds what orders placed on account are charged, less the money that paid them. So a paper counts exactly
 * when it moves money between the account and somewhere else:
 *
 * | The money comes from                                   | order on account | any other order |
 * | ------------------------------------------------------ | ---------------- | --------------- |
 * | outside (UPI, bank, cash, card, our link, the wallet…) | − amount         | nothing         |
 * | held money of an order that is not on account          | − amount         | nothing         |
 * | held money of an order on account                      | nothing          | + amount        |
 * | the business's own receipt on account (its share)      | nothing          | + amount        |
 * | a refund set off (`setOff`)                            | nothing          | + amount        |
 *
 * A refund voucher that paid the money back is + amount for an order on account; one set off against the business's
 * unpaid orders leaves it on the account: nothing for an order on account, − amount for any other. A lost dispute is
 * + the part the gateway took. A payment bounced, entered wrongly or failed comes to nothing. What a credit note takes
 * off and gives back has its own rows (`creditNote`, `refund`), written with the note.
 *
 * `accountOrders`: of the orders whose held money pays this one, those on account.
 */
export function accountMoney(input: {
	order: Pick<Order, 'orderNumber' | 'buyer' | 'placedWith'>;
	payments: readonly Pick<
		OrderPayment,
		'id' | 'method' | 'state' | 'amountINR' | 'receiptNumber' | 'from' | 'voided'
	>[];
	vouchers: readonly Pick<RefundVoucher, 'id' | 'number' | 'how' | 'status' | 'amountINR' | 'chargeINR'>[];
	disputes: readonly Pick<PaymentDispute, 'id' | 'caseId' | 'paymentId' | 'status' | 'close'>[];
	accountOrders: ReadonlySet<string>;
}): AccountMoney[] {
	const charged = chargedToAccount(input.order);
	const note = `Order ${input.order.orderNumber}`;
	const rows: AccountMoney[] = [];
	for (const payment of input.payments) {
		const fromAccount =
			payment.method === 'onAccount' ||
			payment.method === 'setOff' ||
			(payment.method === 'heldMoney' && !!payment.from && input.accountOrders.has(payment.from.orderId));
		const amount = paymentCameIn(payment.state) ? toPaise(payment.amountINR) : 0;
		rows.push({
			documentType: 'payment',
			documentId: payment.id,
			documentNumber: payment.receiptNumber,
			paise: (fromAccount ? amount : 0) - (charged ? amount : 0),
			takenBack: payment.voided?.why ?? null,
			note,
		});
	}
	for (const voucher of input.vouchers) {
		// `refunded`: the money has gone. `kept`: set off against the business's unpaid orders.
		const gone = voucher.status === 'refunded' || voucher.status === 'kept';
		const amount = gone ? toPaise(voucher.amountINR) : 0;
		const charge = gone ? toPaise(voucher.chargeINR) : 0;
		rows.push({
			documentType: 'refundVoucher',
			documentId: voucher.id,
			documentNumber: voucher.number,
			paise: (charged ? amount + charge : 0) - (voucher.how === 'set_off' ? amount : 0),
			takenBack: null,
			note,
		});
	}
	for (const dispute of input.disputes)
		rows.push({
			documentType: 'paymentDispute',
			documentId: dispute.id,
			documentNumber: dispute.caseId,
			paise: charged ? disputeMoney(dispute).reduce((sum, lost) => sum + toPaise(lost.advanceINR), 0) : 0,
			takenBack: null,
			note,
		});
	return rows;
}

/**
 * The row that brings one paper's part of the account to what it comes to now; null when the account says it already.
 * Rows are only ever appended, so what is written is the difference. `written`: the account's rows of that paper.
 *
 * The row's id is made from the paper and how many rows it has, so two runs that read the same account can never both
 * write one: the database refuses the second.
 */
export function accountMoneyRow(
	money: AccountMoney,
	written: readonly Pick<LedgerEntry, 'amountINR'>[],
): Pick<LedgerEntry, 'id' | 'kind' | 'amountINR' | 'documentType' | 'documentId' | 'documentNumber' | 'note'> | null {
	const difference = money.paise - written.reduce((sum, row) => sum + toPaise(row.amountINR), 0);
	if (!difference) return null;
	const kind: LedgerEntry['kind'] =
		difference < 0
			? 'receipt'
			: money.takenBack === 'bounced'
				? 'receiptBounced'
				: money.takenBack === 'entered_wrongly'
					? 'receiptReversed'
					: 'refund';
	return {
		id: `led_money_${money.documentId}_${written.length}`,
		kind,
		amountINR: fromPaise(difference),
		documentType: money.documentType,
		documentId: money.documentId,
		documentNumber: money.documentNumber,
		note: money.note,
	};
}
