import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActiveLanguages } from '@core/i18n/active-languages';
import { MediaGateway } from '@core/media/media.gateway';
import { namesKnown } from '@core/picks/pick-names.testing';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductService } from '@data-access/services/product.service';
import { ShopEventService } from '@data-access/services/shop-event.service';

import { FormEvent } from './form-event/form-event';

import type { ShopEvent, ShopEventProblem } from '@saha-textile/contracts';

/** A sale's tag rows (product tags): their names and counts, picking, rules, exceptions, and what is saved. */

const h = vi.hoisted(() => ({ tags: undefined as { id: string; name: string }[] | undefined }));
vi.mock('@data-access/queries/product-tag.queries', async (original) => ({
	...(await original<object>()),
	injectProductTagOptionsQuery: () => ({ data: () => h.tags }),
}));
vi.mock('@data-access/queries/category.queries', () => ({
	injectCategoriesQuery: (params: () => unknown) => (
		params(),
		{ data: () => ({ data: [{ id: 'cat_1', name: 'Sarees', slug: 'sarees' }] }) }
	),
}));

const percent = (value: number) => ({ kind: 'percent' as const, value, skuPrices: {} });
const tagLine = (tagId: string, value = 15) => ({ tagId, rule: percent(value), exceptions: [] });
const categoryLine = { categoryId: 'cat_1', rule: percent(20), exceptions: [] };

function setup(sale: { categories?: unknown[]; tags?: unknown[] } = {}) {
	const event = {
		id: 'evt_1',
		type: 'sale',
		name: 'Puja sale',
		status: 'draft',
		title: { en: 'Puja' },
		message: { en: '<p>Hi</p>' },
		startsAt: null,
		endsAt: null,
		linkHref: '/offer',
		showCountdown: true,
		showPopup: true,
		popupImageSide: 'right',
		popupAssetIds: [],
		imageVersions: {},
		nowLiveDays: 3,
		launch: { categoryIds: [], tagIds: [], productIds: [], heldProductIds: [] },
		sale: { categories: [], tags: [], products: [], includeSets: false, ...sale },
	} as unknown as ShopEvent;
	const counts: Record<string, number> = { ptag_puja: 6, ptag_new: 2 };
	const events = {
		get: vi.fn(() => of(event)),
		review: vi.fn(() => of({ problems: [], items: [], prices: [] })),
		save: vi.fn((_id: string, _body: unknown) => of(event)),
		categoryProducts: vi.fn((categoryId: string) => of({ categoryId, products: [] })),
		tagProducts: vi.fn((tagId: string) =>
			of({ tagId, products: Array.from({ length: counts[tagId] ?? 0 }, (_, n) => ({ id: `p${n}` })) }),
		),
	};
	const closed = Promise.reject(new Error('closed'));
	closed.catch(() => undefined);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: ActivatedRoute, useValue: { params: of({ id: 'evt_1' }) } },
			{ provide: Router, useValue: { navigateByUrl: vi.fn() } },
			{ provide: ShopEventService, useValue: events },
			{ provide: ProductService, useValue: { getCatalogProducts: () => of({ items: [] }) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: object) =>
						params ? `${key}(${Object.values(params).join('|')})` : key,
					selectTranslation: () => of({}),
				},
			},
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn(async () => undefined) } },
			{ provide: NgbModal, useValue: { open: vi.fn(() => ({ result: closed })) } },
			{ provide: MediaGateway, useValue: { get: vi.fn() } },
			{ provide: ActiveLanguages, useValue: { list: () => ['en', 'bn'] } },
		],
	});
	TestBed.overrideComponent(FormEvent, { set: { imports: [], template: '', providers: [namesKnown()] } });
	const c = TestBed.createComponent(FormEvent).componentInstance;
	Object.defineProperty(c, 'exceptionsModal', { value: () => ({}) });
	c.ngOnInit();
	return { c, events };
}

beforeEach(() => {
	vi.useFakeTimers();
	h.tags = [
		{ id: 'ptag_puja', name: 'Puja 2027' },
		{ id: 'ptag_new', name: 'New weave' },
	];
});
afterEach(() => vi.useRealTimers());

