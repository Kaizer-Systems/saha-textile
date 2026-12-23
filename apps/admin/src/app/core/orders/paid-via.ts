import type { OrderPayment } from '@saha-textile/contracts';

/** A payment that came in, whether or not some of it was given back since. */
const CAME_IN: readonly OrderPayment['state'][] = ['received', 'partRefunded', 'refunded'];

/**
 * How the buyer paid, as the key of its words ("UPI", "INR gateway", "PayPal"): their latest payment that came in.
 * Null when none did. The one rule for the order page's "Total paid · …", the invoice pop-up's "the way they paid" and
 * the Held card (OA-22: it was written three times).
 */
export function paidViaKey(payments: readonly Pick<OrderPayment, 'state' | 'method' | 'gateway'>[]): string | null {
	const last = [...payments].reverse().find((payment) => CAME_IN.includes(payment.state));
	if (!last) return null;
	if (last.method === 'gateway') return last.gateway?.id === 'paypal' ? 'ord_via_paypal' : 'ord_via_inr_gateway';
	return `ord_via_${last.method}`;
}
