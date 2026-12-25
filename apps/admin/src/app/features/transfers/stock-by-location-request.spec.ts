import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { addDays } from '@saha-textile/core-domain/purchasing';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { AuthStore } from '@core/state/auth.store';
import { TransfersGateway, transferProblemKey } from '@core/transfers/transfers.gateway';
import { UnsavedChanges } from '@core/unsaved/unsaved-changes';
import { NotificationService } from '@data-access/services/notification.service';

import { RequestPopup } from './request-popup';
import { NEEDED_BY_DAYS, piecesWords, RequestReviewPopup, type AskedStore } from './request-review-popup';
import { StockByLocationPage } from './stock-by-location';
import transferRoutes from './transfers.routes';

import type { LocationStockView } from '@saha-textile/contracts';

/** Request from several stores at once (part 7, locations brief §8b, 8.4): the grid's boxes, its bar and the review. */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

/** The search box asks once typing pauses. */
const typingPause = () => new Promise((resolve) => setTimeout(resolve, 350));

function mount<T>(
	component: Type<T>,
	gateway: Record<string, unknown>,
	options: { answers?: unknown[]; permissions?: string[] } = {},
) {
	const queue = [...(options.answers ?? [])];
	const instance = { start: vi.fn(), open: vi.fn() };
	const modals = {
		open: vi.fn(() => {
			const answer = queue.shift();
			return {
				componentInstance: instance,
				result: answer === undefined ? Promise.reject(new Error('closed')) : Promise.resolve(answer),
			};
		}),
	};
	const active = { close: vi.fn(), dismiss: vi.fn() };
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const queries = new QueryClient();
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			component,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(queries),
			{ provide: TransfersGateway, useValue: gateway },
			{ provide: NgbModal, useValue: modals },
			{ provide: NgbActiveModal, useValue: active },
			{ provide: NotificationService, useValue: notifier },
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{
				provide: AuthStore,
				useValue: {
					permissions: signal(
						options.permissions ?? ['transfer.create', 'transfer.manage', 'transfer.index'],
					),
				},
			},
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({})) } },
		],
	});
	const fixture = TestBed.createComponent(component);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, modals, instance, active, notifier, queries };
}

const view = (patch: Record<string, unknown> = {}) => ({
	here: 'mad',
	reach: ['mad'],
	ewayBillFromINR: 50_000,
	locations: [
		{ id: 'mad', name: 'Madhyamgram', stateCode: '19', gstRegistrationId: null, store: true },
		{ id: 'bar', name: 'Barasat', stateCode: '19', gstRegistrationId: null, store: false },
		{ id: 'hin', name: 'Hindustan Park', stateCode: '19', gstRegistrationId: null, store: true },
	],
	items: [
		{
			variantId: 'v_kan',
			productId: 'p_kan',
			sku: 'KAN',
			title: 'Kanchipuram',
			soldBy: 'piece' as const,
			byLocation: {
				mad: { onHand: 0, free: 0 },
				bar: { onHand: 5, free: 3 },
				hin: { onHand: 2, free: 2 },
			},
			inTransit: 0,
			total: 7,
		},
		{
			variantId: 'v_mul',
			productId: 'p_mul',
			sku: 'MUL',
			title: 'Mulmul',
			soldBy: 'metre' as const,
			byLocation: { bar: { onHand: 425, free: 400 } },
			inTransit: 0,
			total: 425,
		},
	],
	total: 2,
	...patch,
});
type Item = LocationStockView['items'][number];

afterEach(() => {
	vi.restoreAllMocks();
});

