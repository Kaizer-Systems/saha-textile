import { IAttachment } from './attachment.interface';
import { IAttribute, IAttributeValue } from './attribute.interface';
import { ICategory } from './category.interface';
import { IPaginateModel } from './core.interface';
import {
	IAddonGroup,
	IBundle,
	IFreeWith,
	IMeasurementField,
	ISemanticAttribute,
	ISizeGuide,
} from './product-detail.interface';
import { IReview } from './review.interface';
import { IStores } from './store.interface';
import { ITag } from './tag.interface';
import { ITax } from './tax.interface';
import { IVideo } from './video.interface';

import type { MetreRule } from '@core/catalog/metre-length';

/** A real sale, as the popup shows it. Product and time only. */
export interface IRecentPurchase {
	product: IProduct;
	purchasedAt: string;
}

export interface IProductModel extends IPaginateModel {
	data: IProduct[];
}

export interface IProduct {
	/** The catalogue's opaque id. Demo widgets still carry numbers. */
	id: number | string;
	name: string;
	slug: string;
	short_description: string;
	description: string;
	type: string;
	product_thumbnail_id?: number;
	product_thumbnail?: IAttachment;
	product_galleries_id?: [];
	product_galleries?: IAttachment[];
	weight: number;
	price: number;
	sale_price: number;
	discount: number;
	is_sale_enable: boolean | number;
	sale_starts_at: string;
	sale_expired_at: string;
	sku: string;
	stock_status: string;
	stock: string;
	visible_time: string;
	quantity: number;
	store_id?: number;
	size_guide?: ISizeGuide;
	saree_length_m?: number | null;
	/** Piece, or fabric by the metre (shop brief): then every quantity is tenths of a metre. */
	sold_by?: 'piece' | 'metre';
	/** A set's card (bundle builder brief G02): its pieces, and whether the shopper must choose before adding. */
	set_card?: { pieces: number; choose: boolean } | null;
	/** A listing card's product with a variant or add-on to pick first: its Add opens the options popup. */
	has_options?: boolean;
	/** Made to order keeps selling whatever the stock (no length limit for fabric). */
	made_to_order?: boolean;
	/** The metre rules (shortest cut, step, quick lengths, width) of a metre product. */
	metre_rule?: MetreRule | null;
	/** YouTube videos and Shorts: photo-strip tiles after the photos, and the Description tab. */
	videos?: IVideo[];
	blouse_piece_m?: number | null;
	estimated_delivery_text: string;
	return_policy_text: string;
	safe_checkout: boolean;
	secure_checkout: boolean;
	social_share: boolean;
	encourage_order: boolean;
	encourage_view: boolean;
	is_free_shipping: boolean;
	is_featured: boolean | number;
	is_trending: boolean;
	is_return: boolean | number;
	shipping_days: number;
	tax_id: number;
	tax: ITax;
	status: boolean;
	meta_title: string;
	meta_description: string;
	product_meta_image: IAttachment;
	/** The tall 1080×1920 card for WhatsApp Status and Instagram Stories, once the image pipeline has made it. */
	share_story_image?: IAttachment;
	/** The product code, for the short `/p/<code>` address. */
	product_code?: string;
	product_meta_image_id: number;
	tags: ITag[];
	tag: ITag;
	categories: ICategory[];
	category: ICategory;
	store?: IStores;
	store_name?: string;
	orders_count: string | number;
	order_amount: string | number;
	attribute_values: [];
	variations: IVariation[];
	variants: IVariant[];
	attributes: IAttribute[];
	attributes_ids: number[];
	/**
	 * PDP semantic-role additions (KB §03/§04). Optional so legacy/simple
	 * products are unaffected. See product-detail.interface.ts.
	 */
	semantic_role?: 'simple' | 'variation_axis' | 'named_add_on' | 'bundle';
	semantic_attributes?: ISemanticAttribute[]; // filter_only display attributes
	/** The product page FAQ (its own questions, then its categories'), in the page language. */
	faq?: Array<{ question: string; answer: string }>;
	addon_groups?: IAddonGroup[]; // named_add_on option groups
	measurement_fields?: IMeasurementField[]; // tailoring inputs for add-on/bundle
	/** The measurement template's name ("Suit measurements"), shown on the measurement row. */
	measurement_title?: string;
	bundle?: IBundle; // true composite/kit
	/** Free with this product (P8). */
	free_with?: IFreeWith;
	related_blog_ids?: number[]; // blogs the admin linked to this (or parent) product
	is_random_related_products: boolean;
	related_products: number[];
	cross_sell_products: number[];
	pivot?: IPivotProduct;
	created_by_id: number;
	is_approved: boolean;
	/** The two badge slots the API chose: one promotion, one stock fact. */
	card_badges?: { primary: string | null; secondary: string | null; left?: number | null };
	unknown_variant?: boolean;
	breadcrumb_trail?: Array<{ name: string; path: string }>;
	total_in_approved_products: number;
	published_at: string;
	reviews: IReview[];
	reviews_count: number;
	rating_count: number;
	review_ratings: number[];
	user_review: IReview;
	can_review: boolean;
	created_at?: string;
	updated_at?: string;
	deleted_at?: string;
}

export interface IPivotProduct {
	order_id: number;
	product_id: number;
	quantity: number;
	shipping_cost: number;
	single_price: number;
	subtotal: number;
	variation_id?: number;
	variation: IVariation;
	is_refunded: number;
}

export interface IVariation {
	id: number | string;
	name: string;
	price: number;
	sale_price: number;
	stock_status: string;
	sku: string;
	discount: number;
	quantity: number;
	variation_image: IAttachment;
	variation_galleries?: IAttachment[];
	variation_image_id: number;
	variation_options: IVariationOption[];
	attribute_values: IAttributeValue[];
	selected_variation: string;
	status: boolean;
}

export interface IVariationOption {
	name: string;
	value: string;
}

export interface IVariant {
	id: number | null;
	attribute_values: number[] | null;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- vendor variant shape, typed during state migration
	options: any;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- vendor variant shape, typed during state migration
	variant_option: any;
}

export interface ISelectedVariant {
	id: number;
	attribute_id: number;
}

/** A product's saved relation rails, each capped at 12 cards by the API. */
export interface IProductRelations {
	related: IProduct[];
	upsell: IProduct[];
	crossSell: IProduct[];
	boughtTogether: IProduct[];
}
