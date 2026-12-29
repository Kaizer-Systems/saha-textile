import { ProductStatus, ProductType } from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

export interface ProductDoc {
	_id: string;
	type: 'simple' | 'variable' | 'bundle';
	sku: string;
	title: Record<string, string>;
	slug: string;
	description?: Record<string, string>;
	shortDescription?: Record<string, string>;
	imageMode?: 'simple' | 'compound';
	categoryIds: string[];
	tags: string[];
	basePriceINR: number;
	media: { gallery: string[]; compound?: unknown[]; altOverrides?: Record<string, unknown> };
	attributes: unknown[];
	optionGroups?: unknown[];
	variations: unknown[];
	addons: unknown[];
	relatedProductIds: string[];
	crossSellIds: string[];
	upsellIds: string[];
	seo?: Record<string, unknown>;
	ratingsSummary: { avg: number; count: number };
	/** Owner lock: only `live` is storefront-queryable. See core-domain product-visibility. */
	status: 'draft' | 'live' | 'disabled' | 'discontinued';
	lifecycle?: {
		liveAt?: Date | null;
		disabledAt?: Date | null;
		discontinuedAt?: Date | null;
		richDataPurgedAt?: Date | null;
		statusReason?: string | null;
	};
	madeToOrder?: boolean;
	estimatedDeliveryText?: Record<string, string> | null;
	lowStockThreshold?: number | null;
	lifetimeUnitsReceived?: number;
	featured?: boolean;
	/** Show on shop (D5); absent on rows written before 22 Nov 2026 means shown. */
	showOnShop?: boolean;
	freeWith?: unknown;
	faqEnabled?: boolean;
	videos?: Array<{
		videoId: string;
		title: string;
		thumbnailUrl: string;
		kind: 'video' | 'short';
		durationSeconds: number;
		publishedAt?: string;
		unavailableSince?: string | null;
	}>;
	insightBadges?: Array<'bestseller' | 'trending'>;
	pinnedBadges?: string[];
	hiddenBadges?: string[];
	backInStockAt?: Date | null;
	replacementTarget?: { kind: 'product' | 'collection'; path: string } | null;
	addonTemplateCode?: string | null;
	sareeLengthM?: number | null;
	blousePieceM?: number | null;
	addonPriceINR?: number | null;
	onSale?: boolean;
	shippingDefaults?: {
		weightGrams: number | null;
		lengthCm: number | null;
		widthCm: number | null;
		heightCm: number | null;
	} | null;
	shippingCharges?: {
		domesticINR: number | null;
		internationalFirstINR: number | null;
		internationalFurtherINR: number | null;
	} | null;
	freeShipping?: boolean;
	hsnCode?: string | null;
	soldBy?: 'piece' | 'metre';
	returnable?: boolean | null;
	shortestCutTenths?: number | null;
	quickLengths?: Array<{ tenths: number; label: Record<string, string> }>;
	widthInches?: number | null;
	weightPerMetreGrams?: number | null;
	createdAt?: Date;
	updatedAt?: Date;
}

