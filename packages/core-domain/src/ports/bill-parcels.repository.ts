import type { BillParcels, DeliveryListColumns } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/**
 * Split-charge brief DB1–DB2 (approved 30 Nov): one link per expense bill to the parcels it charged for, and each
 * delivery partner's list headings, picked once and remembered.
 */
export interface BillParcelsRepository {
	forBill(expenseBillId: string): Promise<BillParcels | null>;
	/** Refused with `bill_parcels_changed` when the stored version isn't `expectedVersion` (null: none saved yet). */
	save(link: BillParcels, expectedVersion: number | null, context?: TransactionContext): Promise<BillParcels>;
	/** Every bill's link for those months (`2026-11`). */
	listForMonths(months: readonly string[]): Promise<BillParcels[]>;
	/** The bills' links that list any of these parcels. */
	listCovering(shipmentIds: readonly string[]): Promise<BillParcels[]>;
	columnsFor(supplierId: string): Promise<DeliveryListColumns | null>;
	saveColumns(columns: DeliveryListColumns): Promise<void>;
}
