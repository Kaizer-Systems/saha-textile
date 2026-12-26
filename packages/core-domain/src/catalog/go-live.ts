import type { GoLiveGap, Product, ProductVariant } from '@saha-textile/contracts';

import { PUBLISH_REQUIRED_ROLES } from '../media/seeded-roles';
import { hasPrice, sellingPriceINR, skusWithoutPrice } from './card-price';
import { type HsnRatesOnDay, hsnsWithoutRate, namedSkus, skusWithoutHsn } from './hsn';

/** The asset's own alt text per language, or null when the asset is not in the library. */
export type AssetAlt = (assetId: string) => Readonly<Record<string, string>> | null;

export interface GoLiveInput {
	product: Product;
	variants: readonly ProductVariant[];
	/** The shop's active languages. */
	locales: readonly string[];
	assetAlt: AssetAlt;
	/** The sizes the primary image has been made in. Null when it is not in the library. */
	primaryRoles?: readonly string[] | null;
	/**
	 * Brief 26 B8: the main category's HSN, which an empty product HSN follows. Given, a product with no HSN anywhere
	 * (its variants, itself or its category) can't go live; left out, HSN isn't checked.
	 */
	categoryHsn?: string | null;
	/** The GST rates of the day. Given, a code with no rate at a variant's price is a gap that names the variant. */
	hsnRates?: HsnRatesOnDay | null;
	/** The add-on template the product names is still there. Left out, it isn't checked. */
	addonTemplateFound?: boolean;
	/** The product's own FAQ questions, checked only while its FAQ is switched on. */
	faq?: readonly { question: Readonly<Record<string, string>>; answer: Readonly<Record<string, string>> }[];
}

/** The images a product shows: its gallery, or every combination's in order in compound mode. */
export function productGallery(product: Pick<Product, 'imageMode' | 'media'>): string[] {
	if (product.imageMode !== 'compound') return product.media.gallery;
	return [...new Set(product.media.compound.flatMap((row) => row.gallery))];
}

const filled = (value: string | undefined): boolean => !!value && value.trim().length > 0;

/** Looks that are only a colour, so each value needs one. */
const COLOUR_LOOKS: ReadonlySet<string> = new Set(['color_swatch', 'colour_chip']);
/**
 * Looks that are only a picture beside, at most, a name, so each value needs one. The picture tiles
 * (`image_tile`, `picture_row`) also carry the price and fall back to a placeholder, as before.
 */
const PICTURE_REQUIRED_LOOKS: ReadonlySet<string> = new Set(['image_swatch', 'picture_chip']);

function text(field: string, values: Readonly<Record<string, string>> | undefined, locales: readonly string[]) {
	return locales.filter((locale) => !filled(values?.[locale])).map((locale) => ({ field, locale }));
}

/**
 * Everything that stops a product going live. One rule for the form and the list: every
 * language-bound field in every active language, plus a category, a price and a primary image.
 */
export function goLiveGaps({
	product,
	variants,
	locales,
	assetAlt,
	primaryRoles,
	faq = [],
	categoryHsn,
	hsnRates,
	addonTemplateFound = true,
}: GoLiveInput): GoLiveGap[] {
	const gaps: GoLiveGap[] = [
		...text('title', product.title, locales),
		...text('short_description', product.shortDescription, locales),
		...text('description', product.description, locales),
		...text('meta_title', product.seo?.title, locales),
		...text('meta_description', product.seo?.description, locales),
	];
	for (const group of product.optionGroups) {
		gaps.push(...text(`option:${group.attributeCode}`, group.label, locales));
		for (const term of group.terms) {
			gaps.push(...text(`value:${group.attributeCode}:${term.code}`, term.label, locales));
			// A second line is optional, but once written in one language it is owed in every one.
			if (Object.values(term.subLabel ?? {}).some(filled)) {
				gaps.push(...text(`value_note:${group.attributeCode}:${term.code}`, term.subLabel, locales));
			}
			if (COLOUR_LOOKS.has(group.displayStyle) && !term.hex) {
				gaps.push({ field: `swatch_colour:${group.attributeCode}:${term.code}`, locale: null });
			}
			if (PICTURE_REQUIRED_LOOKS.has(group.displayStyle) && !term.swatchAssetId) {
				gaps.push({ field: `swatch_image:${group.attributeCode}:${term.code}`, locale: null });
			}
		}
	}
	if (product.faqEnabled) {
		faq.forEach((entry, index) => {
			gaps.push(...text(`faq_question:${index + 1}`, entry.question, locales));
			gaps.push(...text(`faq_answer:${index + 1}`, entry.answer, locales));
		});
	}
	const leadTime = product.estimatedDeliveryText;
	if (leadTime && filled(leadTime['en'])) gaps.push(...text('lead_time', leadTime, locales));
	const measures = product.optionGroups.some((group) => group.terms.some((term) => term.requiresMeasurements));
	// One named but deleted has no limits left to measure against.
	if (measures && !(product.addonTemplateCode && addonTemplateFound))
		gaps.push({ field: 'addon_template', locale: null });
	if (!product.categoryIds.length) gaps.push({ field: 'category', locale: null });
	// A bundle has no price of its own: its pieces are priced, and its own checks run in the builder (V2, V4).
	const priced =
		product.type === 'bundle' || variants.some((row) => hasPrice(sellingPriceINR(row.priceINR, row.salePriceINR)));
	const unpriced = product.type === 'bundle' ? [] : skusWithoutPrice(variants);
	if (!priced) gaps.push({ field: 'price', locale: null });
	// One colour or size left at nothing beside priced ones: it would be on the page and no bag would take it.
	else if (unpriced.length) gaps.push({ field: `price_variant:(${namedSkus(unpriced)})`, locale: null });
	// Brief 26 B8: the HSN sets the tax rate and goes on every invoice: a variant's own, the product's, or its category's.
	if (categoryHsn !== undefined) {
		if (skusWithoutHsn(product, variants, categoryHsn).length) gaps.push({ field: 'hsn', locale: null });
		// A code the day's rates don't know (a slip in typing) would be sold, and refused only by its tax invoice.
		for (const row of hsnRates ? hsnsWithoutRate(product, variants, categoryHsn, hsnRates) : []) {
			const where = row.onVariant ? 'hsn_rate_variant' : 'hsn_rate';
			gaps.push({ field: `${where}:${row.hsn}:(${namedSkus(row.skus)})`, locale: null });
		}
	}
	const primary = productGallery(product)[0];
	if (!primary) gaps.push({ field: 'primary_image', locale: null });
	else {
		const inherited = assetAlt(primary) ?? {};
		const override = product.media.altOverrides[primary] ?? {};
		const resolved = Object.fromEntries(
			locales.map((locale) => [locale, override[locale] || inherited[locale] || '']),
		);
		gaps.push(...text('image_alt', resolved, locales));
		if (primaryRoles && !PUBLISH_REQUIRED_ROLES.every((role) => primaryRoles.includes(role))) {
			gaps.push({ field: 'image_sizes', locale: null });
		}
	}
	return gaps;
}
