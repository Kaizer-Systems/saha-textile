import type { Product, ProductVariant, TaxRuleEntry } from '@saha-textile/contracts';

import { hsnRateOn } from '../templates/law-values';
import { sellingPriceINR } from './card-price';

/**
 * The HSN a piece is sold and invoiced under: its variant's own, else its product's, else its main category's (owner
 * decisions DEC-TAX-HSN and PD3). Null when none of them has one.
 */
export function hsnSoldUnder(
	variantHsn: string | null | undefined,
	productHsn: string | null | undefined,
	categoryHsn: string | null | undefined,
): string | null {
	return variantHsn || productHsn || categoryHsn || null;
}

/** RS-HSN-RATES as the company has it installed, read on one day. */
export interface HsnRatesOnDay {
	entries: readonly TaxRuleEntry[];
	on: string;
}

/** A code its tax invoice would find no GST rate for, and the variants sold under it. */
export interface HsnWithoutRate {
	hsn: string;
	skus: string[];
	/** Typed on a variant itself, not taken from its product or category. */
	onVariant: boolean;
}

type HsnProduct = Pick<Product, 'type' | 'hsnCode'>;
type HsnVariant = Pick<ProductVariant, 'sku' | 'priceINR' | 'salePriceINR' | 'taxProfile'>;

/**
 * The codes of a product's variants that give no GST rate on a day at the variant's price, with its sale or without:
 * their tax invoice would be refused after the buyer has paid. The price is the one the invoice's rate is read at: tax
 * included, a piece's, and a whole metre's for fabric (`buildInvoiceLines`), which is how both are priced. A set has no
 * code of its own: its pieces are sold under theirs.
 */
export function hsnsWithoutRate(
	product: HsnProduct,
	variants: readonly HsnVariant[],
	categoryHsn: string | null,
	rates: HsnRatesOnDay,
): HsnWithoutRate[] {
	if (product.type === 'bundle') return [];
	const found = new Map<string, HsnWithoutRate>();
	for (const variant of variants) {
		const hsn = hsnSoldUnder(variant.taxProfile?.hsnCode, product.hsnCode, categoryHsn);
		if (!hsn) continue;
		const prices = [variant.priceINR, sellingPriceINR(variant.priceINR, variant.salePriceINR)];
		if (prices.every((price) => hsnRateOn(rates.entries, hsn, price, rates.on) !== null)) continue;
		const row = found.get(hsn) ?? { hsn, skus: [], onVariant: false };
		row.skus.push(variant.sku);
		row.onVariant ||= variant.taxProfile?.hsnCode === hsn;
		found.set(hsn, row);
	}
	return [...found.values()];
}

/** The variants with no HSN of their own, their product's or its category's: no tax invoice can name one. */
export function skusWithoutHsn(
	product: HsnProduct,
	variants: readonly HsnVariant[],
	categoryHsn: string | null,
): string[] {
	if (product.type === 'bundle') return [];
	return variants.flatMap((variant) =>
		hsnSoldUnder(variant.taxProfile?.hsnCode, product.hsnCode, categoryHsn) ? [] : [variant.sku],
	);
}

/**
 * Whether a code gives a GST rate on a day: at every price, at some prices only, or at none. A rate changes only at the
 * edge of a band, so the prices at each edge and one paisa above it, and one below every edge, answer for all of them.
 */
export function hsnRateCover(hsn: string, rates: HsnRatesOnDay): 'every_price' | 'some_prices' | 'none' {
	const edges = rates.entries.flatMap((entry) => [entry.hsnRate?.aboveINR ?? 0, entry.hsnRate?.upToINR ?? 0]);
	const prices = [...new Set([0, ...edges])].flatMap((edge) => [edge, edge + 0.01]);
	const rated = prices.filter((price) => price > 0 && hsnRateOn(rates.entries, hsn, price, rates.on) !== null);
	if (!rated.length) return 'none';
	return rated.length === prices.length - 1 ? 'every_price' : 'some_prices';
}

/** SKUs as a sentence names them: the first three, then how many more. */
export function namedSkus(skus: readonly string[]): string {
	const shown = skus.slice(0, 3).join(', ');
	return skus.length > 3 ? `${shown} +${skus.length - 3}` : shown;
}
