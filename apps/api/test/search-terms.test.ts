import { BadRequestException } from '@nestjs/common';
import type { SearchTerm } from '@saha-textile/contracts';
import { searchTermNameKey, termWords } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import {
	AdminSearchTermsController,
	AdminStorefrontSettingsController,
} from '../src/catalog/admin-search-terms.controller';
import { CatalogService } from '../src/catalog/catalog.service';
import { PickedCategories } from '../src/catalog/picked-categories';
import { SearchTermsService } from '../src/catalog/search-terms.service';
import {
	SEARCH_VOCABULARY_MAX_AGE_MS,
	SEARCH_VOCABULARY_TOPIC,
	SearchVocabularyService,
} from '../src/catalog/search-vocabulary.service';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { LanguageStore } from '../src/languages/language-store';
import { clusterHarness } from './cluster-harness';

const tree = [
	{ id: 'cat_sarees', name: { en: 'Sarees' }, ancestors: [] },
	{ id: 'cat_red_white', name: { en: 'Red & White' }, ancestors: ['cat_sarees'] },
	{ id: 'cat_suits', name: { en: 'Suits' }, ancestors: [] },
];
const product = (id: string, categoryIds: string[], status = 'live') => ({
	id,
	categoryIds,
	status,
	title: { en: id },
});
const catalogue = [
	product('prd_1', ['cat_red_white']),
	product('prd_2', ['cat_suits']),
	product('prd_3', ['cat_sarees']),
];

function setup(options: { audit?: boolean; picked?: PickedCategories; steps?: boolean } = {}) {
	const stored = new Map<string, SearchTerm>();
	const terms = {
		list: vi.fn(async () => ({ items: [...stored.values()], total: stored.size, page: 1, pageSize: 20 })),
		listLive: vi.fn(async () => [...stored.values()].filter((term) => term.status === 'live')),
		findById: vi.fn(async (id: string) => stored.get(id) ?? null),
		findManyByIds: vi.fn(async (ids: readonly string[]) => ids.flatMap((id) => stored.get(id) ?? [])),
		save: vi.fn(async (term: SearchTerm, onRevision: number | null) => {
			const now = stored.get(term.id);
			if (onRevision !== null && now?.revision !== onRevision) return { saved: false, reason: 'stale' };
			const key = searchTermNameKey(term);
			if ([...stored.values()].some((row) => row.id !== term.id && searchTermNameKey(row) === key))
				return { saved: false, reason: 'name_taken' };
			const next = { ...term, revision: (onRevision ?? 0) + 1 };
			stored.set(term.id, next);
			return { saved: true, term: next };
		}),
		setStatus: vi.fn(async (id: string, status: SearchTerm['status'], onRevision: number) => {
			const now = stored.get(id);
			if (now?.revision !== onRevision) return false;
			stored.set(id, { ...now, status, revision: onRevision + 1 });
			return true;
		}),
		listSharing: vi.fn(async (words: readonly string[], exceptId: string) =>
			[...stored.values()].filter(
				(row) => row.id !== exceptId && termWords(row).some((word) => words.includes(word)),
			),
		),
		remove: vi.fn(async (id: string) => void stored.delete(id)),
	};
	const categories = { tree: vi.fn(async () => tree) };
	const products = {
		findById: vi.fn(async (id: string) => catalogue.find((row) => row.id === id) ?? null),
		list: vi.fn(async (filter: { categoryIds?: string[] }) => {
			const items = catalogue.filter(
				(row) => !filter.categoryIds || row.categoryIds.some((id) => filter.categoryIds?.includes(id)),
			);
			return { items, total: items.length, page: 1, pageSize: 200 };
		}),
	};
	let saved: unknown = null;
	const settings = {
		get: vi.fn(async () => saved),
		set: vi.fn(async (_key: string, value: unknown) => void (saved = value)),
	};
	// The search change queue: what the worker re-indexes from the words in MongoDB.
	const outbox = { request: vi.fn(async (_ids: readonly string[], _at: Date) => undefined) };
	const cards = {
		cardsForIds: vi.fn(async () => [
			{ id: 'prd_1', title: 'Laal Paar', image: { roles: { card: [{ url: 'u' }] } } },
		]),
	};
	const search = { updateSynonyms: vi.fn(async () => undefined) };
	const audit = { append: vi.fn(async () => undefined) };
	const transactions = {
		withTransaction: vi.fn(async (work: (context: unknown) => Promise<unknown>) => work({ step: 1 })),
	};
	const cluster = clusterHarness();
	const vocabulary = new SearchVocabularyService(
		terms as never,
		categories as never,
		settings as never,
		cluster.signals,
	);
	const service = new SearchTermsService(
		terms as never,
		categories as never,
		products as never,
		settings as never,
		LanguageStore.fixed(['en', 'bn']),
		outbox,
		cards as never,
		vocabulary,
		search as never,
		options.audit === false ? null : (audit as never),
		null,
		options.picked,
		options.steps === false ? null : (transactions as never),
	);
	return {
		service,
		stored,
		outbox,
		search,
		audit,
		settings,
		products,
		terms,
		cards,
		vocabulary,
		cluster,
		categories,
	};
}

