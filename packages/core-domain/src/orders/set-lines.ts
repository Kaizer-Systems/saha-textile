import { splitShares } from '../bundle/shares';
import { roundMoney } from '../pricing/money';
import { billedUnits } from '../purchasing/purchase-entry-math';

/**
 * A set or a product with free items, as order lines (bundle builder brief E05–E08, approved 2026-11-22). The set's
 * own line holds no money, stock or tax; its pieces (each at its share of the set price), their free items (₹0) and
 * its extras carry them. A coupon taken off a set is spread over its children that cost money, in proportion to
 * what each costs, to the paisa, so the children always add up to the set.
 */
export interface OrderChildInput {
	role: 'piece' | 'free' | 'extra';
	key: string;
	/** Per one set or product: pieces, or tenths of a metre for cloth. */
	quantity: number;
	/** Cloth is priced per metre; left out for pieces. */
	soldBy?: 'metre';
	/** The child's price for one set or product: a piece's share, an extra's price, 0 for a free item. */
	priceINR: number;
}

export interface OrderChildMoney {
	key: string;
	quantity: number;
	/** For one piece, or one metre of cloth, as a line sold on its own keeps it. */
	unitPriceINR: number;
	lineTotalINR: number;
	couponINR: number;
}

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (value: number) => roundMoney(value);

/**
 * The children's money for `lineQuantity` sets or products. `spreadCouponINR` is the coupon on a set's line (0 for a
 * product, whose coupon stays on its own line).
 */
export function orderChildMoney(
	children: readonly OrderChildInput[],
	lineQuantity: number,
	spreadCouponINR = 0,
): OrderChildMoney[] {
	const rows = children.map((child) => ({ child, lineTotalINR: round2(child.priceINR * lineQuantity) }));
	const paying = rows
		.map((row) => ({ key: row.child.key, weightINR: row.lineTotalINR }))
		.filter((row) => row.weightINR > 0);
	const coupon =
		paying.length && spreadCouponINR > 0 ? splitShares(spreadCouponINR, paying) : new Map<string, number>();
	return rows.map(({ child, lineTotalINR }) => {
		const quantity = child.quantity * lineQuantity;
		return {
			key: child.key,
			quantity,
			unitPriceINR: quantity > 0 ? round2(lineTotalINR / billedUnits(quantity, child.soldBy ?? 'piece')) : 0,
			lineTotalINR,
			couponINR: coupon.get(child.key) ?? 0,
		};
	});
}

/**
 * What a set's children come to in the currency the order is paid in: each converted, and the cent or two that rounding
 * them one by one leaves over put on the one that costs the most (the first of equals). So they add up to the set
 * converted whole, which is what the buyer was shown for it, and the lines of an order add up to its subtotal. Rupees
 * convert to themselves, so nothing is left over and each child keeps its own amount.
 */
export function childrenPaid(lineTotalsINR: readonly number[], convert: (amountINR: number) => number): number[] {
	const paid = lineTotalsINR.map(convert);
	const whole = convert(round2(lineTotalsINR.reduce((sum, amount) => sum + amount, 0)));
	const over = round2(whole - paid.reduce((sum, amount) => sum + amount, 0));
	const most = lineTotalsINR.indexOf(Math.max(...lineTotalsINR));
	return paid.map((amount, at) => (at === most ? round2(amount + over) : amount));
}