describe('Stock by location, request mode (§8b)', () => {
	it('shows boxes under the other stores with free stock, capped at it, in pieces and metres', async () => {
		const data = view();
		const { fixture, page } = mount(StockByLocationPage, { stock: vi.fn(() => of(data)) });
		await settle(fixture);
		const [kan, mul] = data.items as Item[];
		if (!kan || !mul) throw new Error('items');
		expect(page.forId()).toBe('mad');
		expect(page.hasBox(kan, 'bar')).toBe(false);
		(fixture.nativeElement.querySelector('#tr_request_multi') as HTMLButtonElement).click();
		await settle(fixture);
		expect(page.multi()).toBe(true);
		expect(page.hasBox(kan, 'bar')).toBe(true);
		expect(page.hasBox(kan, 'mad')).toBe(false);
		expect(page.hasBox(mul, 'hin')).toBe(false);

		page.type(kan, 'bar', '9');
		expect(page.askOf(kan, 'bar')).toBe(3);
		page.step(kan, 'bar', -1);
		expect(page.shown(kan, 'bar')).toBe('2');
		page.type(kan, 'bar', 'abc');
		expect(page.askOf(kan, 'bar')).toBe(0);
		page.step(kan, 'bar', 1);
		page.step(kan, 'hin', 1);
		page.type(mul, 'bar', '2.5');
		expect(page.shown(mul, 'bar')).toBe('2.5');
		page.step(mul, 'bar', 1);
		expect(page.askOf(mul, 'bar')).toBe(35);
		// A store the page doesn't list caps at nothing.
		page.setAsk(kan, 'gone', 4);
		expect(page.askOf(kan, 'gone')).toBe(0);
		await settle(fixture);

		expect(page.askedStores().map((s) => [s.id, s.name, s.store, s.lines.length])).toEqual([
			['bar', 'Barasat', false, 2],
			['hin', 'Hindustan Park', true, 1],
		]);
		expect(page.totalWords()).toBe('tr_multi_total');
		// Pieces and fabric from one store are said apart (they were summed as one number before).
		expect(page.storesLine()).toBe('Barasat 1 + 3.5 m · Hindustan Park 1');
		expect(fixture.nativeElement.querySelector('#tr_multi_bar')).not.toBeNull();
		page.clearAsks();
		expect(page.asked()).toEqual([]);
	});

	it('words the running total in the person’s language', async () => {
		const data = view();
		const { fixture, page } = mount(StockByLocationPage, { stock: vi.fn(() => of(data)) });
		await settle(fixture);
		const [kan, mul] = data.items as Item[];
		if (!kan || !mul) throw new Error('items');
		page.multi.set(true);
		page.setAsk(mul, 'bar', 30);
		expect(page.storesLine()).toBe('Barasat 3 m');
		page.setAsk(kan, 'bar', 2);
		expect(page.storesLine()).toBe('Barasat 2 + 3 m');
	});

	it('keeps the boxes of a store a later page doesn’t list, by its name', async () => {
		const data = view();
		const stock = vi.fn(() => of(data));
		const { fixture, page } = mount(StockByLocationPage, { stock });
		await settle(fixture);
		const [kan] = data.items as Item[];
		if (!kan) throw new Error('items');
		page.multi.set(true);
		page.setAsk(kan, 'hin', 1);
		stock.mockReturnValue(of(view({ locations: [data.locations[0]], items: [] })));
		page.find('mul');
		await typingPause();
		await settle(fixture);
		expect(page.askedStores()).toEqual([
			expect.objectContaining({ id: 'hin', name: 'Hindustan Park', store: false }),
		]);
	});

	it('names a store by its id when nothing lists it, as a box filled before the grid has read', () => {
		const data = view();
		const { page } = mount(StockByLocationPage, { stock: vi.fn(() => of(data)) });
		const [kan] = data.items as Item[];
		if (!kan) throw new Error('items');
		expect(page.view.data()).toBeUndefined();
		page.multi.set(true);
		page.setAsk(kan, 'bar', 2);
		expect(page.askedStores()).toEqual([
			{
				id: 'bar',
				name: 'bar',
				store: false,
				lines: [expect.objectContaining({ variantId: 'v_kan', quantity: 2 })],
			},
		]);
	});

	it('asks for the reader’s first location when the header is elsewhere, and none without a location', async () => {
		const away = mount(StockByLocationPage, { stock: vi.fn(() => of(view({ here: 'bar', reach: ['hin'] }))) });
		await settle(away.fixture);
		expect(away.page.forId()).toBe('hin');
		const none = mount(StockByLocationPage, { stock: vi.fn(() => of(view({ here: null, reach: [] }))) });
		expect(none.page.forId()).toBe('');
		await settle(none.fixture);
		expect(none.page.forId()).toBe('');
		expect(none.fixture.nativeElement.querySelector('#tr_request_multi')).toBeNull();
		none.page.multi.set(true);
		none.page.asks.set({
			'v_kan|bar': {
				variantId: 'v_kan',
				locationId: 'bar',
				title: 'K',
				sku: 'K',
				soldBy: 'piece',
				free: 3,
				quantity: 1,
			},
		});
		await none.page.review();
		expect(none.modals.open).not.toHaveBeenCalled();
	});

	it('asks before switching off or leaving with boxes filled, and on a reload', async () => {
		const data = view();
		const { fixture, page } = mount(StockByLocationPage, { stock: vi.fn(() => of(data)) });
		await settle(fixture);
		const unsaved = TestBed.inject(UnsavedChanges);
		const [kan] = data.items as Item[];
		if (!kan) throw new Error('items');
		expect(page.mayLeave()).toBe(true);
		page.toggleMulti();
		expect(page.mayLeave()).toBe(true);
		expect(unsaved.hasUnsaved()).toBe(false);
		page.setAsk(kan, 'bar', 2);
		expect(unsaved.hasUnsaved()).toBe(true);
		const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
		page.toggleMulti();
		expect(confirm).toHaveBeenCalledWith('tr_multi_leave');
		expect(page.multi()).toBe(true);
		expect(page.asked()).toHaveLength(1);
		confirm.mockReturnValue(true);
		page.toggleMulti();
		expect(page.multi()).toBe(false);
		expect(page.asks()).toEqual({});
		fixture.destroy();
		expect(unsaved.hasUnsaved()).toBe(false);

		const guard = transferRoutes.find((route) => route.path === 'stock')?.canDeactivate?.[0] as (page: {
			mayLeave?: () => boolean;
		}) => boolean;
		expect(guard({})).toBe(true);
		expect(guard({ mayLeave: () => false })).toBe(false);
	});

	it('reviews the stores, clears the sent ones’ boxes and toasts once all went', async () => {
		const data = view();
		const { fixture, page, modals, instance, notifier, queries } = mount(
			StockByLocationPage,
			{ stock: vi.fn(() => of(data)) },
			{
				answers: [
					{ sent: ['bar', 'hin'], all: true },
					{ sent: ['bar'], all: false },
					{ sent: ['bar'], all: true },
				],
			},
		);
		const invalidate = vi.spyOn(queries, 'invalidateQueries');
		await page.review();
		expect(modals.open).not.toHaveBeenCalled();
		await settle(fixture);
		await page.review();
		expect(modals.open).not.toHaveBeenCalled();
		const [kan, mul] = data.items as Item[];
		if (!kan || !mul) throw new Error('items');
		page.multi.set(true);
		page.setAsk(kan, 'bar', 2);
		page.setAsk(kan, 'hin', 1);
		await page.review();
		expect(modals.open).toHaveBeenCalledWith(RequestReviewPopup, expect.objectContaining({ size: 'lg' }));
		expect(instance.open).toHaveBeenCalledWith(expect.objectContaining({ toId: 'mad', toName: 'Madhyamgram' }));
		expect(instance.open.mock.lastCall?.[0].stores.map((s: AskedStore) => s.id)).toEqual(['bar', 'hin']);
		expect(page.asked()).toEqual([]);
		expect(notifier.showSuccess).toHaveBeenCalledWith('tr_requests_sent');
		expect(invalidate).toHaveBeenCalled();

		// Part sent: the review said so; only the sent store's boxes clear.
		page.setAsk(kan, 'bar', 2);
		page.setAsk(mul, 'hin', 0);
		page.setAsk(kan, 'hin', 1);
		notifier.showSuccess.mockClear();
		await page.review();
		expect(page.asked().map((a) => a.locationId)).toEqual(['hin']);
		expect(notifier.showSuccess).not.toHaveBeenCalled();

		page.setAsk(kan, 'bar', 1);
		await page.review();
		expect(notifier.showSuccess).toHaveBeenCalledWith('tr_request_sent_one');

		// Back without sending: everything stays.
		await page.review();
		expect(page.asked()).toHaveLength(1);
	});

	it('names the store to send to as nothing when the page no longer lists it', async () => {
		const data = view({ here: 'mad', reach: ['mad'] });
		const stock = vi.fn(() => of(data));
		const { fixture, page, instance } = mount(StockByLocationPage, { stock }, { answers: [null] });
		await settle(fixture);
		const [kan] = data.items as Item[];
		if (!kan) throw new Error('items');
		page.multi.set(true);
		page.setAsk(kan, 'bar', 1);
		stock.mockReturnValue(of(view({ here: 'kan', reach: ['kan'] })));
		page.find('x');
		await typingPause();
		await settle(fixture);
		await page.review();
		expect(instance.open).toHaveBeenCalledWith(expect.objectContaining({ toId: 'kan', toName: '' }));
	});
});

