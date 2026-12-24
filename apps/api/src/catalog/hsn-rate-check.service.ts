import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
	type Category,
	type HsnWithoutRateNote,
	mainCategoryId,
	type Product,
	type ProductVariant,
} from '@saha-textile/contracts';
import {
	type CategoryRepository,
	type CompanyRepository,
	hsnRateCover,
	type HsnRatesOnDay,
	hsnsWithoutRate,
	type HsnWithoutRate,
	istDay,
	namedSkus,
	type ProductRepository,
	type ProductVariantRepository,
	skusWithoutHsn,
	termsOn,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { codedRefusal } from '../common/coded-refusal';
import { hsnRates } from '../gst/gst-law-entries';
import {
	CATEGORY_REPOSITORY,
	COMPANY_REPOSITORY,
	PRODUCT_REPOSITORY,
	PRODUCT_VARIANT_REPOSITORY,
} from '../infra/tokens';

/** A live product and the first of its codes that gives no GST rate today. */
export interface LiveHsnWithoutRate extends HsnWithoutRate {
	product: Product;
}

/**
 * Whether what is on sale can be put on a tax invoice: a code the GST rate list (RS-HSN-RATES, by the day) does not
 * know is refused only when the invoice is made, after the buyer has paid. Go Live, the save of a live product, the
 * category's save and the Worklist ask here. No rate or list is kept outside the rule set.
 */
@Injectable()
export class HsnRateCheck {
	constructor(
		@Inject(PRODUCT_REPOSITORY)
		private readonly products: Pick<ProductRepository, 'liveHsnCodes' | 'listLiveUnderHsn' | 'listByMainCategory'>,
		@Inject(PRODUCT_VARIANT_REPOSITORY)
		private readonly variants: Pick<ProductVariantRepository, 'listForProducts'>,
		@Inject(CATEGORY_REPOSITORY) private readonly categories: Pick<CategoryRepository, 'tree'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'listRegistrations'>,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
	) {}

	/**
	 * Today's rates, or null while no invoice of the company needs one: every active GST registration is under
	 * composition, whose bill of supply charges no tax.
	 */
	async ratesToday(now = new Date()): Promise<HsnRatesOnDay | null> {
		const on = istDay(now);
		const active = (await this.company.listRegistrations()).filter((registration) => registration.active);
		if (active.length && active.every((registration) => termsOn(registration, on)?.kind === 'composition'))
			return null;
		return { entries: await hsnRates(this.templates), on };
	}

	/**
	 * Refuses the save of a live product that could no longer be invoiced: a code with no GST rate today, or a variant
	 * whose code the save takes away. One that was on sale with no code at all before may still be saved.
	 */
	async refuseUnratedSave(
		before: { product: Product; variants: readonly ProductVariant[]; categoryHsn: string | null },
		after: { product: Product; variants: readonly ProductVariant[]; categoryHsn: string | null },
		now = new Date(),
	): Promise<void> {
		const missing = skusWithoutHsn(after.product, after.variants, after.categoryHsn);
		const missed = skusWithoutHsn(before.product, before.variants, before.categoryHsn);
		if (missing.length && !missed.length)
			throw new BadRequestException(
				codedRefusal('product_hsn_missing', `No HSN code: ${namedSkus(missing)}`, 'hsnCode', {
					sku: namedSkus(missing),
				}),
			);
		const rates = await this.ratesToday(now);
		const unrated = rates ? hsnsWithoutRate(after.product, after.variants, after.categoryHsn, rates)[0] : undefined;
		if (unrated)
			throw new BadRequestException(
				codedRefusal(
					'product_hsn_no_rate',
					`No GST rate is known for HSN ${unrated.hsn}: ${namedSkus(unrated.skus)}`,
					'hsnCode',
					{ hsn: unrated.hsn, sku: namedSkus(unrated.skus) },
				),
			);
	}

	/**
	 * What a saved category says when its own code has no GST rate today: the code, how many products take it from the
	 * category (their own is empty or the same) and how many of those are on sale. Null while there is nothing to say.
	 */
	async categoryNote(
		category: Pick<Category, 'id' | 'hsnCode'>,
		now = new Date(),
	): Promise<HsnWithoutRateNote | null> {
		const hsn = category.hsnCode ?? null;
		const rates = hsn ? await this.ratesToday(now) : null;
		if (!hsn || !rates || hsnRateCover(hsn, rates) !== 'none') return null;
		const following = (await this.products.listByMainCategory(category.id)).filter(
			(product) => product.type !== 'bundle' && (product.hsnCode === null || product.hsnCode === hsn),
		);
		return { hsn, products: following.length, live: following.filter((row) => row.status === 'live').length };
	}

	/**
	 * The live products a tax invoice can't be made for today, up to `limit`: a rate may have ended since they went
	 * live. The codes in use are few, so the products are read only for a code that lacks a rate.
	 */
	async liveWithoutRate(limit: number, now = new Date()): Promise<LiveHsnWithoutRate[]> {
		const rates = await this.ratesToday(now);
		if (!rates) return [];
		const categories = await this.categories.tree();
		const used = new Set([
			...(await this.products.liveHsnCodes()),
			...categories.flatMap((category) => category.hsnCode ?? []),
		]);
		const codes = [...used].filter((hsn) => hsnRateCover(hsn, rates) !== 'every_price');
		if (!codes.length) return [];
		const categoryHsn = new Map(categories.map((category) => [category.id, category.hsnCode ?? null]));
		const products = await this.products.listLiveUnderHsn({
			codes,
			categoryIds: categories.flatMap((c) => (c.hsnCode && codes.includes(c.hsnCode) ? [c.id] : [])),
			limit,
		});
		const variants = await this.variants.listForProducts(
			products.map((product) => product.id),
			'admin',
		);
		return products.flatMap((product) => {
			const [first] = hsnsWithoutRate(
				product,
				variants.filter((row) => row.productId === product.id),
				categoryHsn.get(mainCategoryId(product.categoryIds) ?? '') ?? null,
				rates,
			);
			return first ? [{ product, ...first }] : [];
		});
	}
}
