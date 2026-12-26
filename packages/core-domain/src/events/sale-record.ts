import type { SaleRecord, SaleRecordRow } from '@saha-textile/contracts';

import type { PaidSaleLine } from '../ports/order.repository';
import { billedUnits } from '../purchasing/purchase-entry-math';

/** One SKU of the sale: what it costs outside the sale and in it. */
export type SaleRecordPrice = Pick<SaleRecordRow, 'productId' | 'productTitle' | 'sku' | 'normalINR' | 'saleINR'>;

/** What one SKU, or one set, sold in the sale. */
interface Sold {
	item: Pick<SaleRecordRow, 'productId' | 'productTitle' | 'sku'>;
	/** Units sold by line, or by set: a cut of cloth is one, pieces count by their quantity. */
	counted: Map<string, number>;
	revenueINR: number;
	discountINR: number;
	/** Everything ordered, for the row's two prices: its pieces, metres or sets, and what they came to at each price. */
	ordered: Map<string, number>;
	regularINR: number;
	saleINR: number;
}

/** The units a line sold: of a set, as many sets as this piece of it went for. */
function unitsOf({ set, soldBy, quantity, sold }: PaidSaleLine): number {
	if (set) return Math.ceil((set.quantity * sold.quantity) / quantity);
	return soldBy === 'metre' ? Math.min(1, sold.quantity) : sold.quantity;
}

const keyOf = (row: { productId: string; sku: string }): string => `${row.productId}:${row.sku}`;
const sumOf = (amounts: Iterable<number>): number => [...amounts].reduce((sum, amount) => sum + amount, 0);

/**
 * What a sale sold, from the paid order lines that name it (the line keeps the event that set its price, so a piece
 * sold at a business's own price while the sale ran, or before it was published, is no part of it). Each SKU of the
 * sale has its row, sold or not; one sold in it and taken out of it since has one too.
 *
 * A cut of cloth is one unit, as Insights counts it. A set is one unit, and its money and discount are its pieces':
 * its own line holds none. A piece sold in a set the sale did not lower itself counts in the piece's own row.
 *
 * Pieces a stock-out note left out were never sold, so they count for nothing here, as in Insights. A cut that went
 * shorter is still one unit, and as many sets are sold as had a piece that went.
 */
export function saleRecordOf(prices: readonly SaleRecordPrice[], lines: readonly PaidSaleLine[]): SaleRecord {
	const sold = new Map<string, Sold>();
	for (const line of lines) {
		const item = line.set ?? line;
		const key = keyOf(item);
		const row = sold.get(key) ?? {
			item: { productId: item.productId, productTitle: item.title, sku: item.sku },
			counted: new Map(),
			revenueINR: 0,
			discountINR: 0,
			ordered: new Map(),
			regularINR: 0,
			saleINR: 0,
		};
		sold.set(key, row);
		const measured = billedUnits(line.quantity, line.soldBy);
		const lineKey = `${line.orderId}:${line.set ? line.set.lineId : line.lineId}`;
		row.counted.set(lineKey, Math.max(row.counted.get(lineKey) ?? 0, unitsOf(line)));
		row.revenueINR += line.sold.totalINR;
		row.discountINR += (line.regularUnitINR - line.saleUnitINR) * billedUnits(line.sold.quantity, line.soldBy);
		row.ordered.set(lineKey, line.set ? line.set.quantity : measured);
		row.regularINR += line.regularUnitINR * measured;
		row.saleINR += line.saleUnitINR * measured;
	}
	const rowOf = (price: SaleRecordPrice, row: Sold | undefined): SaleRecordRow => ({
		...price,
		unitsSold: row ? sumOf(row.counted.values()) : 0,
		revenueINR: row ? Math.round(row.revenueINR) : 0,
		discountINR: row ? Math.round(row.discountINR) : 0,
	});
	const listed = new Set(prices.map(keyOf));
	const rows = [
		...prices.map((price) => rowOf(price, sold.get(keyOf(price)))),
		...[...sold]
			.filter(([key, row]) => !listed.has(key) && sumOf(row.counted.values()) > 0)
			.map(([, row]) => {
				const units = sumOf(row.ordered.values());
				return rowOf(
					{
						...row.item,
						normalINR: Math.round(row.regularINR / units),
						saleINR: Math.round(row.saleINR / units),
					},
					row,
				);
			}),
	];
	return {
		rows,
		orders: new Set(lines.filter((line) => line.sold.quantity > 0).map((line) => line.orderId)).size,
		unitsSold: sumOf(rows.map((row) => row.unitsSold)),
		revenueINR: sumOf(rows.map((row) => row.revenueINR)),
		discountINR: sumOf(rows.map((row) => row.discountINR)),
	};
}