const stores = (): AskedStore[] => [
	{
		id: 'bar',
		name: 'Barasat',
		store: false,
		lines: [
			{ variantId: 'v_kan', title: 'Kanchipuram', sku: 'KAN', soldBy: 'piece', free: 3, quantity: 2 },
			{ variantId: 'v_mul', title: 'Mulmul', sku: 'MUL', soldBy: 'metre', free: 400, quantity: 25 },
		],
	},
	{
		id: 'hin',
		name: 'Hindustan Park',
		store: true,
		lines: [{ variantId: 'v_kan', title: 'Kanchipuram', sku: 'KAN', soldBy: 'piece', free: 2, quantity: 1 }],
	},
];

describe('the request review (§8b)', () => {
	it('words pieces and metres in one phrase', () => {
		const t = (key: string, params?: object) => `${key}${params ? JSON.stringify(params) : ''}`;
		expect(piecesWords([], t)).toBe('tr_multi_pieces{"count":0}');
		expect(piecesWords([{ soldBy: 'piece', quantity: 1 }], t)).toBe('tr_multi_piece_one{"count":1}');
		expect(piecesWords([{ soldBy: 'metre', quantity: 25 }], t)).toBe('2.5 m');
		expect(
			piecesWords(
				[
					{ soldBy: 'piece', quantity: 3 },
					{ soldBy: 'metre', quantity: 10 },
				],
				t,
			),
		).toBe('tr_multi_pieces{"count":3} + 1 m');
	});

	it('groups the items by store, keeps Needed by within 30 days, and sends one request per store', async () => {
		const requestEach = vi.fn(async (writes: { fromLocationId: string }[]) =>
			writes.map((write) => ({ write, sent: { id: 'tr' }, problem: null })),
		);
		const { fixture, page, active } = mount(RequestReviewPopup, { requestEach });
		await page.send();
		expect(requestEach).not.toHaveBeenCalled();
		page.open({ toId: 'mad', toName: 'Madhyamgram', stores: stores() });
		await settle(fixture);
		expect(fixture.nativeElement.querySelector('#tr_review_bar')).not.toBeNull();
		expect(page.today).toBe(todayInIndia());
		expect(NEEDED_BY_DAYS).toBe(30);
		expect(page.lastDay > page.today).toBe(true);
		expect(page.blockWords(stores()[0] as AskedStore)).toBe('tr_review_block');
		expect(page.blockWords(stores()[1] as AskedStore)).toBe('tr_review_block');
		expect(page.text(25, 'metre')).toBe('2.5 m');
		expect(page.problemOf('bar')).toBeNull();
		expect(page.dateOk()).toBe(true);
		page.neededBy.set('2000-01-01');
		expect(page.dateOk()).toBe(false);
		await page.send();
		expect(requestEach).not.toHaveBeenCalled();
		page.neededBy.set('9999-01-01');
		expect(page.dateOk()).toBe(false);
		page.neededBy.set(page.lastDay);
		page.note.set('  For a wedding  ');
		page.busy.set(true);
		await page.send();
		expect(requestEach).not.toHaveBeenCalled();
		page.busy.set(false);
		await page.send();
		expect(requestEach).toHaveBeenCalledWith([
			{
				fromLocationId: 'bar',
				toLocationId: 'mad',
				lines: [
					{ variantId: 'v_kan', quantity: 2 },
					{ variantId: 'v_mul', quantity: 25 },
				],
				neededBy: page.lastDay,
				forOrderId: null,
				note: 'For a wedding',
			},
			expect.objectContaining({ fromLocationId: 'hin', neededBy: page.lastDay }),
		]);
		expect(active.close).toHaveBeenCalledWith({ sent: ['bar', 'hin'], all: true });
	});

	it('keeps a refused store with its reason, says what went, and Back hands the sent ones to the grid', async () => {
		let sentIds = ['bar'];
		const requestEach = vi.fn(async (writes: { fromLocationId: string }[]) =>
			writes.map((write) => ({
				write,
				sent: sentIds.includes(write.fromLocationId) ? { id: 'tr' } : null,
				problem: sentIds.includes(write.fromLocationId)
					? null
					: write.fromLocationId === 'hin'
						? 'transfer_needed_by_range'
						: null,
			})),
		);
		const { page, active } = mount(RequestReviewPopup, { requestEach });
		page.open({
			toId: 'mad',
			toName: 'Madhyamgram',
			stores: [...stores(), { id: 'kan', name: 'Kanchrapara', store: true, lines: [] }],
		});
		await page.send();
		expect(active.close).not.toHaveBeenCalled();
		expect(page.stores().map((s) => s.id)).toEqual(['hin', 'kan']);
		expect(page.problemOf('hin')).toEqual(transferProblemKey('transfer_needed_by_range'));
		expect(page.problemOf('kan')).toEqual(transferProblemKey('cash_failed'));
		expect(page.sentNote()).toBe('tr_request_sent_one');
		expect(page.neededBy()).toBe('');

		sentIds = ['kan'];
		await page.send();
		expect(page.sentNote()).toBe('tr_requests_sent');
		page.back();
		expect(active.close).toHaveBeenCalledWith({ sent: ['bar', 'kan'], all: false });
	});

	it('closes with nothing sent: Back dismisses, and a review where nothing went says nothing', async () => {
		const requestEach = vi.fn(async (writes: { fromLocationId: string }[]) =>
			writes.map((write) => ({ write, sent: null, problem: 'boom' })),
		);
		const { page, active } = mount(RequestReviewPopup, { requestEach });
		page.open({ toId: 'mad', toName: 'Madhyamgram', stores: stores() });
		await page.send();
		expect(page.sentNote()).toBe('');
		expect(page.busy()).toBe(false);
		page.back();
		expect(active.dismiss).toHaveBeenCalled();
		page.stores.set([]);
		await page.send();
		expect(requestEach).toHaveBeenCalledTimes(1);
	});

	it('keeps the single request popup’s Needed by within the same days', () => {
		const { page } = mount(RequestPopup, { request: vi.fn() });
		expect(page.today).toBe(todayInIndia());
		expect(page.lastDay).toBe(addDays(todayInIndia(), NEEDED_BY_DAYS));
	});
});

