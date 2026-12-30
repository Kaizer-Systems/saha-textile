import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { type CatalogCard, PageSection, Product, ProductVariant, ResolvedPageSection } from '@saha-textile/contracts';
import { isShownOnShop, type ProductFilter } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

import { withCatalogLocale } from '../src/catalog/catalog-locale';
import { CatalogPublicService, type ProductRowAsk } from '../src/catalog/catalog-public.service';
import { CatalogModule } from '../src/catalog/catalog.module';
import { LanguageStore } from '../src/languages/language-store';
import { PageBuilderModule } from '../src/page-builder/page-builder.module';
import { PageBuilderService } from '../src/page-builder/page-builder.service';
import { PagePreviewService } from '../src/page-builder/page-preview.service';
import { memoryLayouts } from './page-builder-memory';

/**
 * Page Builder's product rows by category, by tag and of picked products (brief, Product rows: "a category, a tag or
 * hand-picked; 4–12 cards; leave out sold-out", drawn on the server): the cards themselves, and the page's one answer
 * that carries them to the shop and to the builder's preview.
 */
type Row = z.output<typeof Product>;
interface Stocked {
	id: string;
	/** Pieces to sell; none: sold out. */
	stock?: number;
	over?: Record<string, unknown>;
}

const NOW = new Date('2026-12-29T06:00:00.000Z');

/** A shop with these products, the first the newest. Its lists keep the store's own promises: who sees what, in order. */
const shop = (stocked: readonly Stocked[], tree: { id: string; ancestors: string[] }[] | null = []) => {
	const rows: Row[] = stocked.map(({ id, over }) =>
		Product.parse({
			id,
			type: 'simple',
			sku: id.toUpperCase(),
			slug: id.replaceAll('_', '-'),
			title: { en: `Saree ${id}`, bn: `শাড়ি ${id}` },
			basePriceINR: 1000,
			status: 'live',
			...over,
		}),
	);
	const variants = stocked.map(({ id, stock = 1 }) =>
		ProductVariant.parse({
			id: `var_${id}`,
			productId: id,
			sku: `${id.toUpperCase()}-1`,
			status: 'live',
			optionSelections: [{ attributeCode: 'size', termCode: 'free' }],
			optionSelectionHash: 'size:free',
			isBaseVariant: true,
			priceINR: 1000,
			stock: { quantity: stock },
		}),
	);
	const list = vi.fn(async (asked: ProductFilter) => {
		// A public list never reads tags (ProductFilter), so one asked for by tag as the public would answer every product.
		const admin = asked.audience === 'admin';
		const found = rows.filter(
			(row) =>
				(admin ? !asked.status || row.status === asked.status : isShownOnShop(row)) &&
				(asked.shop !== 'shown' || row.showOnShop !== false) &&
				(!asked.categoryIds?.length || row.categoryIds.some((id) => asked.categoryIds?.includes(id))) &&
				(!admin || !asked.tagIds || row.tags.some((id) => asked.tagIds?.includes(id))),
		);
		const { page = 1, pageSize = 20 } = asked;
		return { items: found.slice((page - 1) * pageSize, page * pageSize), total: found.length, page, pageSize };
	});
	const products = {
		list,
		findById: async (id: string) => rows.find((row) => row.id === id && row.status === 'live') ?? null,
	};
	const catalog = new CatalogPublicService(
		products as never,
		{
			listForProducts: async (ids: string[]) => variants.filter((row) => ids.includes(row.productId)),
		} as never,
		null,
		null,
		null,
		null,
		null,
		null,
		tree && ({ tree: async () => tree } as never),
	);
	return { catalog, list, rows, tree };
};

const ask = (over: Partial<ProductRowAsk>): ProductRowAsk => ({
	source: 'category',
	sourceIds: [],
	cards: 8,
	leaveOutSoldOut: true,
	...over,
});
const ids = (cards: readonly CatalogCard[]) => cards.map((card) => card.id);
const filed = (...categoryIds: string[]) => ({ categoryIds });
const tagged = (...tags: string[]) => ({ tags });