const body = (over: Record<string, unknown> = {}) => ({
	name: { en: ' Puja ', bn: 'পুজো' },
	spellings: { en: ['Pujo', 'puja'], bn: [] },
	categoryIds: ['cat_red_white'],
	productIds: [],
	status: 'live' as const,
	revision: 0,
	...over,
});

/** The product ids one call put on the search change queue, sorted. */
const queued = (call: readonly [readonly string[], Date] | undefined) => [...(call?.[0] ?? [])].sort();

describe('search words', () => {
	it('saves a live word, cleans it, records it and re-indexes what it tags', async () => {
		const { service, stored, outbox, search, audit } = setup();
		const { id } = await service.save(null, body(), 'admin_1');
		expect(stored.get(id)).toMatchObject({
			name: { en: 'Puja', bn: 'পুজো' },
			spellings: { en: ['pujo'] },
			status: 'live',
		});
		expect(search.updateSynonyms).toHaveBeenCalledWith(expect.objectContaining({ pujo: ['puja', 'পুজো'] }));
		expect(queued(outbox.request.mock.calls[0])).toEqual(['prd_1']);
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({ action: 'catalog.search_term.save', actorUserId: 'admin_1' }),
			{ step: 1 },
		);
	});

	it('refuses Live with the gaps, and refuses unknown tags and a missing English name', async () => {
		const { service, stored } = setup();
		await expect(service.save(null, body({ name: { en: 'Puja' }, categoryIds: [] }), null)).rejects.toMatchObject({
			response: {
				issues: [
					expect.objectContaining({ path: ['name', 'bn'] }),
					expect.objectContaining({ path: ['tags', ''] }),
				],
			},
		});
		await expect(service.save(null, body({ categoryIds: ['nope'] }), null)).rejects.toBeInstanceOf(
			BadRequestException,
		);
		await expect(service.save(null, body({ productIds: ['nope'] }), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'picked_product_not_found' }] },
		});
		await expect(service.save(null, body({ name: { bn: 'পুজো' } }), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'english_name_needed' }] },
		});
		await expect(service.save('missing', body(), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'search_word_not_found' }] },
		});
		expect(stored.size).toBe(0);
		await expect(
			service.save(null, body({ status: 'draft', name: { en: 'Puja' }, categoryIds: [] }), null),
		).resolves.toMatchObject({
			id: expect.stringMatching(/^sterm_/),
		});
	});

	it('re-indexes the products a word used to tag as well as the new ones', async () => {
		const { service, outbox } = setup();
		const { id } = await service.save(null, body(), null);
		await service.save(id, body({ categoryIds: [], productIds: ['prd_2'], revision: 1 }), null);
		expect(queued(outbox.request.mock.calls[1])).toEqual(['prd_1', 'prd_2']);
	});

	it('switches status in bulk, reporting words that cannot go live', async () => {
		const { service, stored } = setup();
		const good = await service.save(null, body({ status: 'draft' }), null);
		const bad = await service.save(null, body({ status: 'draft', name: { en: 'Bare' }, categoryIds: [] }), null);
		expect(await service.setStatus([good.id, bad.id, 'gone'], 'live', null)).toEqual({
			updated: [good.id],
			refused: [
				{
					id: bad.id,
					gaps: [
						{ field: 'name', locale: 'bn' },
						{ field: 'tags', locale: null },
					],
				},
			],
		});
		expect(stored.get(good.id)?.status).toBe('live');
		expect(await service.setStatus([good.id], 'live', null)).toEqual({ updated: [], refused: [] });
		expect((await service.setStatus([good.id], 'draft', null)).updated).toEqual([good.id]);
	});

	it('refuses a save made on an older version, and a second word of one name; nothing is lost (B-26)', async () => {
		const { service, stored } = setup();
		const { id } = await service.save(null, body(), null);
		await service.save(id, body({ spellings: { en: ['pooja'] }, revision: 1 }), 'admin_1');
		await expect(
			service.save(id, body({ spellings: { en: ['poojo'] }, revision: 1 }), 'admin_2'),
		).rejects.toMatchObject({ response: { issues: [{ code: 'stale_revision' }] } });
		expect(stored.get(id)?.spellings).toEqual({ en: ['pooja'] });
		await expect(service.save(null, body({ name: { en: 'PUJA', bn: 'পুজা' } }), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'search_word_name_taken', path: 'name', params: { name: 'PUJA' } }] },
		});
		expect(stored.size).toBe(1);
	});

	it('saves a spelling another word has too, and says which', async () => {
		const { service } = setup();
		await service.save(null, body(), null);
		const other = await service.save(
			null,
			body({ name: { en: 'Durga', bn: 'দুর্গা' }, spellings: { en: ['Pujo', 'maa'] } }),
			null,
		);
		expect(other.shared).toEqual([{ word: 'pujo', with: 'Puja' }]);
	});

	it('puts a bulk status on top of a save made at the same moment', async () => {
		const { service, stored, terms } = setup();
		const { id } = await service.save(null, body({ status: 'draft' }), null);
		terms.findManyByIds.mockResolvedValueOnce([{ ...stored.get(id)!, revision: 0, spellings: {} }]);
		expect((await service.setStatus([id], 'live', null)).updated).toEqual([id]);
		expect(stored.get(id)).toMatchObject({ status: 'live', spellings: { en: ['pujo'] }, revision: 2 });
	});

	it('lists, shows a word with its products, and deletes it', async () => {
		const { service, stored } = setup();
		const { id } = await service.save(null, body({ productIds: ['prd_1', 'prd_3'] }), null);
		expect((await service.list({ page: 1, pageSize: 20 })).total).toBe(1);
		expect((await service.detail(id)).products).toEqual([
			{ id: 'prd_1', name: 'Laal Paar', image: 'u' },
			{ id: 'prd_3', name: 'prd_3', image: null },
		]);
		await service.remove(id, null);
		expect(stored.size).toBe(0);
		await expect(service.remove(id, null)).rejects.toMatchObject({
			response: { issues: [{ code: 'search_word_not_found' }] },
		});
	});

	it('logs, and does not throw, when the index cannot be refreshed', async () => {
		const { service, search } = setup();
		search.updateSynonyms.mockRejectedValueOnce(new Error('down'));
		await expect(service.save(null, body(), null)).resolves.toMatchObject({ id: expect.stringMatching(/^sterm_/) });
	});
});