describe('the transfers gateway’s requests, one per store (§8b)', () => {
	it('sends each request on its own and says which went and why the others didn’t', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [provideHttpClient(), provideHttpClientTesting()],
		});
		const gateway = TestBed.inject(TransfersGateway);
		const http = TestBed.inject(HttpTestingController);
		const write = (from: string) => ({
			fromLocationId: from,
			toLocationId: 'mad',
			lines: [{ variantId: 'v', quantity: 1 }],
			neededBy: null,
			forOrderId: null,
			note: '',
		});
		const answers = gateway.requestEach([write('bar'), write('hin'), write('kan')]);
		const calls = http.match(
			(req) => req.method === 'POST' && req.url === `${runtimeConfig.apiUrl}/admin/transfers`,
		);
		expect(calls).toHaveLength(3);
		calls[0]?.flush({ id: 'tr1' });
		calls[1]?.flush({ message: 'transfer_needed_by_range' }, { status: 400, statusText: 'Bad Request' });
		calls[2]?.error(new ProgressEvent('error'));
		const result = await answers;
		expect(result.map((r) => [r.write.fromLocationId, r.sent?.id ?? null])).toEqual([
			['bar', 'tr1'],
			['hin', null],
			['kan', null],
		]);
		expect(result[0]?.problem).toBeNull();
		expect(typeof result[1]?.problem).toBe('string');
		expect(result[2]?.problem).toBe('cash_failed');
		expect(transferProblemKey('transfer_needed_by_range')).toEqual({
			key: 'tr_problem_transfer_needed_by_range',
			params: {},
		});
		http.verify();
	});
});
