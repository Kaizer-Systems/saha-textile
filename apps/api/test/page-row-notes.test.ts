import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { AdminLayoutView, PageSection } from '@saha-textile/contracts';
import type { ProductFilter } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LanguageStore } from '../src/languages/language-store';
import { PageBuilderModule } from '../src/page-builder/page-builder.module';
import { PageBuilderService } from '../src/page-builder/page-builder.service';
import { PageRowNotes } from '../src/page-builder/page-row-notes';
import { memoryLayouts } from './page-builder-memory';

/**
 * What the builder says of a layout's product rows (Page Builder brief: a row "with nothing in it" is "not drawn; the
 * outline says why", and "a hand-picked product deleted or hidden" is "a to-do in the builder").
 */
interface Card {
	id: string;
	inStock: boolean;
}
const inStock = (id: string): Card => ({ id, inStock: true });
const soldOut = (id: string): Card => ({ id, inStock: false });

interface Shop {
	home?: Partial<Record<'newArrivals' | 'bestsellers' | 'featured' | 'sale', Card[]>>;
	/** The cards of any row by category, by tag or of picked products, sold-out ones too. */
	cards?: Card[];
}

/** Two categories (Silk on the shop, Winter off it), one tag, and three products of which one is live and shown. */
const notes = (shop: Shop = {}) => {
	const home = vi.fn(async () => ({ newArrivals: [], bestsellers: [], featured: [], sale: [], ...shop.home }));
	const rowCards = vi.fn(async (row: { leaveOutSoldOut: boolean }) =>
		(shop.cards ?? []).filter((card) => card.inStock || !row.leaveOutSoldOut),
	);
	const products = [
		{ id: 'p_live', title: { en: 'Red silk' }, sku: 'RED', status: 'live' },
		{ id: 'p_draft', title: { en: 'Blue cotton' }, sku: 'BLUE', status: 'draft' },
		{ id: 'p_hidden', title: { en: '' }, sku: 'GREEN', status: 'live', showOnShop: false },
	];
	const list = vi.fn(async (asked: ProductFilter) => ({
		items: products.filter((product) => asked.ids?.includes(product.id)),
	}));
	const tree = vi.fn(async () => [
		{ id: 'cat_silk', name: { en: 'Silk' }, slug: 'silk' },
		{ id: 'cat_winter', name: { en: 'Winter' }, slug: 'winter' },
		{ id: 'cat_new', name: { en: '' }, slug: 'new-in' },
	]);
	const service = new PageRowNotes(
		{ home, rowCards } as never,
		{ list } as never,
		{ tree } as never,
		{ listCanonicalLive: async () => [{ categoryId: 'cat_silk' }] } as never,
		{ options: async () => [{ id: 'tag_puja', name: 'Puja 2027' }] } as never,
	);
	return { service, home, rowCards, list, tree };
};

const row = (id: string, over: object = {}) => PageSection.parse({ id, type: 'product_row', ...over });

