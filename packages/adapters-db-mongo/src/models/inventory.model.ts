import { InventoryMovementSource } from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

/**
 * Append-only stock movements (`inventoryLedger`).
 *
 * There is no update path: a mistake is corrected with a compensating row, so the history
 * of how a quantity reached its current value is always intact. `balanceAfter` is recorded
 * on each row so an audit can be read without replaying the whole ledger.
 */
export interface InventoryLedgerDoc {
	_id: string;
	variantId: string;
	productId: string;
	quantityDelta: number;
	balanceAfter: number;
	heldDelta?: number;
	heldAfter?: number;
	reservedDelta?: number;
	reservedAfter?: number;
	source: string;
	reasonCode: string | null;
	note: string | null;
	referenceType: string | null;
	referenceId: string | null;
	referenceNumber?: string | null;
	actorUserId: string | null;
	approverUserId?: string | null;
	/** Where the pieces moved (accounts brief F4). */
	locationId?: string | null;
	/**
	 * Audit V-11: the document's own day (`YYYY-MM-DD`), the day the books date the move by; `createdAt` stays the
	 * moment it was recorded. Rows recorded before it was kept have none.
	 */
	docDate?: string | null;
	createdAt: Date;
}

const InventoryLedgerSchema = new Schema<InventoryLedgerDoc>(
	{
		_id: { type: String, required: true },
		variantId: { type: String, required: true },
		productId: { type: String, required: true },
		quantityDelta: { type: Number, required: true },
		balanceAfter: { type: Number, required: true },
		heldDelta: { type: Number, default: 0 },
		heldAfter: { type: Number, default: 0 },
		reservedDelta: { type: Number, default: 0 },
		reservedAfter: { type: Number, default: 0 },
		source: {
			type: String,
			enum: InventoryMovementSource.options,
			required: true,
		},
		reasonCode: { type: String, default: null },
		note: { type: String, default: null },
		referenceType: { type: String, default: null },
		referenceId: { type: String, default: null },
		referenceNumber: { type: String, default: null },
		actorUserId: { type: String, default: null },
		approverUserId: { type: String, default: null },
		locationId: { type: String, default: null },
		docDate: { type: String, default: null },
	},
	{ collection: 'inventoryLedger', timestamps: { createdAt: true, updatedAt: false } },
);

/** Every movement, and one variant's, newest first: the list's own order to its end, so no page is sorted in memory. */
InventoryLedgerSchema.index({ createdAt: -1, _id: -1 });
InventoryLedgerSchema.index({ variantId: 1, createdAt: -1, _id: -1 });
/** Reconciling a specific order or purchase invoice against stock. */
InventoryLedgerSchema.index({ referenceType: 1, referenceId: 1 });
/** Reporting sweeps by movement type and period. */
InventoryLedgerSchema.index({ source: 1, createdAt: -1, _id: -1 });
/** No TTL: the ledger is permanent financial evidence. */

export const InventoryLedgerModel: Model<InventoryLedgerDoc> =
	(models.InventoryLedger as Model<InventoryLedgerDoc>) ??
	model<InventoryLedgerDoc>('InventoryLedger', InventoryLedgerSchema);

/**
 * FIFO cost layers (`inventoryCostLayers`).
 *
 * Admin/reporting only — FIFO and COGS detail is never customer-facing (owner lock), so no
 * public DTO may be derived from this shape.
 */
export interface InventoryCostLayerDoc {
	_id: string;
	variantId: string;
	purchaseInvoiceId: string | null;
	sourceType?: string;
	sourceLineId?: string | null;
	/** The line of `purchaseInvoiceId` the pieces were bought on, on a layer a transfer or a cancelled return made. */
	entryLineId?: string | null;
	sourceNumber?: string | null;
	locationId?: string | null;
	unitCostINR: number;
	quantityReceived: number;
	quantityRemaining: number;
	receivedAt: Date;
	createdAt?: Date;
	/** Audit R-04: the GST rate on the bill these pieces came in on; null when not kept. */
	inputTaxRatePct?: number | null;
	/** Audit V-11: the day the books date the layer's pieces in by; layers recorded before it was kept have none. */
	docDate?: string | null;
	/**
	 * Audit V-11: every draw on the layer and when (a put-back is negative), written in the same update as
	 * `quantityRemaining`, so stock value on a past day is what the layers held that day: `at` the moment recorded,
	 * `on` the day the books date it by. Layers drawn before this was kept have none for those draws, and older draws
	 * have no `on`.
	 */
	draws?: Array<{ quantity: number; at: Date; on?: string }>;
}

const InventoryCostLayerSchema = new Schema<InventoryCostLayerDoc>(
	{
		_id: { type: String, required: true },
		variantId: { type: String, required: true },
		purchaseInvoiceId: { type: String, default: null },
		sourceType: { type: String, default: 'purchase_invoice' },
		sourceLineId: { type: String, default: null },
		entryLineId: { type: String, default: null },
		sourceNumber: { type: String, default: null },
		locationId: { type: String, default: null },
		unitCostINR: { type: Number, required: true },
		quantityReceived: { type: Number, required: true },
		quantityRemaining: { type: Number, required: true },
		receivedAt: { type: Date, required: true },
		inputTaxRatePct: { type: Number, default: null },
		docDate: { type: String, default: null },
		draws: { type: [{ _id: false, quantity: Number, at: Date, on: String }], default: undefined },
	},
	{ collection: 'inventoryCostLayers', timestamps: { createdAt: true, updatedAt: false } },
);

/**
 * The FIFO draw: open layers for a variant, OLDEST first. The partial filter keeps
 * exhausted layers out of the index the hot path scans.
 */
InventoryCostLayerSchema.index(
	{ variantId: 1, receivedAt: 1 },
	{ partialFilterExpression: { quantityRemaining: { $gt: 0 } } },
);
InventoryCostLayerSchema.index({ purchaseInvoiceId: 1 });
InventoryCostLayerSchema.index({ sourceLineId: 1 });
/** Opening stock is once per SKU (o01), even when two loads are posted at the same moment. */
InventoryCostLayerSchema.index(
	{ variantId: 1 },
	{ unique: true, partialFilterExpression: { sourceType: 'opening_stock' }, name: 'one_opening_stock_per_variant' },
);
InventoryCostLayerSchema.index({ variantId: 1, receivedAt: -1 });

export const InventoryCostLayerModel: Model<InventoryCostLayerDoc> =
	(models.InventoryCostLayer as Model<InventoryCostLayerDoc>) ??
	model<InventoryCostLayerDoc>('InventoryCostLayer', InventoryCostLayerSchema);
