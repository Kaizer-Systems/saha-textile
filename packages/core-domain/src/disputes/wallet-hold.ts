import type { OrderPayment, PaymentDispute, WalletEntry, WalletEntryKind, WalletMove } from '@saha-textile/contracts';

import { disputedShareINR, disputedWithWaiting } from './dispute-rules';

/**
 * What an open payment dispute holds in the customer's wallet (wallet brief version 2, approved 30 Nov 2026): only money
 * from the disputed payment that is still in the wallet, from the draft until the case closes, and never more than the
 * disputed amount. Pure: worked out from the wallet's entries each time, never kept as a running figure.
 */

const paise = (rupees: number): number => Math.round(rupees * 100);

/** The kinds of entry that put money of a refunded payment into the wallet, or take it out again. */
const REFUND_KINDS: ReadonlySet<WalletEntryKind> = new Set([
	'refund',
	'refund_undone',
	'paid_in_paypal',
	'taken_back_dispute',
]);

type HoldEntry = Pick<WalletEntry, 'kind' | 'amountINR' | 'balanceAfterINR' | 'orderId' | 'from' | 'document'>;

/**
 * How much of an entry is this payment's, unsigned, in paise. An entry from before entries named their payments: a refund
 * voucher is of one payment, which it names (`voucherPayments`); a credit note's counts whole.
 */
function shareOf(
	entry: Pick<WalletMove, 'amountINR' | 'from' | 'document'>,
	paymentId: string,
	voucherPayments: ReadonlyMap<string, string>,
): number {
	if (entry.from)
		return entry.from
			.filter((part) => part.paymentId === paymentId)
			.reduce((sum, part) => sum + paise(part.amountINR), 0);
	const named = entry.document.type === 'refundVoucher' ? voucherPayments.get(entry.document.id) : undefined;
	return named && named !== paymentId ? 0 : Math.abs(paise(entry.amountINR));
}

/**
 * What is still in the wallet of the money one payment of an order put there, in rupees: what its refunds brought less
 * what of them left again, and never more than the balance was after any entry since (what was spent is gone). `entries`
 * are the wallet's own, of every order, in the order the balance moved.
 */
export function paymentMoneyLeftINR(
	entries: readonly HoldEntry[],
	of: { orderId: string; paymentId: string },
	voucherPayments: ReadonlyMap<string, string>,
): number {
	let left = 0;
	for (const entry of entries) {
		if (entry.orderId === of.orderId && REFUND_KINDS.has(entry.kind)) {
			const share = shareOf(entry, of.paymentId, voucherPayments);
			left = Math.max(0, left + (entry.amountINR < 0 ? -share : share));
		}
		left = Math.min(left, paise(entry.balanceAfterINR));
	}
	return left / 100;
}

/** An open case as its hold is worked out. */
export type HoldingDispute = Pick<PaymentDispute, 'id' | 'paymentId' | 'amount' | 'reportedAmount' | 'otherCases'>;

/**
 * What each open case of an order holds, in rupees, the oldest case first: the money of its payment still in the wallet
 * that no older case of the same payment holds, up to the rupees it disputes, with those of the cases waiting for it to
 * close, and to what the wallet has (`freeINR`: the balance less what cases of other orders hold).
 */
export function disputeWalletHolds(input: {
	cases: readonly HoldingDispute[];
	payments: readonly Pick<OrderPayment, 'id' | 'amount' | 'amountINR'>[];
	leftINR: (paymentId: string) => number;
	freeINR: number;
}): number[] {
	let room = paise(input.freeINR);
	const left = new Map<string, number>();
	return input.cases.map((each) => {
		const { paymentId } = each;
		const payment = input.payments.find(({ id }) => id === paymentId);
		const mine = left.get(paymentId) ?? paise(input.leftINR(paymentId));
		const disputed = payment ? disputedShareINR(payment, disputedWithWaiting(each)) : 0;
		const holds = Math.max(0, Math.min(mine, room, paise(disputed)));
		left.set(paymentId, mine - holds);
		room -= holds;
		return holds / 100;
	});
}

/**
 * How much of an entry that takes refunded money out again the open cases let go of, in rupees: what they hold of the
 * payments it came from, each up to the entry's own share of that payment. Money held for another payment stays held.
 */
export function heldOfEntryINR(
	entry: Pick<WalletMove, 'amountINR' | 'from' | 'document'>,
	cases: readonly (HoldingDispute & Pick<PaymentDispute, 'walletHeldINR'>)[],
	voucherPayments: ReadonlyMap<string, string>,
): number {
	const held = new Map<string, number>();
	for (const { paymentId, walletHeldINR } of cases)
		held.set(paymentId, (held.get(paymentId) ?? 0) + paise(walletHeldINR));
	return (
		[...held].reduce(
			(sum, [paymentId, holds]) => sum + Math.min(holds, shareOf(entry, paymentId, voucherPayments)),
			0,
		) / 100
	);
}
