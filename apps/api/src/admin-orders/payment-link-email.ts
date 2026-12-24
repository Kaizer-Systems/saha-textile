import type { Order, PaymentRequest, Shipment } from '@saha-textile/contracts';
import { inCurrencyPaid, roundMoney } from '@saha-textile/core-domain';

import { shopOrderView } from '../orders/shop-order-view';
import { noticeMoney } from './order-notices.service';

/** The money rows of the payment link email, written out; '' leaves a row out. */
export interface PaymentLinkRows {
	subtotal: string;
	discount: string;
	shipping: string;
	extra_delivery: string;
	order_total: string;
	paid: string;
	left_later: string;
	to_pay: string;
	is_part: boolean;
}

/**
 * The money rows of the payment link email (template `order_payment_link` version 1.1; templates brief j3, approved
 * 24 Dec 2026), in the order's own currency, so that they add up to what the link asks: subtotal, less the discount,
 * plus shipping and a split order's extra delivery, is the order total; that, less what was paid and what stays due
 * after this link, is what the customer pays now. A row that doesn't apply is '' and the email leaves it out, so a full
 * payment reads as in version 1.0, which reads only `subtotal` and `shipping` of these. The link's own amount is `total`,
 * filled by the caller.
 *
 * The figures are those of the shop's order page (`shopOrderView`, `inCurrencyPaid`): in pounds or dollars, what was
 * paid and what is left are read at the order's own rate, not at the link's. A link priced on a later day therefore
 * shows the order total above an amount that has moved with the rate (owner, 1 Dec 2026: "Yes, A"), and says nothing of it.
 *
 * Copied values, kept as issued on purpose: a sent email keeps the order's money as it was that day.
 */
export function paymentLinkRows(
	order: Order,
	request: Pick<PaymentRequest, 'amount' | 'amountINR' | 'currency'>,
	parcels: readonly Shipment[],
): PaymentLinkRows {
	const written = (amount: number): string => noticeMoney(amount, order.currency);
	const row = (amount: number, sign = ''): string => (amount > 0 ? `${sign}${written(amount)}` : '');
	const plain: PaymentLinkRows = {
		subtotal: written(order.subtotalPaid),
		discount: '',
		shipping: noticeMoney(order.shipping?.value ?? 0, order.shipping?.currency ?? order.currency),
		extra_delivery: '',
		order_total: '',
		paid: '',
		left_later: '',
		to_pay: '',
		is_part: false,
	};
	const { balance } = order;
	const leftINR = roundMoney((balance?.dueINR ?? 0) - request.amountINR);
	// Read as before version 1.1, by none of the new rows:
	// - an order in rupees with a link in pounds or dollars. Brief j2 (the last line "You pay £…") waits for the owner's
	//   answer, so `other_currency` is never sent. On a yes: send it as true, and fill these rows for such a link too,
	//   with `to_pay` what the link asks in the order's currency;
	// - a link for more than is due now (money recorded after it was made), which no rows can add up to.
	if (!balance || request.currency !== order.currency || leftINR < 0) return plain;

	const shop = shopOrderView(order, parcels);
	const money = inCurrencyPaid(order);
	// An open order's pieces are added, and a waiting parcel's cancelled, after the order was placed; what it was placed
	// for (`subtotalPaid`, `totalPaid`) stays, and its balance moves.
	const asPlaced = balance.goodsINR === order.subtotalINR;
	const extra = roundMoney(shop.extraDelivery.reduce((sum, parcel) => sum + parcel.amount, 0));
	const extraINR = roundMoney(parcels.reduce((sum, parcel) => sum + parcel.extraDeliveryINR, 0));
	// What of the money received still counts on this order: not what was refunded, nor what paid another order.
	const paidINR = roundMoney(balance.paidINR - balance.refundedINR - (balance.usedElsewhereINR ?? 0));
	// What the order comes to now is that and what is due. The extra delivery is added as its own row shows it.
	const total = roundMoney(money(paidINR + balance.dueINR - extraINR) + extra);
	const isPart = paidINR > 0 || leftINR > 0;
	return {
		...plain,
		subtotal: written(asPlaced ? order.subtotalPaid : shop.goods),
		// In rupees as the order keeps it; in another currency, as the shop's order page works it out.
		discount: row(order.currency === 'INR' || !asPlaced ? money(balance.couponINR) : shop.coupon, '−'),
		extra_delivery: row(extra),
		order_total: isPart || total !== request.amount ? written(total) : '',
		paid: row(money(paidINR), '−'),
		left_later: row(money(leftINR)),
		to_pay: written(request.amount),
		is_part: isPart,
	};
}
