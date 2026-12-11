import type { BuyerAskedHow, BuyerAskedWrite, OrderPayment, RefundPaidFrom } from '@saha-textile/contracts';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * Owner, 7 Dec 2026 (brief "Locations, refunds and money from abroad" §4): a rupee refund goes back the way it was paid
 * by default; to the buyer's shop wallet only when the buyer asked, with how they asked and their words. These helpers
 * serve the same choice in Cancel and refund, Start a return and a credit note's Refund now.
 */

/** How a buyer can ask, in the order the select lists them. */
export const BUYER_ASKED_HOWS: readonly BuyerAskedHow[] = ['whatsapp', 'email', 'phone', 'in_store'];

/** The buyer's request as typed: null until both "How the buyer asked" and "Their words" are filled. */
export function buyerAskedWrite(how: BuyerAskedHow | '', words: string): BuyerAskedWrite | null {
	const said = words.trim();
	return how && said ? { how, words: said } : null;
}

/** Money that goes back to the wallet whatever is chosen: a PayPal payment, or the wallet's own share (29 Nov). */
export const walletBound = (payment: Pick<OrderPayment, 'method' | 'gateway'>): boolean =>
	payment.method === 'wallet' || (payment.method === 'gateway' && payment.gateway?.id === 'paypal');

/**
 * Money that comes back to the gift card balance whatever is chosen: a gift card payment's share, as new lots on the cards
 * it was drawn from (brief "Gift cards" A3, 7 Dec 2026). It is never paid by hand, never by the gateway.
 */
export const giftCardBound = (payment: Pick<OrderPayment, 'method'>): boolean => payment.method === 'giftCard';

/** A payment whose way back staff choose: not a gift card's, PayPal's or the wallet's own share. */
export const rupeeChosen = (payment: Pick<OrderPayment, 'method' | 'gateway'>): boolean =>
	!giftCardBound(payment) && !walletBound(payment);

/** A rupee payment as the first choice names it: its method, its gateway and the reference it was taken with. */
export function paidFromOf(
	payment: Pick<OrderPayment, 'method' | 'gateway' | 'reference' | 'receiptNumber'>,
): RefundPaidFrom {
	return {
		method: payment.method,
		gateway: payment.gateway?.id ?? null,
		reference: payment.gateway?.reference ?? payment.reference ?? payment.receiptNumber,
	};
}

/**
 * The first choice, as drawn: "Back to the online payment it was paid from (INR gateway, ref 113000123)" from the first
 * payment's method and each payment's gateway and reference; without either, "Back to the … it was paid from".
 */
export function originalChoice(paid: readonly RefundPaidFrom[], t: Translate): string {
	const method = t(`rf_from_${paid[0]?.method ?? 'gateway'}`);
	const details = paid
		.map((p) =>
			[p.gateway ? t(`ord_gateway_${p.gateway}`) : '', p.reference ? t('rf_from_ref', { ref: p.reference }) : '']
				.filter(Boolean)
				.join(', '),
		)
		.filter(Boolean)
		.join('; ');
	return details ? t('rf_choose_original', { method, details }) : t('rf_choose_original_plain', { method });
}
