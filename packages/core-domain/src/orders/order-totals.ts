import type { Order, OrderBalance } from '@saha-textile/contracts';

import { roundMoney } from '../pricing/money';
import { foreignAmountFromINR } from '../shipping/gateway-route';

/** The rupee is the shop's own currency: an order in it is priced at 1, with no mark-up. */
const HOME = { rateFromINR: 1, markupPercent: 0 };

/** What an order's rupee amounts are worked out with in its own currency: its rate and the mark-up on it. */
export type OrderRate = Pick<NonNullable<Order['currencyRecord']>, 'rateFromINR' | 'markupPercent'>;

/**
 * The rate and mark-up an order was priced at and keeps, whatever the rate of the day is since.
 *
 * An order in another currency that kept no rate is refused: its amounts would otherwise be saved in rupees under that
 * currency's name. Create order and the shop's checkout keep the rate on every order they place.
 */
export function orderRate(order: Pick<Order, 'currency' | 'currencyRecord'>): OrderRate {
	const record = order.currencyRecord ?? (order.currency === 'INR' ? HOME : null);
	if (!record) throw new Error(`An order in ${order.currency} has no rate of its own to work its amounts out at`);
	return { rateFromINR: record.rateFromINR, markupPercent: record.markupPercent };
}

/**
 * A rupee amount in the order's own currency, at the rate and mark-up the order was priced at and keeps
 * (`currencyRecord`), never the rate of the day (owner, 25 Dec 2026: "whatever pound/foreign currency amount was
 * committed to them at that point based on exchange rates calculation remains locked"). It is the one conversion of
 * every foreign price (`foreignAmountFromINR`); a rupee order's own rate is 1, so its amounts come back as they are.
 * An order that kept no rate is refused (`orderRate`).
 */
export function inOrderCurrency(order: Pick<Order, 'currency' | 'currencyRecord'>): (amountINR: number) => number {
	const { rateFromINR, markupPercent } = orderRate(order);
	return (amountINR) => foreignAmountFromINR(amountINR, rateFromINR, markupPercent);
}

/**
 * A rupee amount of an order (what was paid, what is due, an extra delivery) in the currency paid, by what its whole
 * total came to in both, so an order paid in full reads exactly its total. An order that comes to nothing, such as an
 * open one whose last piece was removed, has no such total and reads the rate it keeps.
 */
export function inCurrencyPaid(
	order: Pick<Order, 'currency' | 'currencyRecord' | 'totalINR' | 'totalPaid'>,
): (amountINR: number) => number {
	if (order.totalINR > 0) {
		const perINR = order.totalPaid / order.totalINR;
		return (amountINR) => roundMoney(amountINR * perINR);
	}
	return order.currencyRecord ? inOrderCurrency(order) : (amountINR) => roundMoney(amountINR);
}

export type OrderTotals = Pick<Order, 'subtotalINR' | 'subtotalPaid' | 'totalINR' | 'totalPaid'>;

/**
 * The four totals an order keeps, from its lines and its balance, as Create order and the shop's checkout write them
 * when an order is placed in one go. An open order's follow it (`status` open: every piece added or removed, every
 * payment) and are written a last time when it is closed, so an order collected over weeks reads as one placed at once.
 *
 * - The subtotal is the goods: before coupons, delivery and the round off.
 * - The total is what the buyer is asked for: the goods less coupons (promotional gift card money counts as one), plus
 *   delivery and any gift cards bought, with the whole-rupee round off in it. What a wallet, a gift card balance or
 *   held money pays is a payment, so it is never taken off the total.
 * - In the order's own currency the subtotal is what its lines come to, and the total is the rupee total converted once
 *   at the order's own rate (`inOrderCurrency`), as it was asked for.
 *
 * Copied values: they follow the lines and the balance in the same transaction, while the order is open. Once it is
 * closed they stay as asked for, like those of an order placed in one go: a split's extra delivery is shown beside
 * them, and cancelled pieces come off the balance.
 */
export function orderTotals(
	order: Pick<Order, 'currency' | 'currencyRecord' | 'lines'>,
	balance: Pick<OrderBalance, 'goodsINR' | 'totalINR'>,
): OrderTotals {
	return {
		subtotalINR: balance.goodsINR,
		subtotalPaid: roundMoney(order.lines.reduce((sum, line) => sum + line.lineTotalPaid, 0)),
		totalINR: balance.totalINR,
		totalPaid: inOrderCurrency(order)(balance.totalINR),
	};
}