describe('search word edges', () => {
	it('queues a tagged product as it is (the worker takes one gone since out of search), and pages through a long category', async () => {
		const { service, outbox, products } = setup();
		const { id } = await service.save(null, body({ productIds: ['prd_2'] }), null);
		products.list
			.mockResolvedValueOnce({ items: [catalogue[0]!], total: 5, page: 1, pageSize: 200 })
			.mockResolvedValueOnce({ items: [], total: 5, page: 2, pageSize: 200 });
		await service.remove(id, null);
		expect(queued(outbox.request.mock.calls.at(-1))).toEqual(['prd_1', 'prd_2']);
		expect(products.list).toHaveBeenCalledWith(expect.objectContaining({ page: 2 }));
	});

	it('shows a tagged product with no photo, an untitled one by its id, and drops one that is gone', async () => {
		const { service, cards, products } = setup();
		const { id } = await service.save(null, body({ productIds: ['prd_1', 'prd_2', 'prd_3'] }), null);
		cards.cardsForIds.mockResolvedValueOnce([{ id: 'prd_1', title: 'Laal Paar', image: null }] as never);
		products.findById.mockResolvedValueOnce({ ...catalogue[1]!, title: {} } as never).mockResolvedValueOnce(null);
		expect((await service.detail(id)).products).toEqual([
			{ id: 'prd_1', name: 'Laal Paar', image: null },
			{ id: 'prd_2', name: 'prd_2', image: null },
		]);
	});

	it('saves without an audit log wired in', async () => {
		const { service, stored, audit } = setup({ audit: false });
		await service.save(null, body(), null);
		expect(stored.size).toBe(1);
		expect(audit.append).not.toHaveBeenCalled();
	});

	it('loads the vocabulary again after a failed read', async () => {
		const { vocabulary, terms } = setup();
		terms.listLive.mockRejectedValueOnce(new Error('db down'));
		await expect(vocabulary.current()).rejects.toThrow('db down');
		await expect(vocabulary.current()).resolves.toMatchObject({ synonyms: {} });
		expect(terms.listLive).toHaveBeenCalledTimes(2);
	});
});

