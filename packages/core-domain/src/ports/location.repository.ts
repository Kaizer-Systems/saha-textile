import type { Location, AdminUserLocations } from '@saha-textile/contracts';

/** Locations and who works where (accounts brief K, L). */
export interface LocationRepository {
	list(): Promise<Location[]>;
	get(id: string): Promise<Location | null>;
	/** Optimistic: refused with StaleVersionError when someone saved in between (null expected = a new location). */
	save(location: Location, expectedUpdatedAt: string | null): Promise<void>;
	adminUserLocations(userId: string): Promise<AdminUserLocations | null>;
	saveAdminUserLocations(value: AdminUserLocations): Promise<void>;
	/** Everyone's assignments, for the locations list's "people at each". */
	allAdminUserLocations(): Promise<AdminUserLocations[]>;
	/**
	 * Locations brief §9b (9.2, approved 7 Dec 2026): the location as it was at a moment (each save keeps a version),
	 * so a document prints its location's details as they were the day it was issued; null when no version is that old.
	 */
	versionAt?(id: string, at: string): Promise<Location | null>;
}
