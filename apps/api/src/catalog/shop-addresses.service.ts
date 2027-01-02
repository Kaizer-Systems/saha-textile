import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { CatalogSitemap } from '@saha-textile/contracts';
import type { CategoryPlacementRepository, ProductRepository, SeoRouteRepository } from '@saha-textile/core-domain';

import { BlogPublicService } from '../blog/blog-public.service';
import { CATEGORY_PLACEMENT_REPOSITORY, PRODUCT_REPOSITORY, SEO_ROUTE_REPOSITORY } from '../infra/tokens';
import { LanguageStore } from '../languages/language-store';

/**
 * The most addresses in one part, and so in one sitemap file. The sitemap protocol allows a file 50,000 addresses and
 * 50 MB, whichever comes first. Each address in the shop's file also names its versions in every other language, so the
 * size comes first: 10,000 stay under it with ten languages and addresses of 300 letters.
 */
export const SITEMAP_PART_ADDRESSES = 10_000;

/** What one reading of the addresses starts from; the products themselves are read a part at a time. */
interface Outline {
	locales: readonly string[];
	/** Home, the categories and the posts, without a language. They come first, before the products. */
	pages: readonly string[];
	/** Pages and products in one part: each has an address in every language, all in the same part. */
	size: number;
	parts: number;
	/** The addresses search engines are asked not to list. */
	left: ReadonlySet<string>;
}

/**
 * The addresses the shop serves and search engines may list: Home, each live category at its own address, each live blog
 * post, and each product that is live and shown on the shop, in every language the shop shows. They are worked out from
 * those records at the moment of asking, and no list of them is stored, so an item that is made, renamed, hidden or
 * removed is right in the next answer, whoever saved it. The sitemap and the counts of Settings › Languages read them
 * here, and nowhere else.
 */
@Injectable()
export class ShopAddresses {
	constructor(
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		@Inject(CATEGORY_PLACEMENT_REPOSITORY) private readonly placements: CategoryPlacementRepository,
		@Inject(SEO_ROUTE_REPOSITORY) private readonly stored: SeoRouteRepository,
		private readonly blog: BlogPublicService,
		private readonly languages: LanguageStore,
	) {}

	/** One part of the addresses, and how many parts there are. A part that is not there is refused. */
	async part(part: number): Promise<CatalogSitemap> {
		const outline = await this.outline();
		if (part > outline.parts) throw new NotFoundException(`There are ${outline.parts} parts`);
		return { paths: await this.read(outline, part), parts: outline.parts };
	}

	/** How many addresses each language of the shop has. */
	async counts(): Promise<ReadonlyMap<string, number>> {
		const outline = await this.outline();
		const counts = new Map(outline.locales.map((locale) => [locale, 0]));
		for (let part = 1; part <= outline.parts; part += 1) {
			for (const path of await this.read(outline, part)) {
				const locale = path.split('/', 2)[1] as string;
				counts.set(locale, (counts.get(locale) as number) + 1);
			}
		}
		return counts;
	}

	private async outline(): Promise<Outline> {
		const [collections, posts, products, left] = await Promise.all([
			this.placements.listLivePaths(),
			this.blog.sitemapPaths(),
			this.products.countPublicSlugs(),
			this.stored.listNotIndexable(),
		]);
		const locales = this.languages.shop();
		// In one order whoever asks, so two parts asked for apart neither repeat nor miss one.
		const pages = ['/', ...[...collections.map((path) => `/collections/${path}`), ...posts].sort()];
		const size = Math.floor(SITEMAP_PART_ADDRESSES / locales.length);
		return {
			locales,
			pages,
			size,
			parts: Math.ceil((pages.length + products) / size),
			left: new Set(left.map(({ locale, path }) => `/${locale}${path}`)),
		};
	}

	private async read({ locales, pages, size, left }: Outline, part: number): Promise<string[]> {
		const from = (part - 1) * size;
		const own = pages.slice(from, from + size);
		const limit = size - own.length;
		const skip = Math.max(0, from - pages.length);
		// A limit of 0 would mean "all of them" to the database.
		const slugs = limit ? await this.products.listPublicSlugs({ skip, limit }) : [];
		return [...own, ...slugs.map((slug) => `/product/${slug}`)]
			.flatMap((path) => locales.map((locale) => `/${locale}${path}`))
			.filter((path) => !left.has(path))
			.sort();
	}
}