describe('what the builder says of a product row', () => {
	afterEach(() => vi.restoreAllMocks());

	it('says nothing of a row that is drawn whole, of a hidden one, or of another kind of section', async () => {
		const { service, home } = notes({
			home: { newArrivals: [inStock('p_live')] },
			cards: [inStock('p_live')],
		});
		expect(
			await service.of([
				row('new'),
				row('silk', { source: 'category', sourceIds: ['cat_silk'] }),
				row('puja', { source: 'tag', sourceIds: ['tag_puja'] }),
				row('mine', { source: 'picked', sourceIds: ['p_live', 'p_live'] }),
				row('off', { source: 'bestsellers', hidden: true }),
				PageSection.parse({ id: 'news', type: 'newsletter' }),
			]),
		).toEqual([]);
		expect(home).toHaveBeenCalledOnce();
	});

	it('says why a shared row is not drawn: no orders yet, nothing of the kind, or all of it sold out', async () => {
		const { service, home } = notes({ home: { sale: [soldOut('p_live')] } });
		const why = (await service.of([
			row('best', { source: 'bestsellers' }),
			// Ids of an earlier source mean nothing to a shared row.
			row('featured', { source: 'featured', sourceIds: ['p_gone'] }),
			row('sale', { source: 'on_sale' }),
			row('sale_all', { source: 'on_sale', leaveOutSoldOut: false }),
			row('new', { leaveOutSoldOut: false }),
		])) as unknown[];
		expect(why).toEqual([
			{ sectionId: 'best', notDrawn: 'no_orders', missing: [] },
			{ sectionId: 'featured', notDrawn: 'nothing_on_shop', missing: [] },
			{ sectionId: 'sale', notDrawn: 'sold_out', missing: [] },
			{ sectionId: 'new', notDrawn: 'nothing_on_shop', missing: [] },
		]);
		// However many rows ask, the home page's rows are read once.
		expect(home).toHaveBeenCalledOnce();
	});

	it('says why a row of its own is not drawn: nothing chosen, all of it gone, sold out, or nothing on the shop', async () => {
		const empty = notes();
		expect(
			await empty.service.of([
				row('none', { source: 'picked' }),
				row('silk', { source: 'category', sourceIds: ['cat_silk'] }),
				row('gone', { source: 'category', sourceIds: ['cat_gone', 'cat_gone'] }),
				row('tag', { source: 'tag', sourceIds: ['tag_gone', 'tag_puja'], leaveOutSoldOut: false }),
			]),
		).toEqual([
			{ sectionId: 'none', notDrawn: 'nothing_chosen', missing: [] },
			{ sectionId: 'silk', notDrawn: 'nothing_on_shop', missing: [] },
			{ sectionId: 'gone', notDrawn: 'gone', missing: [{ id: 'cat_gone', name: null, why: 'gone' }] },
			{ sectionId: 'tag', notDrawn: 'nothing_on_shop', missing: [{ id: 'tag_gone', name: null, why: 'gone' }] },
		]);
		expect(empty.tree).toHaveBeenCalledOnce();
		const sold = notes({ cards: [soldOut('p_live')] });
		expect(await sold.service.of([row('mine', { source: 'picked', sourceIds: ['p_live'] })])).toEqual([
			{ sectionId: 'mine', notDrawn: 'sold_out', missing: [] },
		]);
	});

	it('names what a drawn row leaves out: a picked product that is gone, a draft or hidden, a category off the shop', async () => {
		const { service, list } = notes({ cards: [inStock('p_live')] });
		expect(
			await service.of([
				row('mine', { source: 'picked', sourceIds: ['p_draft', 'p_live', 'p_gone', 'p_hidden'] }),
				row('winter', { source: 'category', sourceIds: ['cat_winter', 'cat_silk', 'cat_new'] }),
			]),
		).toEqual([
			{
				sectionId: 'mine',
				notDrawn: null,
				missing: [
					{ id: 'p_draft', name: 'Blue cotton', why: 'off_shop' },
					{ id: 'p_gone', name: null, why: 'gone' },
					{ id: 'p_hidden', name: 'GREEN', why: 'off_shop' },
				],
			},
			{
				sectionId: 'winter',
				notDrawn: null,
				missing: [
					{ id: 'cat_winter', name: 'Winter', why: 'off_shop' },
					{ id: 'cat_new', name: 'new-in', why: 'off_shop' },
				],
			},
		]);
		expect(list).toHaveBeenCalledExactlyOnceWith({
			audience: 'admin',
			ids: ['p_draft', 'p_live', 'p_gone', 'p_hidden'],
			page: 1,
			pageSize: 4,
		});
	});

	it('leaves out only the row it can’t read, and says so in the log', async () => {
		const warned = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const { service, rowCards } = notes();
		rowCards.mockRejectedValueOnce(new Error('store away'));
		expect(
			await service.of([
				row('silk', { source: 'category', sourceIds: ['cat_silk'] }),
				row('best', { source: 'bestsellers' }),
			]),
		).toEqual([{ sectionId: 'best', notDrawn: 'no_orders', missing: [] }]);
		expect(warned).toHaveBeenCalledExactlyOnceWith('No note on product row silk: Error: store away');
	});
});

describe('the notes in the layout the builder opens', () => {
	const builder = (rowNotes?: { of: (sections: readonly PageSection[]) => Promise<unknown> }) => {
		const store = memoryLayouts();
		const service = new PageBuilderService(
			store.repo,
			LanguageStore.fixed(['en', 'bn']),
			{ findById: async () => null } as never,
			{ findById: async () => null, findManyByIds: async () => [] } as never,
			{ getUrl: (key: string) => key } as never,
			{ get: async () => null } as never,
			{ list: async () => [] } as never,
			null,
			null,
			null,
			rowNotes as never,
		);
		return service;
	};
	const started = async (service: PageBuilderService) => {
		const made = await service.createLayout('adm_1', 'home', {
			name: 'Winter weddings',
			start: 'blank',
			copyOf: null,
			template: null,
			bringPictures: false,
		});
		return service.saveDraft('adm_1', made.layout.id, {
			sections: [row('best', { source: 'bestsellers', title: { en: 'Bestsellers', bn: 'বেস্টসেলার' } })],
			expectedDraftId: null,
		});
	};

	it('come with the saved draft, and never count among what holds its Go Live', async () => {
		const said = [{ sectionId: 'best', notDrawn: 'no_orders', missing: [] }];
		const of = vi.fn(async (sections: readonly PageSection[]) => (sections.length ? said : []));
		const view = await started(builder({ of }));
		expect(view.rowNotes).toEqual(said);
		expect(view.problems).toEqual([]);
		expect(of.mock.lastCall?.[0].map((section) => section.id)).toEqual(['best']);
		// What the API sends passes its own contract, and so does an older answer without the notes.
		expect(AdminLayoutView.parse(view).rowNotes).toEqual(said);
		expect(AdminLayoutView.parse({ ...view, rowNotes: undefined }).rowNotes).toBeUndefined();
	});

	it('are none where a page is put together without them, as the worker does', async () => {
		expect((await started(builder())).rowNotes).toEqual([]);
	});

	it('are wired: the module makes them and the builder asks for them', () => {
		expect(Reflect.getMetadata('providers', PageBuilderModule)).toContain(PageRowNotes);
		const asked = Reflect.getMetadata('self:paramtypes', PageBuilderService) as { index: number; param: unknown }[];
		expect(asked.find(({ index }) => index === 10)?.param).toBe(PageRowNotes);
	});
});
