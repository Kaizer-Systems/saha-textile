import { NotFoundException } from '@nestjs/common';
import { CatalogSitemap, CatalogSitemapQuery } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ShopAddresses, SITEMAP_PART_ADDRESSES } from '../src/catalog/shop-addresses.service';
import { LanguageStore } from '../src/languages/language-store';

interface Shop {
	products?: string[];
	collections?: string[];
	posts?: string[];
	languages?: string[];
	notListed?: { path: string; locale: string }[];
}

/** The shop's records, in the order the database answers them. */
const shop = ({ products = [], collections = [], posts = [], languages = ['en', 'bn'], notListed = [] }: Shop = {}) => {
	const slugs = [...products].sort();
	const listPublicSlugs = vi.fn(async ({ skip, limit }: { skip: number; limit: number }) =>
		slugs.slice(skip, skip + limit),
	);
	const addresses = new ShopAddresses(
		{ listPublicSlugs, countPublicSlugs: async () => slugs.length } as never,
		{ listLivePaths: async () => collections } as never,
		{ listNotIndexable: async () => notListed } as never,
		{ sitemapPaths: async () => posts.map((slug) => `/blog/${slug}`) } as never,
		LanguageStore.fixed(languages),
	);
	return { addresses, listPublicSlugs };
};

/** Every part, as the shop reads them: each asked for by itself. */
async function everyPart(addresses: ShopAddresses): Promise<CatalogSitemap[]> {
	const first = await addresses.part(1);
	const rest = Array.from({ length: first.parts - 1 }, (_, index) => addresses.part(index + 2));
	return [first, ...(await Promise.all(rest))];
}

const many = (count: number, name: string) => Array.from({ length: count }, (_, n) => `${name}-${n + 1}`);

describe('the addresses the shop serves', () => {
	it('lists Home, the live categories, the live posts and the live products in every language of the shop', async () => {
		const { addresses } = shop({ products: ['tant'], collections: ['sarees', 'sarees/silk'], posts: ['looms'] });
		const answer = await addresses.part(1);
		expect(CatalogSitemap.parse(answer)).toEqual({
			paths: [
				'/bn/',
				'/bn/blog/looms',
				'/bn/collections/sarees',
				'/bn/collections/sarees/silk',
				'/bn/product/tant',
				'/en/',
				'/en/blog/looms',
				'/en/collections/sarees',
				'/en/collections/sarees/silk',
				'/en/product/tant',
			],
			parts: 1,
		});
		expect(await addresses.counts()).toEqual(
			new Map([
				['en', 5],
				['bn', 5],
			]),
		);
	});

	it('follows the shop’s languages, and has Home on a shop with nothing in it', async () => {
		expect((await shop({ languages: ['en'] }).addresses.part(1)).paths).toEqual(['/en/']);
		expect((await shop({ languages: ['en', 'hi'], products: ['tant'] }).addresses.part(1)).paths).toEqual([
			'/en/',
			'/en/product/tant',
			'/hi/',
			'/hi/product/tant',
		]);
	});

	it('leaves out an address search engines are asked not to list, in that language only', async () => {
		const { addresses } = shop({
			products: ['tant'],
			notListed: [
				{ path: '/product/tant', locale: 'bn' },
				{ path: '/product/long-gone', locale: 'en' },
			],
		});
		expect((await addresses.part(1)).paths).toEqual(['/bn/', '/en/', '/en/product/tant']);
		expect(Object.fromEntries(await addresses.counts())).toEqual({ en: 2, bn: 1 });
	});

	it('gives a long catalogue in parts that fit one file each, every address once and its languages together', async () => {
		const size = SITEMAP_PART_ADDRESSES / 2;
		const products = many(size * 2 + 7, 'saree');
		const { addresses, listPublicSlugs } = shop({ products, collections: ['sarees'], posts: ['looms'] });
		const parts = await everyPart(addresses);
		expect(parts.map((part) => [part.parts, part.paths.length])).toEqual([
			[3, SITEMAP_PART_ADDRESSES],
			[3, SITEMAP_PART_ADDRESSES],
			// Home, a category and a post came first, so three products more than the seven moved here.
			[3, 20],
		]);
		const all = parts.flatMap((part) => part.paths);
		expect(new Set(all).size).toBe(all.length);
		expect(all.filter((path) => path.startsWith('/en/product/')).sort()).toEqual(
			products.map((slug) => `/en/product/${slug}`).sort(),
		);
		for (const { paths } of parts) {
			const english = paths.filter((path) => path.startsWith('/en/')).map((path) => path.slice(3));
			expect(paths.filter((path) => path.startsWith('/bn/')).map((path) => path.slice(3))).toEqual(english);
		}
		// Only the products of the part are read.
		expect(listPublicSlugs.mock.calls.map(([range]) => range)).toEqual([
			{ skip: 0, limit: size - 3 },
			{ skip: size - 3, limit: size },
			{ skip: size * 2 - 3, limit: size },
		]);
		expect(Object.fromEntries(await addresses.counts())).toEqual({
			en: products.length + 3,
			bn: products.length + 3,
		});
	});

	it('reads no product for a part that is full of other pages', async () => {
		const size = SITEMAP_PART_ADDRESSES / 2;
		const { addresses, listPublicSlugs } = shop({ products: ['tant'], posts: many(size, 'post') });
		const [first, second] = await everyPart(addresses);
		expect(first?.paths).toHaveLength(SITEMAP_PART_ADDRESSES);
		expect(listPublicSlugs.mock.calls).toEqual([[{ skip: 0, limit: size - 1 }]]);
		expect(second?.paths).toHaveLength(4);
	});

	it('refuses a part that is not there', async () => {
		await expect(shop({ products: ['tant'] }).addresses.part(2)).rejects.toBeInstanceOf(NotFoundException);
		expect(CatalogSitemapQuery.parse({})).toEqual({ part: 1 });
		expect(CatalogSitemapQuery.parse({ part: '3' })).toEqual({ part: 3 });
		for (const part of ['0', '-1', '1.5', 'all', '50001'])
			expect(CatalogSitemapQuery.safeParse({ part }).success).toBe(false);
	});
});
