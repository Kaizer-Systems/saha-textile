/**
 * Brief 26 B8: what is still open or held at a location, so switching it off can name it. Counts only; each is read
 * where it is kept (stock by location, transfers, employees, orders shipping from it, cash sheets).
 */
export interface LocationUse {
	/** Cash sheets still open at its boxes. */
	openSheets: number;
	/** Pieces on hand there. */
	stockUnits: number;
	/** Employees working there who haven't left. */
	staff: number;
	/** Transfers to or from it not yet received, rejected or cancelled. */
	openTransfers: number;
	/** Orders shipping from it, not yet shipped or cancelled. */
	openOrders: number;
}

export interface LocationUsePort {
	usage(locationId: string, today: string): Promise<LocationUse>;
}