describe('the cards of a page’s product row', () => {
	it('by category: what is filed in it or under it, newest first, and under it still after a move', async () => {
		const { catalog, tree } = shop(
			[
				{ id: 'p_silk', over: filed('cat_silk') },
				{ id: 'p_suit', over: filed('cat_suits') },
				{ id: 'p_banarasi', over: filed('cat_banarasi') },
				{ id: 'p_saree', over: filed('cat_sarees') },
			],
			[
				{ id: 'cat_sarees', ancestors: [] },
				{ id: 'cat_silk', ancestors: ['cat_sarees'] },
				{ id: 'cat_banarasi', ancestors: ['cat_sarees', 'cat_silk'] },
				{ id: 'cat_suits', ancestors: [] },
			],
		);
		const row = (id: string) => catalog.rowCards(ask({ sourceIds: [id] })).then(ids);
		expect(await row('cat_sarees')).toEqual(['p_silk', 'p_banarasi', 'p_saree']);
		expect(await row('cat_silk')).toEqual(['p_silk', 'p_banarasi']);
		expect(await row('cat_suits')).toEqual(['p_suit']);

		// Silk moves under Suits, and Banarasi with it: every row follows at once, though no product was touched.
		tree?.splice(
			1,
			2,
			{ id: 'cat_silk', ancestors: ['cat_suits'] },
			{ id: 'cat_banarasi', ancestors: ['cat_suits', 'cat_silk'] },
		);
		expect(await row('cat_sarees')).toEqual(['p_saree']);
		expect(await row('cat_suits')).toEqual(['p_silk', 'p_suit', 'p_banarasi']);
		expect(await row('cat_silk')).toEqual(['p_silk', 'p_banarasi']);
	});

	it('by category: as many as the row’s cards, and none for a category that is gone or a row that names none', async () => {
		const many = Array.from({ length: 15 }, (_, at) => ({ id: `p_${at}`, over: filed('cat_silk') }));
		const { catalog, list } = shop(many);
		expect(ids(await catalog.rowCards(ask({ sourceIds: ['cat_silk'], cards: 4 })))).toEqual([
			'p_0',
			'p_1',
			'p_2',
			'p_3',
		]);
		expect(await catalog.rowCards(ask({ sourceIds: ['cat_gone'] }))).toEqual([]);
		list.mockClear();
		// Asking for no category in particular would be asking for every product.
		expect(await catalog.rowCards(ask({}))).toEqual([]);
		expect(await catalog.rowCards(ask({ source: 'tag' }))).toEqual([]);
		expect(list).not.toHaveBeenCalled();
	});

	it('by category: the category itself where no tree is kept', async () => {
		const { catalog } = shop([{ id: 'p_silk', over: filed('cat_silk') }], null);
		expect(ids(await catalog.rowCards(ask({ sourceIds: ['cat_silk'] })))).toEqual(['p_silk']);
	});

	it('by tag: what a shopper may see, newest first, and no card says which tag', async () => {
		const { catalog } = shop([
			{ id: 'p_draft', over: { ...tagged('tag_puja'), status: 'draft' } },
			{ id: 'p_new', over: tagged('tag_puja', 'tag_silk') },
			{ id: 'p_other', over: tagged('tag_silk') },
			{ id: 'p_hidden', over: { ...tagged('tag_puja'), showOnShop: false } },
			{ id: 'p_old', over: tagged('tag_puja') },
		]);
		const cards = await catalog.rowCards(ask({ source: 'tag', sourceIds: ['tag_puja'] }));
		expect(ids(cards)).toEqual(['p_new', 'p_old']);
		expect(JSON.stringify(cards)).not.toContain('tag_');
		expect(await catalog.rowCards(ask({ source: 'tag', sourceIds: ['tag_gone'] }))).toEqual([]);
	});

	it('picked: exactly those, in the order picked, each once, without what is off the shop or gone', async () => {
		const { catalog, rows } = shop([{ id: 'p_1' }, { id: 'p_2' }, { id: 'p_3' }, { id: 'p_4' }]);
		const picked = ask({ source: 'picked', sourceIds: ['p_3', 'p_1', 'p_3', 'p_gone', 'p_4', 'p_2'] });
		expect(ids(await catalog.rowCards(picked))).toEqual(['p_3', 'p_1', 'p_4', 'p_2']);

		// One is taken off the shop (Show on shop off), another put back to a draft: the rest close up.
		Object.assign(rows[0] as Row, { showOnShop: false });
		Object.assign(rows[3] as Row, { status: 'draft' });
		expect(ids(await catalog.rowCards(picked))).toEqual(['p_3', 'p_2']);
		expect(ids(await catalog.rowCards({ ...picked, cards: 1 }))).toEqual(['p_3']);
	});

	it('leaves sold-out products out when the row says so, whichever way it is filled', async () => {
		const both = { ...filed('cat_silk'), ...tagged('tag_puja') };
		const { catalog } = shop([
			{ id: 'p_sold', stock: 0, over: both },
			{ id: 'p_order', stock: 0, over: { ...both, madeToOrder: true } },
			{ id: 'p_there', over: both },
		]);
		for (const [source, named] of [
			['category', ['cat_silk']],
			['tag', ['tag_puja']],
			['picked', ['p_sold', 'p_order', 'p_there']],
		] as const) {
			const row = ask({ source, sourceIds: [...named] });
			expect(ids(await catalog.rowCards(row)), source).toEqual(['p_order', 'p_there']);
			expect(ids(await catalog.rowCards({ ...row, leaveOutSoldOut: false })), source).toEqual([
				'p_sold',
				'p_order',
				'p_there',
			]);
		}
	});

	it('looks past sold-out products for enough to fill the row, as far as the newest 96: then it is short, not wrong', async () => {
		const silk = (id: string, stock: number) => ({ id, stock, over: filed('cat_silk') });
		const run = (length: number, from: number) => Array.from({ length }, (_, at) => silk(`p_sold_${from + at}`, 0));
		// 30 sold, one there, 64 sold, one there: the 96th. All newer than the next ten that are there.
		const { catalog, list } = shop([
			...run(30, 0),
			silk('p_31st', 1),
			...run(64, 30),
			silk('p_96th', 1),
			...Array.from({ length: 10 }, (_, at) => silk(`p_later_${at}`, 1)),
		]);
		const row = ask({ sourceIds: ['cat_silk'], cards: 4 });
		expect(ids(await catalog.rowCards(row))).toEqual(['p_31st', 'p_96th']);
		expect(list.mock.calls.map(([asked]) => [asked.page, asked.pageSize])).toEqual([
			[1, 24],
			[2, 24],
			[3, 24],
			[4, 24],
		]);

		// Nothing of the newest 96 is there: no row, and never a sold-out card in its place.
		const none = shop([...run(96, 0), silk('p_97th', 1)]);
		expect(await none.catalog.rowCards(row)).toEqual([]);

		// Enough in the first look: no second one.
		list.mockClear();
		await catalog.rowCards({ ...row, leaveOutSoldOut: false });
		expect(list).toHaveBeenCalledTimes(1);
	});

	it('holds a product once, though one added between two looks moves the pages by one', async () => {
		const silk = Array.from({ length: 30 }, (_, at) => ({
			id: `p_${at}`,
			stock: at < 23 ? 0 : 1,
			over: filed('cat_silk'),
		}));
		const { catalog, list, rows } = shop(silk);
		const answer = list.getMockImplementation();
		list.mockImplementation(async (asked) => {
			const page = await answer!(asked);
			if (asked.page === 1) rows.unshift({ ...(rows[0] as Row), id: 'p_new' });
			return page;
		});
		expect(ids(await catalog.rowCards(ask({ sourceIds: ['cat_silk'], cards: 4 })))).toEqual([
			'p_23',
			'p_24',
			'p_25',
			'p_26',
		]);
	});

	it('is none for the rows every page shares: the home rows answer those', async () => {
		const { catalog, list } = shop([{ id: 'p_1' }]);
		for (const source of ['new_arrivals', 'bestsellers', 'on_sale', 'featured'] as const) {
			expect(await catalog.rowCards(ask({ source, sourceIds: ['p_1'] })), source).toEqual([]);
		}
		expect(list).not.toHaveBeenCalled();
	});

	it('speaks the page’s language', async () => {
		const { catalog } = shop([{ id: 'p_1' }]);
		const [card] = await withCatalogLocale('bn', () =>
			catalog.rowCards(ask({ source: 'picked', sourceIds: ['p_1'] })),
		);
		expect(card?.title).toBe('শাড়ি p_1');
	});
});

