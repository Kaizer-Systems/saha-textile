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

/** K3: an item's stock at one location, and what its cost layers there are worth. */
export interface LocationStockLine {
	variantId: string;
	onHand: number;
	held: number;
	reserved: number;
	valuePaise: number;
}

/** K3: an order shipping from a location, not yet shipped or cancelled. */
export interface LocationOrderLine {
	id: string;
	orderNumber: string;
	placedAt: string;
	buyerName: string | null;
	status: string;
	totalINR: number;
}

/** K3: a transfer to or from a location (pieces count a metre line as one). */
export interface LocationTransferLine {
	id: string;
	number: string | null;
	fromLocationId: string;
	toLocationId: string;
	status: string;
	pieces: number;
	createdAt: string;
}

export interface LocationUsePort {
	usage(locationId: string, today: string): Promise<LocationUse>;
	/**
	 * K3: what the cost layers kept at this location are worth, in paise. `orUnplaced` counts the layers placed before
	 * locations (no location on them), which belong to the default stock location (F4).
	 */
	stockValuePaise(locationId: string, orUnplaced: boolean): Promise<number>;
	/** K3: the items with stock here, a page at a time; `variantIds` narrows to a search's matches. */
	stockLines(
		locationId: string,
		filter: { variantIds?: readonly string[]; page: number; pageSize: number; orUnplaced: boolean },
	): Promise<{ lines: LocationStockLine[]; total: number }>;
	/** K3: today's cash sheet at its boxes: the first one open (with when), else closed, else none. */
	cashToday(
		locationId: string,
		today: string,
	): Promise<{ state: 'open' | 'closed' | 'none'; openedAt: string | null }>;
	/** K3: open orders shipping from here, newest first. */
	openOrders(locationId: string, limit: number): Promise<LocationOrderLine[]>;
	/** K3: transfers to or from here, open ones first, then newest. */
	transfers(locationId: string, limit: number): Promise<LocationTransferLine[]>;
}
