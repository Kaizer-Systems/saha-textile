import type { CartLine, Order } from '@saha-textile/contracts';

/** Pieces an order keeps in stock: of one variation, or of the product's own base when the line names none. */
export interface KeptPiece {
	productId: string;
	variationId: string | null;
	quantity: number;
}

/**
 * The pieces an unpaid order still keeps for the bag lines it was made from, while those lines are as they were: the
 * same variation, the same number. For the shopper whose bag and order these are, they are free, because Pay goes back
 * to that order; for everyone else they are sold. An order line is named after its bag line (`line_1`), and a set's
 * pieces and free items after the bag line they belong to (`line_1~piece`).
 */
export function piecesKeptFor(
	order: Pick<Order, 'lines'>,
	bag: readonly Pick<CartLine, 'id' | 'variationId' | 'quantity'>[],
): KeptPiece[] {
	const same = new Set(
		bag
			.filter((line) =>
				order.lines.some(
					(row) =>
						row.lineId === line.id &&
						row.quantity === line.quantity &&
						(row.variationId ?? null) === line.variationId,
				),
			)
			.map((line) => line.id),
	);
	return order.lines
		.filter((row) => row.held && same.has(String(row.lineId).split('~', 1)[0] as string))
		.map((row) => ({
			productId: row.productId,
			variationId: row.variationId ?? null,
			quantity: row.quantity,
		}));
}
