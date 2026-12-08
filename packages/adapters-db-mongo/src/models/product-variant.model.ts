import { CatalogStatus } from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

/**
 * Purchasable SKU rows (`productVariants`) — first-class, not embedded in the product.
 *
 * Stock lives here, never on the parent product, so a stock write touches one small
 * document instead of rewriting a large product with its media and options.
 */
export interface ProductVariantDoc {
	_id: string;
	productId: string;
	sku: string;
	status: string;
	optionSelections: Array<{ attributeCode: string; termCode: string }>;
	optionSelectionHash: string;
	isBaseVariant: boolean;
	priceINR: number;
	compareAtPriceINR: number | null;
	salePriceINR: number | null;
	stock: {
		tracked: boolean;
		quantity: number;
		held?: number;
		reserved?: number;
		/** Free pieces at locations whose stock stays off the website (brief "Locations, refunds and money from abroad" §2). */
		offWebsite?: number;
		lowStockThreshold: number | null;
		allowBackorder: boolean;
	};
	shippingProfile?: Record<string, number | null>;
	taxProfile?: { hsnCode: string | null; taxClassId: string | null };
	media?: { primaryAssetId: string | null; primaryVersionId?: string | null };
	barcode?: string | null;
	createdAt?: Date;
	updatedAt?: Date;
}

const ProductVariantSchema = new Schema<ProductVariantDoc>(
	{
		_id: { type: String, required: true },
		productId: { type: String, required: true },
		sku: { type: String, required: true },
		status: { type: String, enum: CatalogStatus.options, default: 'draft' },
		optionSelections: {
			type: [{ _id: false, attributeCode: String, termCode: String }],
			default: [],
		},
		optionSelectionHash: { type: String, required: true },
		isBaseVariant: { type: Boolean, default: false },
		priceINR: { type: Number, required: true },
		compareAtPriceINR: { type: Number, default: null },
		salePriceINR: { type: Number, default: null },
		stock: {
			tracked: { type: Boolean, default: true },
			quantity: { type: Number, default: 0 },
			/** Pieces set aside (photoshoot, display, waiting for supplier): on hand, not for sale. */
			held: { type: Number, default: 0 },
			/** Pieces kept for orders (`DEC-STOCK-RESERVE`): admin orders from save, shop orders from Pay. */
			reserved: { type: Number, default: 0 },
			/**
			 * Free pieces at locations whose stock stays off the website (brief "Locations, refunds and money from abroad"
			 * §2, decision 4 Option A): kept by every stock move there, worked out again when a location's switches change.
			 */
			offWebsite: { type: Number },
			lowStockThreshold: { type: Number, default: null },
			allowBackorder: { type: Boolean, default: false },
		},
		shippingProfile: { type: Schema.Types.Mixed },
		taxProfile: { type: Schema.Types.Mixed },
		media: { type: Schema.Types.Mixed },
		barcode: { type: String, default: null },
	},
	{ collection: 'productVariants', timestamps: true },
);

/** One row per option combination per product — the duplicate guard. */
ProductVariantSchema.index({ productId: 1, optionSelectionHash: 1 }, { unique: true });
/** SKUs are globally unique (`DEC-SKU`). */
ProductVariantSchema.index({ sku: 1 }, { unique: true });
/** Listing a product's purchasable rows. */
ProductVariantSchema.index({ productId: 1, status: 1 });
/** Search/reindex sweeps by recency. */
ProductVariantSchema.index({ status: 1, updatedAt: -1 });
/** The admin home page's stock report: lowest stock first, read in index order. */
ProductVariantSchema.index({ status: 1, 'stock.tracked': 1, 'stock.quantity': 1, _id: 1 });

export const ProductVariantModel: Model<ProductVariantDoc> =
	(models.ProductVariant as Model<ProductVariantDoc>) ??
	model<ProductVariantDoc>('ProductVariant', ProductVariantSchema);
