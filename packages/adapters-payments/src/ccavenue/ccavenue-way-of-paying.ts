import type { GatewayWayOfPaying } from '@saha-textile/contracts';

/**
 * Brief 26 revision 8 (R8-D2): how the shopper paid, in our words, from the callback's `payment_mode` ("Credit Card",
 * "Net Banking") or the status record's `order_option_type` (OPTCRDC, OPTNBK), so the agreed charge for that way of
 * paying is expected. Anything else says nothing, and the card rate is used.
 */
const WAYS: Readonly<Record<string, GatewayWayOfPaying>> = {
	'credit card': 'card',
	'debit card': 'card',
	'net banking': 'netBanking',
	upi: 'upi',
	'unified payments': 'upi',
	wallet: 'wallet',
	optcrdc: 'card',
	optdbcrd: 'card',
	optnbk: 'netBanking',
	optupi: 'upi',
	optwlt: 'wallet',
	optmobp: 'wallet',
};

/** The report's `wayOfPaying` when CCAvenue named a way we know; nothing otherwise. */
export function ccavenueWayOfPaying(value: unknown): { wayOfPaying?: GatewayWayOfPaying } {
	const way = typeof value === 'string' ? WAYS[value.trim().toLowerCase()] : undefined;
	return way ? { wayOfPaying: way } : {};
}
