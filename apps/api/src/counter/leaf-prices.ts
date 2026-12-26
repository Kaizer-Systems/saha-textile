import type { AdminCartLine, OrderLine } from '@saha-textile/contracts';
import { billedUnits, roundMoney, splitShares } from '@saha-textile/core-domain';

/**
 * A row at what the leaf says for it. No sale event and no MRP stay on it: they are today's, and the price is the one
 * the customer paid on the leaf's day.
 */
function rowAt(row: OrderLine, totalINR: number, soldBy: 'piece' | 'metre'): OrderLine {
	const unitINR = roundMoney(totalINR / billedUnits(row.quantity, soldBy));
	return {
		...row,
		unitPriceINR: unitINR,
		unitPricePaid: unitINR,
		lineTotalINR: totalINR,
		lineTotalPaid: totalINR,
		pricing: {
			regularUnitINR: unitINR,
			saleUnitINR: null,
			saleEventId: null,
			mrpUnitINR: null,
			zoneRule: null,
			discounted: false,
			addOnsZonePriced: false,
		},
	};
}

/**
 * The order lines of a sale entered from a paper leaf (`rows`, as `counterLines` makes them of the cart's `lines`): each
 * cart line at the amount written on the leaf (`amounts`, one for each line, tax included), in place of today's price. A
 * set's amount is shared among the pieces and extras it is billed as, each in proportion to its price in the set today,
 * as `splitShares` shares a set's price; its free items and a product's stay at ₹0.
 */
export function atLeafPrices(
	rows: readonly OrderLine[],
	lines: readonly AdminCartLine[],
	amounts: readonly number[],
): OrderLine[] {
	const charged = new Map<string, { totalINR: number; soldBy: 'piece' | 'metre' }>();
	const sets = new Map<string, number>();
	for (const [index, line] of lines.entries()) {
		const amountINR = amounts[index] as number;
		if (!line.setHeading) {
			charged.set(line.lineId, { totalINR: amountINR, soldBy: line.soldBy });
			continue;
		}
		sets.set(line.lineId, roundMoney(amountINR / line.quantity));
		// A child's row is named by its line and its own key (`childLines`).
		const billed = line.children
			.filter((child) => child.role !== 'free')
			.map((child) => ({ ...child, id: `${line.lineId}~${child.key}` }));
		const shares = splitShares(
			amountINR,
			billed.map((child) => ({ key: child.id, weightINR: child.priceINR })),
		);
		for (const child of billed)
			charged.set(child.id, { totalINR: shares.get(child.id) as number, soldBy: child.soldBy ?? 'piece' });
	}
	return rows.map((row) => {
		const own = charged.get(row.lineId as string);
		if (own) return rowAt(row, own.totalINR, own.soldBy);
		// The set's own row says what one set cost; it holds no money itself.
		return row.set
			? {
					...row,
					set: {
						heading: row.set.heading,
						priceINR: sets.get(row.lineId as string) as number,
						separatelyINR: null,
					},
				}
			: row;
	});
}