describe('the tags of a sale', () => {
	it('draws the categories first, then each tag with its name and how many products it has', () => {
		const { c } = setup({ categories: [categoryLine], tags: [tagLine('ptag_puja'), tagLine('ptag_gone')] });
		expect(c.saleGroups().map((line) => [c.isTag(line), c.groupId(line), c.groupName(line)])).toEqual([
			[false, 'cat_1', 'Sarees'],
			[true, 'ptag_puja', 'Puja 2027'],
			[true, 'ptag_gone', 'tag_deleted'],
		]);
		expect(c.tagCounts()).toEqual({ ptag_puja: 6, ptag_gone: 0 });
		expect(c.saleTagIds()).toEqual(['ptag_puja', 'ptag_gone']);
	});

	it('calls no tag deleted before the tags are read', () => {
		h.tags = undefined;
		expect(setup().c.tagName('ptag_puja')).toBe('');
	});

	it('starts a tag picked at 10% off and counts it, keeps the rule of one kept, and drops one taken off', () => {
		const { c, events } = setup({ tags: [tagLine('ptag_puja', 25), tagLine('ptag_old')] });
		events.tagProducts.mockClear();
		c.pickSaleTags(['ptag_puja', 'ptag_new']);
		expect(c.saleTags()).toEqual([tagLine('ptag_puja', 25), tagLine('ptag_new', 10)]);
		expect(events.tagProducts.mock.calls).toEqual([['ptag_new']]);
		expect(c.tagCounts()).toMatchObject({ ptag_new: 2 });
	});

	it('changes and removes only the row it is told: a tag’s or a category’s', () => {
		const { c } = setup({ categories: [categoryLine], tags: [tagLine('ptag_puja'), tagLine('ptag_new')] });
		const [category, puja] = c.saleGroups();
		c.setGroupRule(puja!, { value: 30 });
		expect(c.saleTags().map((line) => line.rule.value)).toEqual([30, 15]);
		expect(c.saleCategories()[0]?.rule.value).toBe(20);
		c.setGroupRule(category!, { kind: 'amount', value: 500 });
		expect(c.saleCategories()[0]?.rule).toMatchObject({ kind: 'amount', value: 500 });
		c.removeGroupLine(puja!);
		expect([c.saleTagIds(), c.saleCategoryIds()]).toEqual([['ptag_new'], ['cat_1']]);
		c.removeGroupLine(category!);
		expect([c.saleTagIds(), c.saleCategoryIds()]).toEqual([['ptag_new'], []]);
	});

	it('opens a tag’s exceptions on its own products, and keeps them on that tag alone', () => {
		const { c, events } = setup({ tags: [tagLine('ptag_puja'), tagLine('ptag_new')] });
		c.openExceptions(c.saleGroups()[0]!);
		expect(events.tagProducts).toHaveBeenLastCalledWith('ptag_puja');
		expect(events.categoryProducts).not.toHaveBeenCalled();
		expect(c.exceptionsFor()?.products.products).toHaveLength(6);
		c.toggleInSale('p1', false);
		expect(c.saleGroups().map((line) => c.exceptionCount(line))).toEqual([0, 0]);
		c.saveExceptions();
		expect(c.saleTags().map((line) => line.exceptions)).toEqual([
			[{ productId: 'p1', mode: 'held', rule: null }],
			[],
		]);
	});

	it('names the tag a problem is about, and saves the tag rows with their rules', async () => {
		const { c, events } = setup({ tags: [tagLine('ptag_puja')] });
		const problem = (target: string) =>
			c.problemText({ code: 'bad_rule', target, detail: '', gaps: [] } as unknown as ShopEventProblem);
		expect(problem('ptag_puja')).toBe('event_problem_bad_rule(Puja 2027)');
		expect(problem('cat_1')).toBe('event_problem_bad_rule(Sarees)');
		c.pickSaleTags(['ptag_puja', 'ptag_new']);
		c.submit();
		await vi.advanceTimersByTimeAsync(0);
		expect(events.save).toHaveBeenCalledWith(
			'evt_1',
			expect.objectContaining({
				sale: expect.objectContaining({ tags: [tagLine('ptag_puja'), tagLine('ptag_new', 10)] }),
			}),
		);
	});
});
