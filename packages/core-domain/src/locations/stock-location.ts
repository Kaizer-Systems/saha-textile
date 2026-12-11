import type { Location, VariantStock } from '@saha-textile/contracts';

/**
 * Where stock moves when a document names no location (accounts brief F4): the first active warehouse that ships
 * online orders, else the first active warehouse. Null when the business has no warehouse yet.
 */
export function defaultStockLocation(
	locations: readonly Pick<Location, 'id' | 'active' | 'warehouse' | 'shipsOnline' | 'createdAt'>[],
): string | null {
	const active = [...locations]
		.filter((l) => l.active && l.warehouse)
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	return (active.find((l) => l.shipsOnline) ?? active[0])?.id ?? null;
}

/**
 * Stock for the website (brief "Locations, refunds and money from abroad" §2, decision 4 Option A, approved
 * 2026-12-07): one switch, Ships online orders. A location's free stock shows on the website only when it is active,
 * holds stock and ships online orders, the locations online orders are sent from.
 */
export function stockShowsOnWebsite(location: Pick<Location, 'active' | 'warehouse' | 'shipsOnline'>): boolean {
	return location.active && location.warehouse && location.shipsOnline;
}

/** §2, decision 4: the locations whose stock stays off the website (every one {@link stockShowsOnWebsite} leaves out). */
export function offWebsiteLocations(
	locations: readonly Pick<Location, 'id' | 'active' | 'warehouse' | 'shipsOnline'>[],
): string[] {
	return locations.filter((location) => !stockShowsOnWebsite(location)).map((location) => location.id);
}

/**
 * What the website may sell of a variant (§2, decision 4): free to sell (on hand less held pieces and pieces kept for
 * orders) less the free pieces at locations whose stock stays off the website. Never below nothing (audit 2 A-13): a
 * shipping location sold below zero (an admin order, a counter sale) means none online, not a negative count that
 * breaks the product page and the bag.
 */
export function websiteFreeToSell(
	stock: Pick<VariantStock, 'quantity' | 'offWebsite'> & { held?: number; reserved?: number },
): number {
	return Math.max(0, stock.quantity - (stock.held ?? 0) - (stock.reserved ?? 0) - (stock.offWebsite ?? 0));
}
