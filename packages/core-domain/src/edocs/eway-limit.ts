import { toPaise } from '../purchasing/money';

/**
 * Whether goods on the move need an e-way bill by their value: the one comparison with Rule 138's limit, for orders,
 * stock transfers and the documents themselves. Rule 138(1) asks for one for a consignment "of consignment value
 * exceeding" the limit, so goods worth exactly the limit need none. The limit is RS-GST's for the day and the States of
 * the movement (`eWayBillLimitOn`); null, with none in force, asks for no e-way bill.
 *
 * What counts towards the value is worked out by the callers as before, and is open with the CA (round 4, Q1.17: our own
 * delivery charge, and the price after a coupon). An order counts its goods with GST before coupons and without the
 * delivery charge; a transfer to another GSTIN what its branch invoice comes to, and one within a GSTIN its cost.
 */
export function aboveEWayBillLimit(consignmentINR: number, limitINR: number | null): boolean {
	return limitINR !== null && toPaise(consignmentINR) > toPaise(limitINR);
}
