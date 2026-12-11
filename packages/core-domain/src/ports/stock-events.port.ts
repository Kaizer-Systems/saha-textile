/**
 * Stock movements by the day they happened (audit 2 A-27, second-pass review): a sale or a receipt entered late counts
 * on its own day, never the day it was recorded. A move carries the document's day (`docDate`, audit V-11), the start
 * of that India day; a move recorded before days were kept counts at the moment it was recorded.
 */
export interface StockEventsPort {
	/**
	 * Net on-hand movement per variant that happened after `after` and up to `until` (one instant for every variant, an
	 * instant per variant, or null for now), at one location (null: every location), leaving out one reference (a
	 * count's own corrections).
	 */
	movedBetween(input: {
		variantIds: readonly string[];
		after: string;
		until: string | ReadonlyMap<string, string> | null;
		locationId: string | null;
		excludeReferenceId: string | null;
	}): Promise<Map<string, number>>;
}
