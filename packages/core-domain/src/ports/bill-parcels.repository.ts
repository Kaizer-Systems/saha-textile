import type {
	BillParcelRow,
	BillParcels,
	DeliveryListColumns,
	ExactSum,
	ParcelRowReason,
} from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/**
 * Split-charge brief DB1–DB2 (approved 30 Nov): one link per expense bill to the parcels it charged for, and each
 * delivery partner's list headings, picked once and remembered.
 */
export interface BillParcelsRepository {
	forBill(expenseBillId: string, context?: TransactionContext): Promise<BillParcels | null>;
	/** Refused with `bill_parcels_changed` when the stored version isn't `expectedVersion` (null: none saved yet). */
	save(link: BillParcels, expectedVersion: number | null, context: TransactionContext): Promise<BillParcels>;
	/** Every bill's link for those months (`2026-11`). */
	listForMonths(months: readonly string[]): Promise<BillParcels[]>;
	columnsFor(supplierId: string): Promise<DeliveryListColumns | null>;
	saveColumns(columns: DeliveryListColumns, context: TransactionContext): Promise<void>;
}

/** Which rows stand for a bill: those of the list that counts, and the parcels picked by hand, which have no list. */
export type StandingParcels = Pick<BillParcels, 'expenseBillId' | 'listId'>;

/** One row as it is kept: what the card shows of it, and what it is found by. */
export interface KeptParcelRow extends Omit<BillParcelRow, 'amountINR' | 'chargedINR'> {
	expenseBillId: string;
	/** The list it came with, which is the id of its import; null for a parcel picked by hand. */
	listId: string | null;
	/** Its row in the list. A parcel picked by hand has the moment it was picked: it stands after them all. */
	place: number;
	/** Its tracking number as numbers are compared; null where the list has none. */
	key: string | null;
	/** Whether it is the first, the second … row of that number in its list: a reason given to the second stays there. */
	time: number;
	amountPaise: number | null;
	chargedPaise: number | null;
}

/** What one bill charged for one of our parcels, over all the rows that stand for it. */
export interface ParcelCharge {
	shipmentId: string;
	expenseBillId: string;
	supplierId: string;
	/** How many of them nobody has given a reason. */
	plain: number;
	paise: number;
}

/** What the rows of a bill come to, as the database itself adds them up. */
export interface ParcelSums {
	rows: number;
	/** Those matched to a parcel that have no reason. */
	plain: number;
	paise: ExactSum;
	reasons: readonly { reason: ParcelRowReason; rows: number; paise: ExactSum }[];
}

/** The reasons given to the rows of one tracking number. */
export interface GivenReasons {
	key: string;
	/** The last one, whichever row has it: a row that matches no parcel takes it over. */
	last: Pick<BillParcelRow, 'reason' | 'note'>;
	/** Those given to a second charge for a parcel, one by one. */
	again: readonly Pick<KeptParcelRow, 'time' | 'shipmentId' | 'reason' | 'note'>[];
}

/** A place in the order of a bill's matched rows: by parcel, and by id within one. */
export type PlainPlace = { shipmentId: string; id: string };

/** The rows of the bills' links, each a record of its own. Nobody sees those of a list that doesn't count. */
export interface BillParcelRowRepository {
	add(rows: readonly KeptParcelRow[], context: TransactionContext): Promise<void>;
	/** Those of a list from one row to another, both included, in their order. */
	between(listId: string, from: number, to: number): Promise<KeptParcelRow[]>;
	totalsBetween(listId: string, from: number, to: number): Promise<{ rows: number; paise: ExactSum }>;
	ends(listId: string): Promise<{ first: number | null; last: number | null }>;
	/** Takes away up to so many of a list, and says how many it took. */
	takeAway(listId: string, atMost: number, context: TransactionContext): Promise<number>;

	page(of: StandingParcels, query: { page: number; pageSize: number }): Promise<KeptParcelRow[]>;
	sums(of: StandingParcels): Promise<ParcelSums>;
	/** The next matched rows without a reason, by parcel, after a place in that order: all of them, one stretch at a time. */
	plainAfter(of: StandingParcels, after: PlainPlace | null, limit: number): Promise<PlainPlace[]>;
	/** What every bill charged for these parcels, whether the bill is posted or not. */
	charges(shipmentIds: readonly string[], context?: TransactionContext): Promise<ParcelCharge[]>;
	given(of: StandingParcels, keys: readonly string[]): Promise<GivenReasons[]>;
	find(of: StandingParcels, id: string, context: TransactionContext): Promise<KeptParcelRow | null>;
	/** Of each of these parcels the first row that stands. */
	firstOf(of: StandingParcels, shipmentIds: readonly string[], context: TransactionContext): Promise<KeptParcelRow[]>;
	/** Puts these in the place of the ones with the same ids. */
	replace(rows: readonly KeptParcelRow[], context: TransactionContext): Promise<void>;
	/** Gives a reason, or takes it off: to the row of this id, or to all of this number that match no parcel. */
	giveReason(
		of: StandingParcels,
		which: { id: string } | { key: string },
		given: Pick<BillParcelRow, 'reason' | 'note'>,
		context: TransactionContext,
	): Promise<void>;
	/** Takes away the parcels picked by hand: all of them, or those a list has a row for. */
	dropPicked(expenseBillId: string, onList: string | null, context: TransactionContext): Promise<void>;
}
