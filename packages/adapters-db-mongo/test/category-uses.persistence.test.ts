import type {
	CommissionRuleSet,
	FaqEntry,
	PriceZone,
	SearchTerm,
	ShippingException,
	ShippingRuleSet,
} from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	BuilderPageModel,
	CommissionExceptionModel,
	CommissionRuleSetModel,
	CommissionRuleSetVersionModel,
	CommissionSettingsModel,
	CouponModel,
	FaqEntryModel,
	PageLayoutModel,
	PageLayoutRevisionModel,
	PriceZoneModel,
	ProductBundleModel,
	ProductModel,
	SearchTermModel,
	ShippingExceptionModel,
	ShippingProviderConfigModel,
	ShippingRuleSetModel,
	ShippingRuleSetVersionModel,
	ShopEventModel,
	SiteSettingModel,
} from '../src/models/index';
import { MongoCategoryRepository } from '../src/repositories/category.repository';
import { MongoCommissionRepository } from '../src/repositories/commission.repository';
import { MongoFaqRepository } from '../src/repositories/content.repository';
import { MongoPriceZoneRepository } from '../src/repositories/orders-build.repository';
import { MongoSearchTermRepository } from '../src/repositories/search-term.repository';
import { MongoShippingRuleRepository } from '../src/repositories/shipping.repository';
import { MongoSiteSettingsRepository } from '../src/repositories/site-settings.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, ownDatabase, put } from './own-database';
import { AT, NOW, now } from './row-fixtures';

