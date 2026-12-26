/** The API's admin catalogue shapes (`AdminProductList`, `AdminProductDetail`, `ProductMerchandisingWrite`). */

import type {
	FreeWith,
	ProductContentWrite,
	ProductTagChange,
	ProductVideo,
	QuickLength,
} from '@saha-textile/contracts';

export type CatalogBadgeCode = 'sale' | 'featured' | 'bestseller' | 'trending' | 'new' | 'low_stock' | 'back_in_stock';

export const CATALOG_BADGE_CODES: readonly CatalogBadgeCode[] = [
	'sale',
	'featured',
	'bestseller',
	'trending',
	'new',
	'low_stock',
	'back_in_stock',
];

export type CatalogProductStatus = 'draft' | 'live' | 'disabled' | 'discontinued';

export interface CatalogShipping {
	weightGrams: number | null;
	lengthCm: number | null;
	widthCm: number | null;
	heightCm: number | null;
}

export interface CatalogProductRow {
	/** Show on shop (D5); absent from older API builds means shown. */
	showOnShop?: boolean;
	type?: 'simple' | 'variable' | 'bundle';
	id: string;
	slug: string;
	sku: string;
	title: string;
	status: CatalogProductStatus;
	featured: boolean;
	sellingFromINR: number;
	stock: number;
	variantCount: number;
	thumbnailUrl: string | null;
	/** True once the product has been live: "Off shop" rather than "Not live yet" when it isn't. */
	wasLive?: boolean;
}

export interface CatalogProductList {
	items: CatalogProductRow[];
	total: number;
	page: number;
	pageSize: number;
}

export interface CatalogVariantView extends CatalogShipping {
	id: string;
	sku: string;
	label: string;
	isBase: boolean;
	mrpINR: number | null;
	sellingINR: number;
	/** On hand, in stock units (pieces, or tenths of a metre). */
	quantity: number;
	/** On hand but not for sale (P3). */
	held: number;
	/** Paid, not yet shipped (0 until DEC-STOCK-RESERVE). */
	inOrders: number;
	freeToSell: number;
	available: boolean;
	barcode: string | null;
	hsnCode: string | null;
	/** The variant's own picture and its version (owner, 17 Nov: "Variation image"). */
	image?: { assetId: string; versionId: string | null } | null;
}

/** The main category's defaults for HSN and returnability (F02). */
export interface CatalogMainCategory {
	id: string;
	name: string;
	hsnCode: string | null;
	returnable: boolean;
	/** The category's own shipping charges, for "Use Sarees's value" (prd01). */
	shipping?: Pick<CatalogShippingCharges, 'domesticINR' | 'internationalFirstINR' | 'internationalFurtherINR'> | null;
}

/** A product sold by the metre (shop brief A01); lengths in tenths of a metre. */
export interface CatalogMetreFields {
	shortestCutTenths: number | null;
	quickLengths: QuickLength[];
	widthInches: number | null;
	weightPerMetreGrams: number | null;
}

/** A product's own shipping charges in rupees; null follows the category. */
export interface CatalogShippingCharges {
	domesticINR: number | null;
	internationalFirstINR: number | null;
	internationalFurtherINR: number | null;
}

export interface CatalogProductDetail {
	/** Show on shop (D5) and Free with this product (P8). */
	showOnShop?: boolean;
	freeWith?: FreeWith | null;
	/** The product's tags, as stored: ids of the Tags list, as text. */
	tags?: string[];
	id: string;
	slug: string;
	sku: string;
	title: string;
	/** The product's last save, for a draft of changes' conflict check. */
	updatedAt?: string | null;
	type: 'simple' | 'variable' | 'bundle';
	status: CatalogProductStatus;
	published: boolean;
	featured: boolean;
	madeToOrder: boolean;
	estimatedDeliveryText: string | null;
	lowStockThreshold: number | null;
	pinnedBadges: CatalogBadgeCode[];
	hiddenBadges: CatalogBadgeCode[];
	addonPriceINR: number | null;
	replacementPath: string | null;
	shipping: CatalogShipping;
	/** The product's own shipping charges; null follows its main category (shipping brief prd01). */
	shippingCharges?: CatalogShippingCharges | null;
	/** Ships free in both zones, whatever the rule sets say. */
	freeShipping?: boolean;
	hsnCode: string | null;
	soldBy: 'piece' | 'metre';
	/** True once it has stock, stock history or orders: Sold by is then fixed. */
	soldByLocked: boolean;
	/** Null follows the main category. */
	returnable: boolean | null;
	mainCategory: CatalogMainCategory | null;
	metre: CatalogMetreFields;
	content: ProductContentWrite;
	images: Array<{ assetId: string; url: string; width: number; height: number }>;
	relatedProductIds: string[];
	upsellProductIds: string[];
	crossSellProductIds: string[];
	variants: CatalogVariantView[];
	/** Checked YouTube videos and Shorts, in order. */
	videos: ProductVideo[];
}

export interface CatalogVariantWrite extends CatalogShipping {
	id: string;
	sku: string;
	mrpINR: number | null;
	sellingINR: number;
	quantity: number;
	available: boolean;
	barcode: string | null;
	hsnCode: string | null;
}

export interface CatalogProductWrite {
	/** Show on shop (D5); absent keeps it. Free with this product (P8): null removes them, absent keeps them. */
	showOnShop?: boolean;
	freeWith?: FreeWith | null;
	/** The tags this save puts on and takes off; absent keeps them all. */
	tagChange?: ProductTagChange;
	sku: string;
	status: 'live' | 'disabled';
	featured: boolean;
	madeToOrder: boolean;
	estimatedDeliveryText: string | null;
	lowStockThreshold: number | null;
	pinnedBadges: CatalogBadgeCode[];
	hiddenBadges: CatalogBadgeCode[];
	addonPriceINR: number | null;
	shipping: CatalogShipping;
	/** The product's own shipping charges; null follows its main category (shipping brief prd01). */
	shippingCharges?: CatalogShippingCharges | null;
	/** Ships free in both zones, whatever the rule sets say. */
	freeShipping?: boolean;
	hsnCode: string | null;
	soldBy?: 'piece' | 'metre';
	returnable?: boolean | null;
	metre?: {
		shortestCutTenths: number;
		quickLengths: QuickLength[];
		widthInches: number | null;
		weightPerMetreGrams: number;
	};
	variants: CatalogVariantWrite[];
	slug?: string;
	content?: ProductContentWrite;
	relatedProductIds?: string[];
	upsellProductIds?: string[];
	crossSellProductIds?: string[];
	/** Replaces the product's videos when sent. */
	videos?: ProductVideo[];
}

export interface CatalogReplacementTarget {
	kind: 'product' | 'collection';
	path: string;
	label: string;
}
