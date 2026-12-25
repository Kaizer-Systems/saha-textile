import type { PriceSale, Product, ProductVariant } from '@saha-textile/contracts';
import {
	badgeSlots,
	cardPrice,
	mrpPriceINR,
	selectDefaultVariant,
	sellingPriceINR,
	websiteFreeToSell,
	type CardPrice,
	type KeptPiece,
} from '@saha-textile/core-domain';

import type { ShopPricedVariant } from '../events/sale-price-book';

export interface PricedRow {
	sellingINR: number;
	/** The running sale that set `sellingINR`; left out when none did. */
	sale?: PriceSale;
	mrpINR: number | null;
	buyable: boolean;
	live: boolean;
	quantity: number;
}

/**
 * Free to sell on the website: on hand less held pieces and pieces kept for orders, at the locations whose stock shows
 * on the website (active warehouses that ship online orders; brief "Locations, refunds and money from abroad" §2,
 * decision 4 Option A, approved 2026-12-07). The only stock number the shop uses.
 */
export function freeToSellOf(row: ProductVariant): number {
	return websiteFreeToSell(row.stock);
}

/**
 * Whose free stock a read counts (§2, decision 4): the website's (the shop, its cart and checkout), or every location's
 * (an admin order or a counter sale, which may be sent or sold from any location, as before). `kept` is the website's
 * for one shopper: the pieces their own unpaid orders keep are free for them, and for nobody else.
 */
export type StockReach = 'website' | 'everywhere' | { kept: readonly KeptPiece[] };

/** The variants of one product as a read counts their stock: for every location, nothing is kept off the website. */
export function stockFor(rows: readonly ProductVariant[], reach: StockReach): ProductVariant[] {
	if (reach === 'website') return [...rows];
	if (reach !== 'everywhere') {
		const base = rows.find((row) => row.isBaseVariant) ?? rows[0];
		return rows.map((row) => {
			const own = reach.kept
				.filter((piece) => piece.productId === row.productId)
				.filter((piece) => (piece.variationId ?? base?.id) === row.id)
				.reduce((sum, piece) => sum + piece.quantity, 0);
			if (!own) return row;
			return { ...row, stock: { ...row.stock, reserved: Math.max(0, (row.stock.reserved ?? 0) - own) } };
		});
	}
	return rows.map(({ stock: { offWebsite: _kept, ...stock }, ...row }) => ({ ...row, stock }));
}

export function pricedRow(row: ShopPricedVariant, madeToOrder: boolean): PricedRow {
	const free = freeToSellOf(row);
	return {
		sellingINR: sellingPriceINR(row.priceINR, row.salePriceINR),
		...(row.sale ? { sale: row.sale } : {}),
		mrpINR: mrpPriceINR(row.priceINR, row.compareAtPriceINR, row.salePriceINR),
		buyable: row.status === 'live' && (free > 0 || madeToOrder),
		live: row.status === 'live',
		quantity: free,
	};
}

export function skuView(row: ShopPricedVariant, madeToOrder: boolean) {
	const priced = pricedRow(row, madeToOrder);
	return {
		sku: row.sku,
		isBase: row.isBaseVariant,
		sellingINR: priced.sellingINR,
		...(priced.sale ? { sale: priced.sale } : {}),
		mrpINR: priced.mrpINR,
		quantity: priced.quantity,
		buyable: priced.buyable,
		imageAssetId: row.media?.primaryAssetId ?? null,
	};
}

/**
 * Price, badges, and the selected SKU for one product, from one read of its variants.
 * Cards and the product page both use this, so the two can never disagree.
 */
export function productReadModel(product: Product, rows: readonly ProductVariant[], variantSku?: string | null) {
	const madeToOrder = product.madeToOrder && product.status === 'live';
	const priced = rows.map((row) => pricedRow(row, madeToOrder));
	// Rows nobody can buy show the product's own price, so a card always has one to show.
	const price = cardPrice(
		priced.some((row) => row.live)
			? priced
			: [{ sellingINR: product.basePriceINR, mrpINR: null, buyable: true, live: true, quantity: 0 }],
	) as CardPrice;
	const sellable = priced.filter((row) => row.buyable).reduce((sum, row) => sum + row.quantity, 0);
	const badges = badgeSlots({
		now: new Date(),
		sellingBelowMrp: priced.some((row) => row.mrpINR !== null && row.sellingINR < row.mrpINR),
		featured: product.featured,
		bestseller: product.insightBadges.includes('bestseller'),
		trending: product.insightBadges.includes('trending'),
		publishedAt: product.lifecycle.liveAt ? new Date(product.lifecycle.liveAt) : null,
		backInStockAt: product.backInStockAt ? new Date(product.backInStockAt) : null,
		sellableQuantity: sellable,
		lowStockThreshold: product.lowStockThreshold,
		lifetimeUnitsReceived: product.lifetimeUnitsReceived,
		pinned: product.pinnedBadges,
		hidden: product.hiddenBadges,
	});
	const chosen = variantSku ? (rows.find((row) => row.sku === variantSku) ?? null) : null;
	const fallback = selectDefaultVariant(
		rows.map((row) => ({ row, isBase: row.isBaseVariant, buyable: pricedRow(row, madeToOrder).buyable })),
	);
	const selected = chosen ?? fallback?.row ?? null;
	return {
		madeToOrder,
		price,
		badges,
		sellable,
		selected,
		unknownVariant: Boolean(variantSku && !chosen),
	};
}
