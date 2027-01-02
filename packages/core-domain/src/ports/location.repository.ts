import type { Location, AdminUserLocations } from '@saha-textile/contracts';

import type { DetailMoment } from '../details/dated-details';
import type { TransactionContext } from './transaction-manager.port';

/** Locations and who works where (accounts brief K, L). */
export interface LocationRepository {
	/** Read inside the caller's transaction when its context is passed (a grant of places re-reads them there). */
	list(context?: TransactionContext): Promise<Location[]>;
	get(id: string, context?: TransactionContext): Promise<Location | null>;
	/** Optimistic: refused with StaleVersionError when someone saved in between (null expected = a new location). */
	save(
		location: Location,
		expectedUpdatedAt: string | null,
		/**
		 * Asks, in the same write, for every variant's stock kept off the website to be worked out again: the save
		 * changed whether this location's stock shows there (`WebsiteStockQueue`).
		 */
		options?: { recountWebsiteStock?: boolean },
		context?: TransactionContext,
	): Promise<void>;
	adminUserLocations(userId: string, context?: TransactionContext): Promise<AdminUserLocations | null>;
	saveAdminUserLocations(value: AdminUserLocations): Promise<void>;
	/**
	 * Writes where a person works and looks, and nothing else of their record, inside the caller's transaction. The
	 * pill's choice is not touched unless `resetChip` asks (a location taken away may be what the pill was on).
	 */
	saveAdminUserPlaces(
		userId: string,
		places: Pick<
			AdminUserLocations,
			'worksAt' | 'looksAt' | 'homeLocationId' | 'everyPlace' | 'maySeeAll' | 'maySwitch' | 'updatedAt'
		>,
		options: { resetChip: boolean },
		context?: TransactionContext,
	): Promise<void>;
	/**
	 * Writes the pill's choice and nothing else. A pill click that rewrote the whole record from a copy read earlier
	 * could put back locations an Administrator had just taken away. `updatedAt` is the copy a card of the person's
	 * locations was filled from, so a pill moved meanwhile leaves it alone.
	 */
	setChip(userId: string, currentLocationId: string | null): Promise<void>;
	/** Everyone's assignments, for the locations list's "people at each". */
	allAdminUserLocations(): Promise<AdminUserLocations[]>;
	/**
	 * Locations brief §9b (9.2, approved 7 Dec 2026): the location as it was at a moment (each save keeps a version),
	 * so a document prints its location's details as they were the day it was issued; null when no version is that old.
	 * Its name, address and registration are read from its dated rows: for `at`'s own day, as written down by then, or as
	 * `when` says (a leaf of a bill book typed in later knows what was written down after its day).
	 */
	versionAt?(id: string, at: string, when?: DetailMoment): Promise<Location | null>;
}

/** A location whose save changed what the website may sell; `mark` names the latest such save. */
export interface WebsiteStockRecount {
	locationId: string;
	mark: string;
}

/**
 * The recounts that locations' saves asked for. Each is written on the location's own row in the save itself, so a
 * save and its request can never part; the worker ends it once the figures have been worked out after it.
 */
export interface WebsiteStockQueue {
	websiteRecounts(): Promise<WebsiteStockRecount[]>;
	/** Ends a request, unless a newer save replaced it meanwhile. */
	endWebsiteRecount(recount: WebsiteStockRecount): Promise<void>;
}
