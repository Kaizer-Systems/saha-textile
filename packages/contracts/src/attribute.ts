import { z } from 'zod';

import { CatalogRupee, filledFrom, I18nString, Id, LocalizedText, Slug } from './common';
import { SWATCH_COLOURS_MAX } from './values';

/**
 * Per-product business meaning of an option group (owner lock 2026-07-04).
 * `semanticRole` decides behavior; display style NEVER decides business behavior.
 * - `filter_only`      — searchable/filterable/display attribute; no SKU row.
 * - `variation_axis`   — generates variant matrix rows (changes SKU/stock/price/image/identity).
 * - `named_add_on`     — customizes an included sub-part/service (e.g. saree blouse design);
 *                        snapshots on the cart/order line; no variant Cartesian rows.
 * - `bundle_component_option` — resolves separate inventory/components via bundles.
 */
export const SemanticRole = z.enum(['filter_only', 'variation_axis', 'named_add_on', 'bundle_component_option']);
export type SemanticRole = z.infer<typeof SemanticRole>;

/** Default role for a global attribute definition (adds non-product-facing defaults). */
export const AttributeDefaultRole = z.enum([
	'filter_only',
	'variation_axis',
	'named_add_on',
	'bundle_component_option',
	'descriptive',
	'search',
]);
export type AttributeDefaultRole = z.infer<typeof AttributeDefaultRole>;

/**
 * Storefront option renderer (visual ONLY — owner lock 2026-07-04, canonical six;
 * `image_tile` ["Image V2"] + `radio_bar` added 2026-07-17 for storefront/admin parity).
 * Four more from the early renders (owner, 21 Nov 2026, product page brief P6), usable for
 * variations, add-ons and set pieces alike:
 * - `picture_row`  — picture left, name and price right, two per row (half the height of `image_tile`);
 * - `picture_chip` — a small round picture and the name in one pill;
 * - `size_v2`      — a size box with an optional second line under the name (`subLabel`);
 * - `colour_chip`  — a colour dot with its name; a sold-out colour is crossed out.
 */
export const OptionDisplayStyle = z.enum([
	'rectangle',
	'circle',
	'image_swatch',
	'color_swatch',
	'radio',
	'dropdown',
	'image_tile',
	'radio_bar',
	'picture_row',
	'picture_chip',
	'size_v2',
	'colour_chip',
]);
export type OptionDisplayStyle = z.infer<typeof OptionDisplayStyle>;

/**
 * What kind of value an attribute's terms carry. Named so storage can be derived from it
 * rather than re-typed beside it.
 */
export const AttributeValueType = z.enum(['term', 'color', 'number', 'text']);
export type AttributeValueType = z.infer<typeof AttributeValueType>;

/** Facet renderer for the category sidebar/off-canvas filter UI. */
export const FacetDisplayStyle = z.enum(['checkbox', 'swatch', 'range', 'rating', 'toggle', 'chips', 'radio']);
export type FacetDisplayStyle = z.infer<typeof FacetDisplayStyle>;