/** What still names a category that is to be deleted, and the saves that name one, in the step they run in. */
describe.skipIf(!hasMongoEnv())('what names a category (integration, rs0)', () => {
	ownDatabase('category_uses');
	const categories = new MongoCategoryRepository();
	const transactions = new MongoTransactionManager();
	const uses = (id = 'silk') => categories.uses(id, now());
	const PAST = '2026-12-01T06:00:00.000Z';

	/** One step whose block looks whether a line is of the category. */
	const looksFor = (categoryId: string): Doc => ({
		steps: [
			{
				id: 's1',
				node: {
					kind: 'if',
					id: 'n1',
					when: {
						kind: 'group',
						id: 'g1',
						items: [{ kind: 'condition', id: 'c1', field: 'line.category', op: 'in', value: [categoryId] }],
					},
					then: null,
					otherwise: null,
				},
			},
		],
	});
	const NOTHING: Doc = { steps: [{ id: 's1', node: null }] };

	it('is nothing for a category that nothing names', async () => {
		expect(await uses()).toEqual([]);
	});

	it('is a sale or a launch that has not ended, a draft not in use yet, by name', async () => {
		const event = (id: string, type: 'sale' | 'launch', status: string, over: Doc = {}): Doc => ({
			_id: id,
			type,
			status,
			name: `Event ${id}`,
			launchReport: null,
			sale: { categories: type === 'sale' ? [{ categoryId: 'silk' }] : [] },
			launch: { categoryIds: type === 'launch' ? ['silk'] : [] },
			...over,
		});
		await put(
			ShopEventModel,
			event('e2', 'sale', 'live'),
			event('e1', 'sale', 'draft'),
			event('e3', 'sale', 'ended'),
			event('e4', 'launch', 'scheduled'),
			event('e5', 'launch', 'live', { launchReport: { liveCategoryIds: ['silk'] } }),
			event('e6', 'sale', 'live', { sale: { categories: [{ categoryId: 'tant' }] } }),
			// Kept with the event from before it was made a launch: its own part names nothing.
			event('e7', 'launch', 'draft', {
				sale: { categories: [{ categoryId: 'silk' }] },
				launch: { categoryIds: [] },
			}),
		);
		expect(await uses()).toEqual([
			{ kind: 'sale', name: 'Event e1', inUse: false },
			{ kind: 'sale', name: 'Event e2', inUse: true },
			{ kind: 'launch', name: 'Event e4', inUse: true },
		]);
	});

	it('is a coupon inside its dates and a zone’s rule, switched on or not', async () => {
		const coupon = (code: string, over: Doc = {}): Doc => ({
			_id: `cpn_${code}`,
			code,
			enabled: true,
			scope: { kind: 'categories', categoryIds: ['silk'] },
			validUntil: null,
			deletedAt: null,
			...over,
		});
		await put(
			CouponModel,
			coupon('OFF', { enabled: false }),
			coupon('BINNED', { deletedAt: AT }),
			coupon('OVER', { validUntil: PAST }),
			coupon('ON'),
		);
		const rule = (over: Doc = {}): Doc => ({
			id: 'r1',
			enabled: true,
			scope: { tier: 'category', categoryIds: ['silk'] },
			when: null,
			validUntil: null,
			...over,
		});
		const zone = (name: string, status: string, ...rules: Doc[]): Doc => ({
			_id: `zone_${name}`,
			code: name.toUpperCase(),
			name,
			status,
			rules,
		});
		await put(
			PriceZoneModel,
			zone('Archived', 'archived', rule()),
			zone('Draft', 'draft', rule()),
			zone('Live', 'live', rule({ enabled: false }), rule()),
			zone('Off', 'live', rule({ enabled: false })),
			zone('Over', 'live', rule({ validUntil: PAST })),
		);
		expect(await uses()).toEqual([
			{ kind: 'coupon', name: 'OFF', inUse: false },
			{ kind: 'coupon', name: 'ON', inUse: true },
			{ kind: 'zone', name: 'Draft', inUse: false },
			{ kind: 'zone', name: 'Live', inUse: true },
			{ kind: 'zone', name: 'Off', inUse: false },
		]);
	});

	it('is a delivery exception and a delivery rule set, in use where one is applied by a version that names it', async () => {
		const ruleSet = (id: string, draft: Doc, activeVersion: number | null = null): Doc => ({
			_id: id,
			name: `Set ${id}`,
			draft,
			activeVersion,
		});
		const version = (ruleSetId: string, number: number, body: Doc): Doc => ({
			_id: `${ruleSetId}:${number}`,
			ruleSetId,
			version: number,
			body,
		});
		const exception = (id: string, target: Doc, domestic: Doc = { kind: 'free' }): Doc => ({
			_id: id,
			target,
			domestic,
			international: { kind: 'siteWide' },
		});
		await put(
			ShippingRuleSetModel,
			ruleSet('a', looksFor('silk'), 2),
			// The version checkout goes by still names it; the working copy has it no more.
			ruleSet('b', NOTHING, 1),
			ruleSet('c', looksFor('silk')),
			ruleSet('d', looksFor('silk'), 1),
			ruleSet('e', NOTHING, 1),
		);
		await put(
			ShippingRuleSetVersionModel,
			version('a', 1, NOTHING),
			version('a', 2, looksFor('silk')),
			version('b', 1, looksFor('silk')),
			version('d', 1, looksFor('silk')),
			version('e', 1, looksFor('tant')),
			version('e', 2, looksFor('silk')),
		);
		await put(ShippingExceptionModel, exception('x1', { kind: 'category', categoryId: 'silk' }));
		expect(await uses()).toEqual([
			{ kind: 'delivery_exception', name: null, inUse: true },
			...['a', 'b', 'c', 'd'].map((id) => ({ kind: 'delivery_rules', name: `Set ${id}`, inUse: false })),
		]);
		await put(ShippingProviderConfigModel, {
			_id: 'zones',
			settings: {
				domestic: { kind: 'ruleSet', ruleSetId: 'a' },
				international: { kind: 'ruleSet', ruleSetId: 'c' },
			},
		});
		await put(
			ShippingExceptionModel,
			exception('x2', { kind: 'category', categoryId: 'tant' }, { kind: 'ruleSet', ruleSetId: 'b' }),
			exception('x3', { kind: 'product', productId: 'silk' }),
		);
		expect((await uses()).map(({ kind, name, inUse }) => [kind, name, inUse])).toEqual([
			['delivery_exception', null, true],
			['delivery_rules', 'Set a', true],
			['delivery_rules', 'Set b', true],
			['delivery_rules', 'Set c', false],
			['delivery_rules', 'Set d', false],
		]);
	});

	it('is a commission rule set, in use where a shop or an exception gives it', async () => {
		await put(
			CommissionRuleSetModel,
			...['a', 'b', 'c'].map((id) => ({
				_id: id,
				name: `Rates ${id}`,
				draft: looksFor('silk'),
				activeVersion: 1,
			})),
		);
		await put(
			CommissionRuleSetVersionModel,
			...['a', 'b', 'c'].map((id) => ({ _id: `${id}:1`, ruleSetId: id, version: 1, body: looksFor('silk') })),
		);
		const applied = async () => (await uses()).map(({ name, inUse }) => [name, inUse]);
		expect(await applied()).toEqual([
			['Rates a', false],
			['Rates b', false],
			['Rates c', false],
		]);
		await put(CommissionSettingsModel, {
			_id: 'commission',
			shops: [{ locationId: 'loc', enabled: true, ruleSetId: 'a' }],
		});
		await put(CommissionExceptionModel, {
			_id: 'x1',
			target: { kind: 'employee', employeeId: 'emp' },
			choice: { kind: 'ruleSet', ruleSetId: 'b' },
		});
		expect(await applied()).toEqual([
			['Rates a', true],
			['Rates b', true],
			['Rates c', false],
		]);
	});

	it('is a set filled from it, a live question, a search word and “Show first”', async () => {
		const set = (id: string, status: string, source: Doc): Doc[] => [
			{ _id: id, slug: id, sku: id.toUpperCase(), type: 'bundle', status, title: { en: `Set ${id}` } },
			{ _id: `bnd_${id}`, productId: id, levels: [{ code: 'g', source }] },
		];
		const fromSilk = { kind: 'category', categoryId: 'silk' };
		const sets = [
			set('p2', 'live', fromSilk),
			set('p1', 'disabled', fromSilk),
			set('p3', 'discontinued', fromSilk),
			// Picked one by one since: the category it was filled from before does not count.
			set('p4', 'live', { kind: 'items', categoryId: 'silk' }),
		];
		await put(ProductModel, ...sets.map(([product]) => product as Doc));
		await put(ProductBundleModel, ...sets.map(([, bundle]) => bundle as Doc));
		const faq = (id: string, status: string): Doc => ({
			_id: id,
			question: { en: `Question ${id}` },
			status,
			categoryIds: ['silk'],
		});
		await put(FaqEntryModel, faq('f1', 'live'), faq('f2', 'draft'));
		const word = (id: string, status: string, categoryIds: string[]): Doc => ({
			_id: id,
			name: { en: `Word ${id}` },
			nameKey: id,
			status,
			categoryIds,
		});
		await put(
			SearchTermModel,
			word('w2', 'live', ['silk']),
			word('w1', 'draft', ['silk']),
			word('w3', 'live', ['tant']),
		);
		await put(SiteSettingModel, { _id: 'storefront.search', value: { showFirstCategoryIds: ['tant', 'silk'] } });
		expect(await uses()).toEqual([
			{ kind: 'set', name: 'Set p1', inUse: false },
			{ kind: 'set', name: 'Set p2', inUse: true },
			{ kind: 'faq', name: 'Question f1', inUse: true },
			{ kind: 'search_word', name: 'Word w1', inUse: false },
			{ kind: 'search_word', name: 'Word w2', inUse: true },
			{ kind: 'show_first', name: null, inUse: true },
		]);
	});

	it('is a page’s layout with a row of its products, in use when shoppers see it', async () => {
		const layout = (id: string, name: string, draftRevisionId: string): Doc => ({
			_id: id,
			pageType: 'home',
			target: 'page',
			name,
			draftRevisionId,
		});
		const row = (categoryId: string): Doc => ({
			type: 'product_row',
			source: 'category',
			sourceIds: [categoryId],
		});
		const revision = (id: string, layoutId: string, number: number, ...sections: Doc[]): Doc => ({
			_id: id,
			layoutId,
			number,
			sections,
		});
		await put(PageLayoutModel, layout('l1', 'Winter', 'r1'), layout('l2', 'Puja', 'r3'));
		await put(
			PageLayoutRevisionModel,
			revision('r1', 'l1', 1, row('silk')),
			revision('r2', 'l2', 1, row('silk')),
			revision('r3', 'l2', 2, row('tant')),
		);
		await put(BuilderPageModel, {
			_id: 'home:page',
			pageType: 'home',
			target: 'page',
			schedule: [{ revisionId: 'r2', layoutId: 'l2', from: new Date(AT), until: null, by: null }],
		});
		expect(await uses()).toEqual([
			{ kind: 'page', name: 'Puja', inUse: true, pageType: 'home' },
			{ kind: 'page', name: 'Winter', inUse: false, pageType: 'home' },
		]);
		expect(await uses('tant')).toEqual([{ kind: 'page', name: 'Puja', inUse: false, pageType: 'home' }]);
	});

	describe('a save that names one', () => {
		const zones = new MongoPriceZoneRepository();
		const delivery = new MongoShippingRuleRepository();
		const commission = new MongoCommissionRepository();
		const faqs = new MongoFaqRepository();
		const words = new MongoSearchTermRepository();
		const settings = new MongoSiteSettingsRepository();
		const zone: PriceZone = {
			id: 'z1',
			code: 'WHOLESALE',
			name: 'Wholesale',
			description: '',
			system: false,
			status: 'draft',
			rules: [],
			version: 1,
			revision: 0,
			updatedBy: null,
		};
		const ruleSet = {
			id: 'rs',
			name: 'Heavy sarees',
			description: '',
			premade: false,
			copiedFromId: null,
			draft: { steps: [], adjust: [] },
			activeVersion: null,
			revision: 0,
			createdAt: AT,
			updatedAt: AT,
			updatedBy: null,
		};
		const deliverySet = { ...ruleSet, use: 'both', testCarts: [] } as unknown as ShippingRuleSet;
		const commissionSet = { ...ruleSet, use: 'counter', testSales: [] } as unknown as CommissionRuleSet;
		const word: SearchTerm = {
			id: 'w1',
			name: { en: 'Utsav' },
			spellings: {},
			categoryIds: ['silk'],
			productIds: [],
			status: 'draft',
			revision: 0,
		};
		const faq = {
			id: 'f1',
			question: { en: 'Is it silk?' },
			answer: { en: 'Yes.' },
			scope: 'category',
			categoryIds: ['silk'],
			productIds: [],
			displayOrder: 0,
			status: 'live',
		} as FaqEntry;
		const exception: ShippingException = {
			id: 'x1',
			target: { kind: 'category', categoryId: 'silk', includeSubcategories: true },
			domestic: { kind: 'free' },
			international: { kind: 'siteWide' },
			note: '',
			updatedAt: NOW,
			updatedBy: null,
		};
		const everySave = async () => {
			const added = await zones.save(zone, null);
			await zones.save({ ...added, name: 'Retail' }, added.revision ?? 0);
			expect(await delivery.createRuleSet(deliverySet)).toBe(true);
			expect(await delivery.saveRuleSet({ ...deliverySet, name: 'Light', revision: 1 }, 0)).toBe(true);
			await delivery.saveException(exception);
			expect(await commission.createRuleSet(commissionSet)).toBe(true);
			expect(await commission.saveRuleSet({ ...commissionSet, name: 'Rates', revision: 1 }, 0)).toBe(true);
			await faqs.save(faq);
			expect(await words.save(word, null)).toMatchObject({ saved: true, term: { id: 'w1', revision: 1 } });
			expect(await words.save({ ...word, status: 'live' }, 1)).toMatchObject({ saved: true });
		};
		const MODELS = [
			PriceZoneModel,
			ShippingRuleSetModel,
			ShippingExceptionModel,
			CommissionRuleSetModel,
			FaqEntryModel,
			SearchTermModel,
			SiteSettingModel,
		];
		const kept = async () => {
			const counts: number[] = [];
			for (const model of MODELS) counts.push((await allStored(model)).length);
			return counts;
		};

		it('is undone with the step it runs in, a setting only when it is given the step', async () => {
			const step = transactions.withTransaction(async (context) => {
				await everySave();
				await settings.set('storefront.search', { showFirstCategoryIds: ['silk'] }, context);
				throw new Error('undone');
			});
			await expect(step).rejects.toThrow('undone');
			expect(await kept()).toEqual([0, 0, 0, 0, 0, 0, 0]);
			const alone = transactions.withTransaction(async () => {
				await settings.set('storefront.search', { showFirstCategoryIds: ['silk'] });
				throw new Error('undone');
			});
			await expect(alone).rejects.toThrow('undone');
			expect(await kept()).toEqual([0, 0, 0, 0, 0, 0, 1]);
		});

		it('stands on its own outside a step', async () => {
			await everySave();
			expect(await kept()).toEqual([1, 1, 1, 1, 1, 1, 0]);
			expect(await allStored(PriceZoneModel)).toMatchObject([{ name: 'Retail' }]);
			expect(await allStored(SearchTermModel)).toMatchObject([{ status: 'live' }]);
		});
	});
});
