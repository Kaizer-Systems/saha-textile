import type { ProductVariant } from '@saha-textile/contracts';
import type {
	ProductRepository,
	ProductVariantRepository,
	StockMovementPort,
	TransactionContext,
} from '@saha-textile/core-domain';

import { freeToSellOf } from '../catalog/catalog-read-model';

type MoveInput = Parameters<StockMovementPort['move']>[0];

/**
 * What the shop can sell of a product: the free pieces of its live variants, the figure its cards and product page
 * use. `freed` is added to one variant first, to see the product as a move leaves it.
 */
export function sellable(rows: readonly ProductVariant[], variantId: string | null = null, freed = 0): number {
	return rows.reduce(
		(sum, row) =>
			sum + (row.status === 'live' ? Math.max(0, freeToSellOf(row) + (row.id === variantId ? freed : 0)) : 0),
		0,
	);
}

/**
 * Back in stock (owner, 2026-12-05): a product that showed Sold out starts its 14-day Back in stock badge the moment
 * any stock move makes it buyable again. That includes a purchase entry, a customer return put back, a count or
 * adjustment that adds, held pieces released, an order's or a transfer's kept pieces let go, and stock arriving by
 * transfer. Two moves never start it, because the pieces never left the shop: opening stock, and an unpaid checkout's
 * hold ending (`checkoutHoldEnded`). A product's first stock is not "back" (it has received no units before), and a
 * made-to-order product is never sold out.
 *
 * It wraps every stock move, so no route can miss it; it sits inside the location wrapper, so it sees where each move
 * happens and whether that location's stock shows on the website. The variants are read before the move and outside its
 * transaction, which is the product as it stood before the whole change (a count that lowers one colour and raises
 * another is judged on where it started). The date is written inside the move's transaction, so a move that rolls
 * back leaves no badge.
 */
export class BackInStockMovement implements StockMovementPort {
	constructor(
		private readonly inner: StockMovementPort,
		private readonly products: Pick<ProductRepository, 'findById' | 'change'>,
		private readonly variants: Pick<ProductVariantRepository, 'listForProduct'>,
	) {}

	async move(input: MoveInput, context?: TransactionContext) {
		const freed = input.quantityDelta - input.heldDelta - (input.reservedDelta ?? 0);
		// Pieces freed at a location whose stock stays off the website don't make anything buyable there (§2, decision 4).
		if (freed <= 0 || input.offWebsite || input.source === 'opening_stock' || input.checkoutHoldEnded) {
			return this.inner.move(input, context);
		}
		const product = await this.products.findById(input.productId, 'admin');
		if (!product || product.madeToOrder || product.lifetimeUnitsReceived <= 0) {
			return this.inner.move(input, context);
		}
		const rows = await this.variants.listForProduct(input.productId, 'admin');
		const result = await this.inner.move(input, context);
		if (sellable(rows) === 0 && sellable(rows, input.variantId, freed) > 0) {
			await this.products.change(product, { ...product, backInStockAt: input.at }, { context });
		}
		return result;
	}

	consumeLayer(layerId: string, quantity: number, context?: TransactionContext, on?: string | null): Promise<void> {
		return this.inner.consumeLayer(layerId, quantity, context, on);
	}

	locationStock(variantIds: readonly string[], context?: TransactionContext) {
		return this.inner.locationStock(variantIds, context);
	}

	reservedFor(referenceType: string, referenceId: string, context?: TransactionContext) {
		return this.inner.reservedFor(referenceType, referenceId, context);
	}

	placeUnlocatedStock(locationId: string) {
		return this.inner.placeUnlocatedStock(locationId);
	}

	recountOffWebsite(locationIds: readonly string[]) {
		return this.inner.recountOffWebsite(locationIds);
	}
}