describe('the page’s answer that carries them', () => {
	afterEach(() => vi.restoreAllMocks());

	const row = (id: string, fields: Record<string, unknown>) =>
		PageSection.parse({ id, type: 'product_row', title: { en: id, bn: `${id} বাংলা` }, ...fields });
	const letter = PageSection.parse({ id: 'news', type: 'newsletter', title: { en: 'Join', bn: 'যোগ দিন' } });
	const sections = [
		row('fresh', { source: 'new_arrivals' }),
		row('silk', { source: 'category', sourceIds: ['cat_silk'] }),
		letter,
		row('puja', { source: 'tag', sourceIds: ['tag_puja'] }),
		row('chosen', { source: 'picked', sourceIds: ['p_2', 'p_1'] }),
	];
	const stocked = [
		{ id: 'p_1', over: { ...filed('cat_silk'), ...tagged('tag_puja') } },
		{ id: 'p_2', over: { ...filed('cat_silk'), ...tagged('tag_silk') } },
	];
	const page = (catalog?: Pick<CatalogPublicService, 'rowCards'>) => {
		const store = memoryLayouts();
		const builder = new PageBuilderService(
			store.repo,
			LanguageStore.fixed(['en', 'bn']),
			{ findById: async () => null } as never,
			{ findById: async () => null, findManyByIds: async () => [] } as never,
			{ getUrl: (key: string) => key } as never,
			{ get: async () => null } as never,
			{ list: async () => [] } as never,
			null,
			null,
			catalog,
		);
		const drawn = (over: readonly PageSection[] = sections, locale = 'en') =>
			builder.drawn('home', { id: 'rev_1', sections: [...over] }, [], locale, NOW, null);
		return { builder, store, drawn };
	};
	const rowsOf = (answer: { sections: ResolvedPageSection[] }) =>
		answer.sections.map((section) => [section.id, ids(section.products)]);

	it('holds every row’s cards in one answer, in the page’s language, and leaves the shared rows to the home rows', async () => {
		const { drawn } = page(shop(stocked).catalog);
		const answer = await drawn(sections, 'bn');
		expect(rowsOf(answer)).toEqual([
			['fresh', []],
			['silk', ['p_1', 'p_2']],
			['news', []],
			['puja', ['p_1']],
			['chosen', ['p_2', 'p_1']],
		]);
		expect(answer.sections[1]?.products[0]).toMatchObject({
			title: 'শাড়ি p_1',
			path: '/product/p-1',
			inStock: true,
		});
		for (const section of answer.sections) expect(ResolvedPageSection.safeParse(section).error).toBeUndefined();
	});

	it('never names the tag of a row by tag, neither beside the row nor in its cards', async () => {
		const answer = await page(shop(stocked).catalog).drawn();
		expect(answer.sections[3]).toMatchObject({ id: 'puja', source: 'tag', sourceIds: [] });
		expect(ids(answer.sections[3]?.products ?? [])).toEqual(['p_1']);
		expect(JSON.stringify(answer)).not.toMatch(/tag_/);
	});

	it('reads nothing for a hidden row or one that has ended', async () => {
		const rowCards = vi.fn(async () => []);
		await page({ rowCards }).drawn([
			row('hidden', { source: 'category', sourceIds: ['cat_silk'], hidden: true }),
			row('ended', { source: 'tag', sourceIds: ['tag_puja'], until: '2026-12-01T00:00:00.000Z' }),
			letter,
		]);
		expect(rowCards).not.toHaveBeenCalled();
	});

	it('leaves a row that can’t be read empty, says so in the log, and answers the rest of the page', async () => {
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const { catalog } = shop(stocked);
		const { drawn } = page({
			rowCards: async (asked) => {
				if (asked.source === 'category') throw new Error('unreadable');
				return catalog.rowCards(asked);
			},
		});
		expect(rowsOf(await drawn())).toEqual([
			['fresh', []],
			['silk', []],
			['news', []],
			['puja', ['p_1']],
			['chosen', ['p_2', 'p_1']],
		]);
		expect(warn).toHaveBeenCalledExactlyOnceWith('Product row silk not read: Error: unreadable');
	});

	it('answers the page without cards where no catalogue is given, as in the worker', async () => {
		expect(rowsOf(await page().drawn()).flatMap(([, found]) => found)).toEqual([]);
	});

	it('draws the same rows in the builder’s preview, from the draft', async () => {
		const { builder, store } = page(shop(stocked).catalog);
		const { layout } = await builder.createLayout('adm_1', 'home', {
			name: 'Puja',
			start: 'blank',
			copyOf: null,
			template: null,
			bringPictures: true,
		});
		await builder.saveDraft('adm_1', layout.id, { sections, expectedDraftId: null });
		const preview = new PagePreviewService(
			{ findSession: async () => ({ layoutId: layout.id, revisionId: null }) } as never,
			store.repo,
			builder,
		);
		expect(rowsOf(await preview.layout('token', 'en', NOW))).toEqual(
			rowsOf(await page(shop(stocked).catalog).drawn()),
		);
	});

	it('has the catalogue in the API: the module brings it, and the service asks for it by its class', () => {
		expect(Reflect.getMetadata('imports', PageBuilderModule)).toContain(CatalogModule);
		const asked = Reflect.getMetadata('self:paramtypes', PageBuilderService) as { index: number; param: unknown }[];
		expect(asked.find(({ index }) => index === 9)?.param).toBe(CatalogPublicService);
	});
});