/** "Show first" as the page's Save keeps it: made ready, then saved in the step. */
async function showFirst(service: SearchTermsService, asked: { showFirstCategoryIds: string[] }, by: string | null) {
	const change = await service.newShowFirst(asked);
	if (change) await service.saveShowFirst(change, by, { step: 1 } as never);
}

describe('storefront settings › search', () => {
	it('starts empty, saves the show-first categories and re-indexes the whole shop', async () => {
		const { service, outbox, settings, products, vocabulary } = setup();
		expect(await service.getSearchSettings()).toEqual({ showFirstCategoryIds: [] });
		const asked = { showFirstCategoryIds: ['cat_sarees', 'cat_sarees'] };
		await showFirst(service, asked, 'admin_1');
		expect(settings.set).toHaveBeenCalledWith(
			'storefront.search',
			{ showFirstCategoryIds: ['cat_sarees'] },
			{ step: 1 },
		);
		expect(queued(outbox.request.mock.calls[0])).toEqual(['prd_1', 'prd_2', 'prd_3']);
		expect(await service.getSearchSettings()).toEqual({ showFirstCategoryIds: ['cat_sarees'] });
		await expect(service.newShowFirst({ showFirstCategoryIds: ['nope'] })).rejects.toMatchObject({
			response: { issues: [{ code: 'picked_category_not_found' }] },
		});
		// A list that stays as it is asks nothing of the shop's products.
		products.list.mockClear();
		expect(await service.newShowFirst(asked)).toBeNull();
		expect(products.list).not.toHaveBeenCalled();
		// Every copy of the API reads the order again.
		const again = vi.spyOn(vocabulary, 'invalidate');
		service.showFirstSaved();
		expect(again).toHaveBeenCalledOnce();
	});

	it('refuses a category deleted at the very moment of the save, in a word and in “Show first”', async () => {
		const step = { withTransaction: <T>(work: (context: never) => Promise<T>) => work({ step: 1 } as never) };
		const { service, stored, settings, outbox } = setup({
			picked: new PickedCategories({ hold: async () => [] }, step),
		});
		const gone = { response: { issues: [{ code: 'picked_category_not_found', path: 'categoryIds' }] } };
		await expect(service.save(null, body(), null)).rejects.toMatchObject(gone);
		await expect(showFirst(service, { showFirstCategoryIds: ['cat_suits'] }, null)).rejects.toMatchObject(gone);
		expect(stored.size).toBe(0);
		expect(settings.set).not.toHaveBeenCalled();
		expect(outbox.request).not.toHaveBeenCalled();
	});

	it('saves a word made by hand, without a database behind it', async () => {
		const { service, stored, outbox } = setup({ steps: false });
		await service.save(null, body(), null);
		expect(stored.size).toBe(1);
		expect(outbox.request).toHaveBeenCalledTimes(1);
	});

	it('lets go of a category that was deleted earlier, in a word and in “Show first”, and refuses one newly picked', async () => {
		const { service, stored, settings } = setup();
		const { id } = await service.save(null, body(), 'admin_1');
		stored.set(id, { ...(stored.get(id) as SearchTerm), categoryIds: ['cat_gone', 'cat_red_white'] });
		const again = (...categoryIds: string[]) => service.save(id, body({ categoryIds, revision: 1 }), null);
		await expect(again('cat_gone', 'nope')).rejects.toMatchObject({
			response: { issues: [{ code: 'picked_category_not_found', path: 'categoryIds' }] },
		});
		await again('cat_gone', 'cat_red_white');
		expect(stored.get(id)?.categoryIds).toEqual(['cat_red_white']);
		await settings.set('storefront.search', { showFirstCategoryIds: ['cat_gone', 'cat_suits'] });
		expect((await service.newShowFirst({ showFirstCategoryIds: ['cat_gone', 'cat_suits'] }))?.settings).toEqual({
			showFirstCategoryIds: ['cat_suits'],
		});
	});

	it('is not saved when its products cannot be asked for: a word or the order would never reach search', async () => {
		const { service, outbox, search, audit } = setup();
		outbox.request.mockRejectedValue(new Error('down'));
		await expect(showFirst(service, { showFirstCategoryIds: ['cat_suits'] }, null)).rejects.toThrow('down');
		await expect(service.save(null, body(), null)).rejects.toThrow('down');
		expect(audit.append).not.toHaveBeenCalled();
		expect(search.updateSynonyms).not.toHaveBeenCalled();
	});
});

