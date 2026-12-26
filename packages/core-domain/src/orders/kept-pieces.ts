import type { Order } from '@saha-textile/contracts';

/** Pieces an order keeps in stock: of one variation, or of the product's own base when the line names none. */
export interface KeptPiece {
	productId: string;
	variationId: string | null;
	quantity: number;
}

/**
 * The pieces these orders keep in stock. For the shopper whose own unpaid orders they are, the pieces are free: Pay goes
 * back to the order, or their changed checkout takes its place. For everyone else they are sold. A set's own line keeps
 * nothing; its pieces and free items are lines of their own.
 */
export function piecesKept(orders: readonly Pick<Order, 'lines'>[]): KeptPiece[] {
	return orders.flatMap((order) =>
		order.lines
			.filter((row) => row.held)
			.map((row) => ({
				productId: row.productId,
				variationId: row.variationId ?? null,
				quantity: row.quantity,
			})),
	);
}
