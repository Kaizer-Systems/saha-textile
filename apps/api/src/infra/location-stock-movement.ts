import {
	defaultStockLocation,
	stockShowsOnWebsite,
	type LocationRepository,
	type StockMovementPort,
	type TransactionContext,
} from '@saha-textile/core-domain';
import type { LocationStock } from '@saha-textile/contracts';

import { type ChangeSignals, type SignalledCache, SignalledValue } from './cluster/change-signals';

/** The change record every copy follows for the default stock location (N-12): raised when a location is saved. */
export const DEFAULT_STOCK_LOCATION_TOPIC = 'default-stock-location';
/** The longest a copy keeps the default stock location, even if every change signal were lost. */
export const DEFAULT_STOCK_LOCATION_MAX_AGE_MS = 5 * 60_000;

/**
 * Stock by location (accounts brief F4): every stock move records its location. A move whose document names
 * none goes to the business's default stock location (the first warehouse that ships online), and the first
 * time that location is known, stock that has no location yet is placed there, so the per-location rows always
 * add up to each variant's total. Transfers, counters and order routing pass their own location; the placing
 * happens before their first move too (brief "Locations, refunds and money from abroad" §2, 2026-12-07), or a
 * named location's row would start from nought while the variant's unplaced stock stayed nowhere.
 *
 * Stock for the website (§2, decision 4 Option A): a move at a location whose stock stays off the website (not an
 * active warehouse that ships online orders) says so, and the variant's `offWebsite` moves with it. The locations are
 * read on every move, so a location switched to or from shipping online counts the next move the new way.
 *
 * The default location is kept in memory and dropped in every API copy when a location is saved (the change record
 * `default-stock-location`, N-12), so stock moves never land on a location that stopped being the default; a copy that
 * missed every signal reads it again after `DEFAULT_STOCK_LOCATION_MAX_AGE_MS`. "No warehouse yet" is never answered
 * from memory: a copy that moved stock before the first warehouse was made would keep the next order's pieces nowhere
 * until it heard of it. Placing stock that has no location yet is the same whichever copy does it (one row per variant
 * and location, written only when missing).
 *
 * Reading the split by location places that stock first too, so the first order after the first warehouse is made is
 * planned on real rows. The placing commits on its own, never in the order's transaction: it covers every variant, and
 * an order that is refused must not undo it. An order whose transaction began before it doesn't see the new rows; its
 * first keep meets one, and the database runs the order's step again, on the rows as they are.
 */
export class LocationStockMovement implements StockMovementPort {
	private placed: Promise<void> | null = null;
	private readonly current: SignalledCache<string | null>;

	constructor(
		private readonly inner: StockMovementPort,
		private readonly locations: Pick<LocationRepository, 'list'>,
		signals: ChangeSignals | null = null,
	) {
		const read = async () => defaultStockLocation(await this.locations.list());
		this.current = signals
			? signals.cache(DEFAULT_STOCK_LOCATION_TOPIC, read, { maxAgeMs: DEFAULT_STOCK_LOCATION_MAX_AGE_MS })
			: new SignalledValue(read, DEFAULT_STOCK_LOCATION_MAX_AGE_MS);
	}

	/** The default stock location, or null while the business has no warehouse (moves then stay unplaced). */
	async defaultLocation(): Promise<string | null> {
		const id = (await this.current.get()) ?? defaultStockLocation(await this.locations.list());
		if (!id) return null;
		this.placed ??= this.inner
			.placeUnlocatedStock(id)
			.then(() => undefined)
			.catch((error: unknown) => {
				this.placed = null;
				throw error;
			});
		await this.placed;
		return id;
	}

	async move(input: Parameters<StockMovementPort['move']>[0], context?: TransactionContext) {
		const fallback = await this.defaultLocation();
		const locationId = input.locationId ?? fallback;
		const place = locationId ? (await this.locations.list()).find((l) => l.id === locationId) : undefined;
		const offWebsite = !!place && !stockShowsOnWebsite(place);
		return this.inner.move({ ...input, locationId, ...(offWebsite ? { offWebsite } : {}) }, context);
	}

	recountOffWebsite(locationIds: readonly string[]) {
		return this.inner.recountOffWebsite(locationIds);
	}

	consumeLayer(layerId: string, quantity: number, context?: TransactionContext, on?: string | null): Promise<void> {
		return this.inner.consumeLayer(layerId, quantity, context, on);
	}

	async locationStock(variantIds: readonly string[], context?: TransactionContext): Promise<LocationStock[]> {
		await this.defaultLocation();
		return this.inner.locationStock(variantIds, context);
	}

	reservedFor(referenceType: string, referenceId: string, context?: TransactionContext) {
		return this.inner.reservedFor(referenceType, referenceId, context);
	}

	placeUnlocatedStock(locationId: string) {
		return this.inner.placeUnlocatedStock(locationId);
	}
}