/** One colour of a value. */
export const HexColour = z.string().regex(/^#([0-9a-fA-F]{6})$/, 'must be a 6-digit hex colour');

/** The colours of a value after its first (`hex`), in the order the swatch draws them; left out when it has one. */
export const MoreHexColours = z
	.array(HexColour)
	.min(1)
	.max(SWATCH_COLOURS_MAX - 1);

/** One reusable term of a global attribute definition (with search aliases/transliterations). */
export const AttributeDefinitionTerm = z
	.object({
		code: z.string().min(1),
		label: I18nString,
		slug: Slug,
		/** Optional second line under the name, in each language ("Medium", "Waist 29–31 in"); drawn by `size_v2`. */
		subLabel: LocalizedText.optional(),
		/** Required when rendered as `color_swatch` or `colour_chip`. A value of several colours has its first here. */
		hex: HexColour.optional(),
		/** The second to fourth colour of a value of several ("Black and green"), drawn in the same circle. */
		moreHex: MoreHexColours.optional(),
		/** Required when rendered as `image_swatch` or `picture_chip`; drawn by `image_tile` and `picture_row` too. */
		swatchAssetId: Id.optional(),
		/** The version of the swatch picture (media brief: a place stores the photo and its version). */
		swatchVersionId: Id.optional(),
		aliases: z.array(z.string()).default([]),
		/** Base/material-only term (e.g. `no_stitching`, `no_blouse`) — maps to `isBaseVariant`. */
		isBase: z.boolean().default(false),
		/** Kept for products already using it, but no longer offered for new ones. */
		hidden: z.boolean().default(false),
	})
	.superRefine(({ hex, moreHex = [] }, ctx) => {
		const colours = [...(hex ? [hex] : []), ...moreHex].map((colour) => colour.toLowerCase());
		if (moreHex.length && !hex)
			ctx.addIssue({ code: 'custom', message: 'the first colour belongs in `hex`', path: ['hex'] });
		if (new Set(colours).size !== colours.length)
			ctx.addIssue({ code: 'custom', message: 'a value names each colour once', path: ['moreHex'] });
	});
export type AttributeDefinitionTerm = z.infer<typeof AttributeDefinitionTerm>;

/** Reusable filter defaults on a definition — public sidebar exposure is decided by `CategoryFacetConfig`. */
export const AttributeFilterConfig = z.object({
	visible: z.boolean().default(true),
	sortOrder: z.number().int().default(0),
	facetEligible: z.boolean().optional(),
	defaultFacetDisplayStyle: FacetDisplayStyle.optional(),
	defaultFacetLabel: I18nString.optional(),
	showCountsByDefault: z.boolean().optional(),
});
export type AttributeFilterConfig = z.infer<typeof AttributeFilterConfig>;

/**
 * Global attribute definition entity (`attributeDefinitions`) — Fastkart's
 * "Attribute" master. Business meaning is NOT decided globally: a product can
 * override `defaultRole`/`defaultDisplayStyle` per option group (toggle-based;
 * Color is filter/descriptive by default, variation-driving only when marked).
 */
export const AttributeDefinition = z.object({
	id: Id,
	code: z.string().min(1),
	label: I18nString,
	defaultRole: AttributeDefaultRole.default('filter_only'),
	defaultDisplayStyle: OptionDisplayStyle.default('rectangle'),
	valueType: AttributeValueType.default('term'),
	terms: z.array(AttributeDefinitionTerm).default([]),
	filterConfig: AttributeFilterConfig.optional(),
	createdAt: z.string().optional(),
	updatedAt: z.string().optional(),
});
export type AttributeDefinition = z.infer<typeof AttributeDefinition>;

/**
 * One measurement field. The stored unit is the only unit. `step` is the grain
 * the shopper's entry is snapped to (half an inch for a blouse).
 */
export const AddonTemplateField = z.object({
	code: z.string().min(1),
	label: I18nString,
	type: z.enum(['number', 'text', 'select']).default('number'),
	unit: z.enum(['in', 'cm']).optional(),
	required: z.boolean().default(false),
	options: z.array(z.string()).optional(),
	validation: z
		.object({
			min: z.number().optional(),
			max: z.number().optional(),
			step: z.number().positive().optional(),
			decimals: z.number().int().nonnegative().optional(),
		})
		.optional(),
});
export type AddonTemplateField = z.infer<typeof AddonTemplateField>;

/** One size of a size guide: its name and body measures, by field code, in each field's unit. */
export const SizeGuideRow = z.object({
	size: z.string().trim().min(1).max(20),
	values: z.record(z.string(), z.number().positive()),
});
export type SizeGuideRow = z.infer<typeof SizeGuideRow>;

/**
 * Reusable tailoring/customization template entity (`addonTemplates`), with
 * conditional visibility (e.g. blouse measurements apply only when the selected
 * term is not a base term). Measurement sets are data-driven per product —
 * never a hardcoded fixed field set (owner lock 2026-07-18).
 */
export const AddonTemplate = z.object({
	id: Id,
	code: z.string().min(1),
	label: I18nString,
	fields: z.array(AddonTemplateField).min(1),
	/** Written once here, shown on every product using this template. Empty hides the link. */
	sizeGuide: z.array(SizeGuideRow).default([]),
	/** Show these fields only when the referenced attribute has one of these terms selected. */
	appliesWhen: z
		.array(
			z.object({
				attributeCode: z.string().min(1),
				termCodes: z.array(z.string()).min(1),
			}),
		)
		.optional(),
	status: z.enum(['active', 'archived']).default('active'),
});
export type AddonTemplate = z.infer<typeof AddonTemplate>;

/** One measurement a template asks for. An empty range means anything goes. */
export const AddonTemplateFieldWrite = z
	.object({
		code: z.string().min(1),
		label: z.record(z.string(), z.string()),
		unit: z.enum(['in', 'cm']).default('in'),
		min: z.number().nullable().default(null),
		max: z.number().nullable().default(null),
		step: z.number().positive().nullable().default(null),
	})
	.superRefine(({ min, max, step }, ctx) => {
		if (min === null || max === null || (min === 0 && max === 0)) return;
		if (min >= max) ctx.addIssue({ code: 'custom', message: 'measure_min_above_max', path: ['min'] });
		if (step && !Number.isInteger(Number(((max - min) / step).toFixed(6)))) {
			ctx.addIssue({ code: 'custom', message: 'measure_step_uneven', path: ['step'] });
		}
	});
export type AddonTemplateFieldWrite = z.infer<typeof AddonTemplateFieldWrite>;

/**
 * A priced add-on and what it measures. Whole rupees. A product may override this amount. Its code names it, so the same
 * route adds one and saves one: `expectedUpdatedAt` is null for a new one.
 */
export const AddonTemplateWrite = z.object({
	code: z.string().min(1),
	label: z.record(z.string(), z.string()),
	priceINR: CatalogRupee,
	fields: z.array(AddonTemplateFieldWrite).max(30).default([]),
	sizeGuide: z.array(SizeGuideRow).max(20).default([]),
	...filledFrom,
});
export type AddonTemplateWrite = z.infer<typeof AddonTemplateWrite>;
