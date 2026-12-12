/**
 * Form 3CD clause 35 (tax audit report): the quantities of the goods traded in the previous year, each principal item's
 * opening stock, purchases, sales, closing stock and shortage or excess. Pure. A tax audit applies when the year's
 * turnover passes RS-LIMITS `tax_audit_turnover` (the lower limit) — or, between it and `tax_audit_turnover_low_cash`,
 * unless cash receipts and payments are each within the law's share, which the books alone don't settle. The limits are
 * dated rule data read by the caller on the year's last day (owner lock).
 */

/** Whether a year's tax audit applies on its turnover and the two limits in force (null: none in force). */
export function taxAuditApplies(
	turnoverINR: number,
	limitINR: number | null,
	lowCashLimitINR: number | null,
): 'yes' | 'no' | 'depends_on_cash_share' | 'no_rule_data' {
	if (limitINR === null) return 'no_rule_data';
	if (turnoverINR <= limitINR) return 'no';
	if (lowCashLimitINR !== null && turnoverINR <= lowCashLimitINR) return 'depends_on_cash_share';
	return 'yes';
}

/** The year's stock movements of one source for a variant: units in and units out (both positive). */
export interface SourceUnits {
	variantId: string;
	source: string;
	inUnits: number;
	outUnits: number;
}

/** Clause 35 (a)'s columns for one item. */
export interface Clause35Row {
	productId: string;
	title: string;
	soldBy: 'piece' | 'metre';
	opening: number;
	/** Opening stock brought in during the year (the books' first load), kept apart from purchases. */
	openingLoaded: number;
	purchases: number;
	purchaseReturns: number;
	sales: number;
	salesReturns: number;
	shortage: number;
	excess: number;
	/** Moves that are none of these (a migration of old records): shown so the columns still add up. */
	other: number;
	closing: number;
}

/**
 * Each item's clause 35 row from the year's movements by source, its stock at the year's start and end, and the items'
 * facts; variants of one product add up (pieces and metres never do: a product is one or the other). Holds,
 * reservations and transfers between locations move nothing on hand for the company and are left out.
 */
export function clause35Rows(input: {
	movements: readonly SourceUnits[];
	opening: ReadonlyMap<string, number>;
	closing: ReadonlyMap<string, number>;
	items: ReadonlyMap<string, { productId: string; title: string; soldBy: 'piece' | 'metre' }>;
}): Clause35Row[] {
	const rows = new Map<string, Clause35Row>();
	const rowOf = (variantId: string): Clause35Row | null => {
		const item = input.items.get(variantId);
		if (!item) return null;
		let row = rows.get(item.productId);
		if (!row) {
			row = {
				productId: item.productId,
				title: item.title,
				soldBy: item.soldBy,
				opening: 0,
				openingLoaded: 0,
				purchases: 0,
				purchaseReturns: 0,
				sales: 0,
				salesReturns: 0,
				shortage: 0,
				excess: 0,
				other: 0,
				closing: 0,
			};
			rows.set(item.productId, row);
		}
		return row;
	};
	for (const [variantId, units] of input.opening) {
		const row = rowOf(variantId);
		if (row) row.opening += units;
	}
	for (const [variantId, units] of input.closing) {
		const row = rowOf(variantId);
		if (row) row.closing += units;
	}
	for (const move of input.movements) {
		const row = rowOf(move.variantId);
		if (!row) continue;
		const net = move.inUnits - move.outUnits;
		switch (move.source) {
			case 'purchase_invoice':
				row.purchases += net;
				break;
			case 'purchase_return':
				row.purchaseReturns -= net;
				break;
			// Sales leave stock; a cancelled order puts it back before it was ever sold.
			case 'order_placed':
			case 'order_cancelled':
				row.sales -= net;
				break;
			case 'return_restocked':
				row.salesReturns += net;
				break;
			case 'opening_stock':
				row.openingLoaded += net;
				break;
			// A count's or an adjustment's shortages and excesses are each shown, never netted.
			case 'stock_count':
			case 'manual_adjustment':
				row.shortage += move.outUnits;
				row.excess += move.inUnits;
				break;
			case 'hold':
			case 'release':
			case 'reservation':
			case 'reservation_released':
			case 'transfer':
				break;
			default:
				row.other += net;
		}
	}
	return [...rows.values()].sort((a, b) => a.title.localeCompare(b.title) || a.productId.localeCompare(b.productId));
}