const ProductSchema = new Schema<ProductDoc>(
	{
		_id: { type: String, required: true },
		type: { type: String, enum: ProductType.options, required: true },
		sku: { type: String, required: true },
		title: { type: Schema.Types.Mixed, required: true },
		slug: { type: String, required: true },
		description: { type: Schema.Types.Mixed },
		shortDescription: { type: Schema.Types.Mixed, default: {} },
		imageMode: { type: String, enum: ['simple', 'compound'], default: 'simple' },
		categoryIds: { type: [String], default: [] },
		tags: { type: [String], default: [] },
		basePriceINR: { type: Number, required: true },
		media: { type: Schema.Types.Mixed, default: { gallery: [] } },
		attributes: { type: [Schema.Types.Mixed], default: [] },
		optionGroups: { type: [Schema.Types.Mixed], default: [] },
		variations: { type: [Schema.Types.Mixed], default: [] },
		addons: { type: [Schema.Types.Mixed], default: [] },
		relatedProductIds: { type: [String], default: [] },
		crossSellIds: { type: [String], default: [] },
		upsellIds: { type: [String], default: [] },
		seo: { type: Schema.Types.Mixed },
		ratingsSummary: { type: Schema.Types.Mixed, default: { avg: 0, count: 0 } },
		status: { type: String, enum: ProductStatus.options, default: 'draft' },
		lifecycle: { type: Schema.Types.Mixed, default: {} },
		madeToOrder: { type: Boolean, default: false },
		estimatedDeliveryText: { type: Schema.Types.Mixed, default: null },
		lowStockThreshold: { type: Number, default: null },
		lifetimeUnitsReceived: { type: Number, default: 0 },
		featured: { type: Boolean, default: false },
		showOnShop: { type: Boolean, default: true },
		freeWith: { type: Schema.Types.Mixed, default: null },
		faqEnabled: { type: Boolean, default: false },
		videos: { type: [Schema.Types.Mixed], default: [] },
		insightBadges: { type: [String], default: [] },
		pinnedBadges: { type: [String], default: [] },
		hiddenBadges: { type: [String], default: [] },
		backInStockAt: { type: Date, default: null },
		replacementTarget: { type: Schema.Types.Mixed, default: null },
		addonTemplateCode: { type: String, default: null },
		sareeLengthM: { type: Number, default: null },
		blousePieceM: { type: Number, default: null },
		addonPriceINR: { type: Number, default: null },
		onSale: { type: Boolean, default: false },
		shippingDefaults: { type: Schema.Types.Mixed, default: null },
		shippingCharges: {
			type: new Schema(
				{
					domesticINR: { type: Number, default: null },
					internationalFirstINR: { type: Number, default: null },
					internationalFurtherINR: { type: Number, default: null },
				},
				{ _id: false },
			),
			default: null,
		},
		freeShipping: { type: Boolean, default: false },
		hsnCode: { type: String, default: null },
		soldBy: { type: String, enum: ['piece', 'metre'], default: 'piece' },
		returnable: { type: Boolean, default: null },
		// Fabric by the metre (shop brief A01): quantities in tenths of a metre.
		shortestCutTenths: { type: Number, default: null },
		quickLengths: { type: [Schema.Types.Mixed], default: [] },
		widthInches: { type: Number, default: null },
		weightPerMetreGrams: { type: Number, default: null },
	},
	{ collection: 'products', timestamps: true },
);

ProductSchema.index({ slug: 1 }, { unique: true });
ProductSchema.index({ sku: 1 }, { unique: true });
ProductSchema.index({ categoryIds: 1 });
ProductSchema.index({ tags: 1 });
ProductSchema.index({ status: 1 });
// Public listings always filter on status first, then narrow by category/recency. Each holds the list's own order to its
// end (products of one moment stand by their id), so no page is sorted in memory; the last is the whole list.
ProductSchema.index({ status: 1, categoryIds: 1, createdAt: -1, _id: 1 });
ProductSchema.index({ status: 1, featured: 1, createdAt: -1, _id: 1 });
ProductSchema.index({ status: 1, onSale: 1, createdAt: -1, _id: 1 });
ProductSchema.index({ status: 1, insightBadges: 1, createdAt: -1, _id: 1 });
ProductSchema.index({ createdAt: -1, _id: 1 });
// A page's product row by tag (Page Builder): the newest live products under a tag, however many products carry it.
ProductSchema.index({ status: 1, tags: 1, createdAt: -1, _id: 1 });
ProductSchema.index({ status: 1, slug: 1 });
// The Worklist reads which HSN codes are on sale from the index alone, then the few products under one with no GST rate.
ProductSchema.index({ status: 1, hsnCode: 1 });
// Which products use an add-on template: asked before one is deleted, and by the Worklist for one that is gone.
ProductSchema.index({ addonTemplateCode: 1 });
// Retention job: find discontinued products whose window has elapsed and that still hold rich data.
ProductSchema.index({ status: 1, 'lifecycle.discontinuedAt': 1 });

export const ProductModel: Model<ProductDoc> =
	(models.Product as Model<ProductDoc>) ?? model<ProductDoc>('Product', ProductSchema);
