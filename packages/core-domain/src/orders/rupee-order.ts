import type { Order, OrderPayment } from '@saha-textile/contracts';

import { orderBalance } from './balance';
import { recordedMoneyOn } from './money-on';

/**
 * Why an order in another currency can't be made again in rupees (owner, 25 Dec 2026: "Cancel it and make a new ₹
 * order"), or null when it can:
 *
 * - `alreadyRupees`: it is a rupee order;
 * - `notWaiting`: it is past waiting for its money (placed, sent, or cancelled). An open order still waits;
 * - `giftCards`: gift cards were bought on it, or promotional gift card money came off its price. Both belong to the
 *   order they were used on, so staff cancel it the usual way;
 * - `moneyOnIt`: money came in on it already, a share of the buyer's wallet or gift card balance too. It is given back
 *   with Cancel and refund, never carried over at another price.
 */
export type RupeeOrderRefusal = 'alreadyRupees' | 'notWaiting' | 'giftCards' | 'moneyOnIt';

export function rupeeOrderRefusal(
	order: Pick<Order, 'currency' | 'status' | 'giftCards' | 'giftCardDiscounts'>,
	payments: readonly Pick<OrderPayment, 'method' | 'state'>[],
): RupeeOrderRefusal | null {
	if (order.currency === 'INR') return 'alreadyRupees';
	if (order.status !== 'awaiting_payment' && order.status !== 'open') return 'notWaiting';
	if (order.giftCards?.length || order.giftCardDiscounts?.length) return 'giftCards';
	return recordedMoneyOn(payments, []) === 'none' ? null : 'moneyOnIt';
}

/** The figures a rupee order starts with, worked out from the order it is made from. */
export type RupeeFigures = Pick<
	Order,
	| 'currency'
	| 'currencyRecord'
	| 'lines'
	| 'subtotalINR'
	| 'subtotalPaid'
	| 'shipping'
	| 'totalINR'
	| 'totalPaid'
	| 'balance'
	| 'wholeRupees'
>;

/**
 * The same pieces, delivery and coupons in rupees, at the rupee prices the order was made at. Rupees are the prices every
 * order keeps (`…INR`), and the other currency was only ever worked out from them, so nothing is priced again: what the
 * order came to in rupees is what the new one asks for, to the paisa, with nothing paid yet.
 */
export function orderInRupees(
	order: Pick<Order, 'lines' | 'subtotalINR' | 'totalINR' | 'shipping' | 'balance' | 'wholeRupees'>,
	at: string,
): RupeeFigures {
	const shippingINR = order.balance?.shippingINR ?? order.shipping?.chargeINR ?? 0;
	return {
		currency: 'INR',
		currencyRecord: {
			code: 'INR',
			rateFromINR: 1,
			inrPerUnit: null,
			source: 'home',
			rateSetAt: null,
			markupPercent: 0,
			pricedAt: at,
		},
		lines: order.lines.map((line) => ({
			...line,
			unitPricePaid: line.unitPriceINR,
			lineTotalPaid: line.lineTotalINR,
		})),
		subtotalINR: order.subtotalINR,
		subtotalPaid: order.subtotalINR,
		...(order.shipping
			? { shipping: { ...order.shipping, currency: 'INR', value: order.shipping.chargeINR ?? shippingINR } }
			: {}),
		totalINR: order.totalINR,
		totalPaid: order.totalINR,
		balance: orderBalance({
			lineTotalsINR: order.lines.map((line) => line.lineTotalINR),
			couponINR: order.balance?.couponINR ?? 0,
			shippingINR,
			payments: [],
			...(order.wholeRupees ? { wholeRupees: true } : {}),
		}),
		...(order.wholeRupees ? { wholeRupees: true } : {}),
	};
}