describe('search word routes', () => {
	it('pass the signed-in admin through', async () => {
		const service = {
			list: vi.fn(async () => 'list'),
			detail: vi.fn(async () => 'detail'),
			save: vi.fn(async () => 'saved'),
			setStatus: vi.fn(async () => 'status'),
			remove: vi.fn(async () => undefined),
		};
		const terms = new AdminSearchTermsController(service as never);
		const admin = { userId: 'a1' } as never;
		expect(await terms.list({ page: 1, pageSize: 20 })).toBe('list');
		expect(await terms.detail('t1')).toBe('detail');
		expect(await terms.create(body(), admin)).toBe('saved');
		expect(await terms.update('t1', body(), undefined)).toBe('saved');
		expect(service.save).toHaveBeenLastCalledWith('t1', expect.anything(), null);
		expect(await terms.status({ ids: ['t1'], status: 'live' }, admin)).toBe('status');
		await terms.remove('t1', admin);
		expect(service.remove).toHaveBeenCalledWith('t1', 'a1');
		const settings = { view: vi.fn(async () => 'settings'), save: vi.fn(async () => 'saved settings') };
		const page = new AdminStorefrontSettingsController(settings as never);
		expect(await page.view()).toBe('settings');
		expect(await page.save({} as never, admin)).toBe('saved settings');
		expect(settings.save).toHaveBeenCalledWith({}, 'a1');
	});
});

describe('search words with many API copies (N-05)', () => {
	it('drops every copy’s words when one copy saves a change, so no copy indexes with old words', async () => {
		const a = setup();
		const other = clusterHarness('copy-b', Date.now, a.cluster.shared);
		const b = new SearchVocabularyService(
			a.terms as never,
			a.categories as never,
			a.settings as never,
			other.signals,
		);
		a.cluster.signals.start();
		other.signals.start();
		expect((await b.current()).synonyms).toEqual({});
		await a.service.save(null, body(), 'admin_1');
		// The change record reached copy B, which reads the new word without ever saving it.
		await vi.waitFor(async () => expect((await b.current()).synonyms).toHaveProperty('pujo'));
		expect(a.cluster.records.versionsOf.get(SEARCH_VOCABULARY_TOPIC)).toBeGreaterThan(0);
		await Promise.all([a.cluster.signals.stop(), other.signals.stop()]);
	});

	it('keeps the words for a copy until they change, and never past their declared age', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			const { vocabulary, terms } = setup();
			await vocabulary.current();
			await vocabulary.current();
			expect(terms.listLive).toHaveBeenCalledTimes(1);
			vi.setSystemTime(Date.now() + SEARCH_VOCABULARY_MAX_AGE_MS);
			await vocabulary.current();
			expect(terms.listLive).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('search word wiring', () => {
	it('names the vocabulary outright, so Nest injects it into the services that index', () => {
		for (const type of [CatalogService, TaxonomyService]) {
			const injected = (Reflect.getMetadata('self:paramtypes', type) ?? []) as Array<{ param: unknown }>;
			expect(injected.map((row) => row.param)).toContain(SearchVocabularyService);
		}
	});
});
