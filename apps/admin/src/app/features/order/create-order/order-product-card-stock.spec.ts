import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { TransfersGateway } from '@core/transfers/transfers.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { RequestPopup } from '@features/transfers/request-popup';

import { OrderProductCard, placeWords } from './order-product-card';
import { OrderStockPopup } from './order-stock-popup';
import { OrderVariantPopup } from './order-variant-popup';

import type { AdminCardStock, AdminProductCard } from '@saha-textile/contracts';

/** Part 7 (locations brief §8): an order card's stock words, its hover panel, its menu and its two popups. */

const t = (key: string, params?: object) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key;

const card = (over: Partial<AdminProductCard> = {}): AdminProductCard => ({
	productId: 'p1',
	title: 'Maroon silk',
	imageUrl: null,
	categoryIds: [],
	hasVariants: false,
	soldBy: 'piece',
	shortestCutTenths: null,
	stock: 0,
	retailINR: 6_800,
	isBundle: false,
	setsPossible: 0,
	variantId: 'v1',
	low: false,
	elsewhere: 36,
	onTheWay: 0,
	shipsFrom: null,
	price: 6_800,
	zonePrice: null,
	...over,
});

const stockView = (over: Partial<AdminCardStock> = {}): AdminCardStock => ({
	productId: 'p1',
	title: 'Maroon silk',
	soldBy: 'piece',
	at: 'mad',
	requestFor: 'mad',
	variants: [
		{ variantId: 'v1', sku: 'ST-1', label: 'Maroon' },
		{ variantId: 'v2', sku: 'ST-2', label: '' },
	],
	locations: [
		{ id: 'mad', name: 'Madhyamgram', store: true, shipsOnline: false, otherState: null, inReach: true },
		{ id: 'bar', name: 'Barasat', store: false, shipsOnline: true, otherState: null, inReach: false },
		{ id: 'hin', name: 'Hindustan Park', store: true, shipsOnline: false, otherState: null, inReach: false },
		{ id: 'aga', name: 'Agartala', store: true, shipsOnline: false, otherState: 'Tripura', inReach: false },
		{ id: 'kan', name: 'Kanchrapara', store: true, shipsOnline: false, otherState: null, inReach: false },
	],
	stock: [
		{ variantId: 'v1', locationId: 'mad', free: 0, held: 1, inOrders: 2 },
		{ variantId: 'v1', locationId: 'bar', free: 30, held: 0, inOrders: 0 },
		{ variantId: 'v1', locationId: 'hin', free: 6, held: 0, inOrders: 0 },
		{ variantId: 'v1', locationId: 'aga', free: 6, held: 0, inOrders: 0 },
		{ variantId: 'v1', locationId: 'kan', free: -2, held: 0, inOrders: 0 },
		{ variantId: 'v2', locationId: 'bar', free: 4, held: 0, inOrders: 0 },
	],
	onOrder: [],
	...over,
});

let lang = 'en';
let granted = ['transfer.create'];
let popupAnswer: unknown = 0;
let popupInstance: Record<string, unknown> = {};
const orders = {
	cardStock: vi.fn((_id: string, _at: string | null) => of(stockView())),
	variantChoices: vi.fn((_id: string, _query: unknown) => of({ soldBy: 'piece', rows: [] })),
};
const transfers = {
	stock: vi.fn((_query: unknown) => of({ items: [], reach: [] } as unknown)),
	requestEach: vi.fn(async (_writes: unknown[]) => [] as unknown[]),
};
const queries = { invalidateQueries: vi.fn(async () => undefined) };
const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
const active = { close: vi.fn(), dismiss: vi.fn() };
const modals = {
	open: vi.fn((_type: unknown, _options: unknown) => {
		const result =
			popupAnswer instanceof Error ? Promise.reject(popupAnswer) : Promise.resolve(popupAnswer as unknown);
		result.catch(() => undefined);
		return { componentInstance: popupInstance, result };
	}),
};

function configure() {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: TranslocoService, useValue: { translate: t, getActiveLang: () => lang } },
			{ provide: OrdersGateway, useValue: orders },
			{ provide: TransfersGateway, useValue: transfers },
			{ provide: NgbModal, useValue: modals },
			{ provide: QueryClient, useValue: queries },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(granted) } },
			{ provide: NgbActiveModal, useValue: active },
		],
	});
}

function mountCard(over: Partial<AdminProductCard> = {}, at: string | null = 'mad', atName = 'Madhyamgram') {
	configure();
	TestBed.overrideComponent(OrderProductCard, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(OrderProductCard);
	fixture.componentRef.setInput('card', card(over));
	fixture.componentRef.setInput('at', at);
	fixture.componentRef.setInput('atName', atName);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance };
}

beforeEach(() => {
	lang = 'en';
	granted = ['transfer.create'];
	popupAnswer = 0;
	popupInstance = {};
	vi.clearAllMocks();
	orders.cardStock.mockImplementation(() => of(stockView()));
	transfers.stock.mockImplementation(() => of({ items: [], reach: [] }));
});
afterEach(() => {
	vi.useRealTimers();
});

describe('placeWords (§8)', () => {
	it('says a counter card’s stock here, elsewhere and on its way', () => {
		expect(placeWords(card({ stock: 0, elsewhere: 36, onTheWay: 2 }), true, t)).toBe(
			'ord_card_here(0) · ord_card_elsewhere(36) · ord_card_on_the_way(2)',
		);
		expect(placeWords(card({ stock: null, elsewhere: 0, onTheWay: 0 }), true, t)).toBe('ord_card_here(0)');
		expect(placeWords(card({ stock: 25, soldBy: 'metre', elsewhere: 0 }), true, t)).toBe(
			'ord_card_here(unit_metres(2.5))',
		);
	});

	it('says an online card’s stock and where it ships from, or the plain words when none is online', () => {
		expect(placeWords(card({ stock: 31, shipsFrom: 'Barasat' }), false, t)).toBe(
			'ord_card_online(31) · ord_card_ships_from(Barasat)',
		);
		expect(placeWords(card({ stock: 31, shipsFrom: null }), false, t)).toBe('ord_card_online(31)');
		expect(placeWords(card({ stock: 0, elsewhere: 0 }), false, t)).toBe('ord_card_in_stock(0)');
		expect(placeWords(card({ stock: null, elsewhere: 0 }), false, t)).toBe('');
	});

	it('says none is in a place that ships when only a shop that doesn’t ship holds some (picture 11)', () => {
		expect(placeWords(card({ stock: 0, elsewhere: 36 }), false, t)).toBe('ord_card_none_ship');
		expect(placeWords(card({ stock: null, elsewhere: 1 }), false, t)).toBe('ord_card_none_ship');
	});
});

describe('the order card (§8)', () => {
	it('works out its price, stock words, Not here and who may ask', () => {
		const { page, fixture } = mountCard();
		expect(page.atCounter()).toBe(true);
		expect(page.noPrice()).toBe(false);
		expect(page.soldOut()).toBe(true);
		expect(page.notHere()).toBe(true);
		expect(page.price()).toContain('6,800');
		expect(page.stock()).toBe('ord_card_here(0) · ord_card_elsewhere(36)');
		expect(page.mayRequest()).toBe(true);
		expect(page.step()).toBe(1);
		expect(page.qty(3)).toBe('3');
		fixture.componentRef.setInput('card', card({ soldBy: 'metre' }));
		expect(page.qty(25)).toBe('unit_metres(2.5)');

		fixture.componentRef.setInput('card', card({ isBundle: true, setsPossible: 4 }));
		expect(page.stock()).toBe('ord_card_sets_possible(4)');
		fixture.componentRef.setInput('card', card({ isBundle: true, setsPossible: null as unknown as number }));
		expect(page.stock()).toBe('ord_card_sets_possible(0)');
		fixture.componentRef.setInput('card', card({ hasVariants: true }));
		expect(page.stock()).toBe('ord_card_choose_variant');
		expect(page.soldOut()).toBe(false);
		fixture.componentRef.setInput('card', card({ soldBy: 'metre', stock: 30 }));
		expect(page.price()).toMatch(/^ord_per_metre\(/);
		expect(page.step()).toBe(10);
		fixture.componentRef.setInput('card', card({ price: null, elsewhere: 0 }));
		expect(page.noPrice()).toBe(true);
		expect(page.notHere()).toBe(false);
		expect(page.price()).toContain('0');
	});

	it('prices in Bengali digits’ locale, and online it is never Not here', () => {
		lang = 'bn';
		const { page } = mountCard({}, null, '');
		expect(page.atCounter()).toBe(false);
		expect(page.notHere()).toBe(false);
		expect(page.price()).toContain('6,800');
		granted = [];
		const other = mountCard();
		expect(other.page.mayRequest()).toBe(false);
	});

	it('opens its panel on hover only for a card out or low where it is counted', () => {
		const at = mountCard();
		const set = (over: Partial<AdminProductCard>) => at.fixture.componentRef.setInput('card', card(over));
		expect(at.page.opensOnHover()).toBe(true);
		set({ stock: 4 });
		expect(at.page.opensOnHover()).toBe(false);
		set({ stock: 4, low: true });
		expect(at.page.opensOnHover()).toBe(true);
		set({ isBundle: true });
		expect(at.page.opensOnHover()).toBe(false);
		set({ variantId: null });
		expect(at.page.opensOnHover()).toBe(false);
		set({ price: null });
		expect(at.page.opensOnHover()).toBe(false);

		const online = mountCard({ stock: 4, elsewhere: 0 }, null, '');
		expect(online.page.opensOnHover()).toBe(false);
		online.fixture.componentRef.setInput('card', card({ stock: 4, elsewhere: 3 }));
		expect(online.page.opensOnHover()).toBe(true);
		online.fixture.componentRef.setInput('card', card({ stock: 4, low: true, elsewhere: 0 }));
		expect(online.page.opensOnHover()).toBe(true);
	});

	it('names the panel by the store, and lists the other stores most free first (counter) or what ships (online)', () => {
		const { page, fixture } = mountCard();
		expect(page.tipSub()).toBe('ord_tip_none_at(Maroon silk|Madhyamgram)');
		expect(page.tipRows()).toEqual([]);
		page.cardStock.set(stockView());
		expect(page.tipRows().map((row) => [row.id, row.free])).toEqual([
			['bar', 30],
			['aga', 6],
			['hin', 6],
			['kan', 0],
		]);
		fixture.componentRef.setInput('card', card({ stock: 2, low: true }));
		expect(page.tipSub()).toBe('ord_tip_some_at(Maroon silk|2|Madhyamgram)');
		fixture.componentRef.setInput('card', card({ stock: null }));
		expect(page.tipSub()).toBe('ord_tip_some_at(Maroon silk|0|Madhyamgram)');
		fixture.componentRef.setInput('card', card({ variantId: null }));
		expect(page.tipRows()).toEqual([]);

		const online = mountCard({ stock: 4 }, null, '');
		expect(online.page.tipSub()).toBe('Maroon silk');
		online.page.cardStock.set(
			stockView({
				at: null,
				stock: [
					{ variantId: 'v1', locationId: 'mad', free: 3, held: 0, inOrders: 0 },
					{ variantId: 'v1', locationId: 'bar', free: 2, held: 0, inOrders: 0 },
					{ variantId: 'v1', locationId: 'hin', free: 5, held: 0, inOrders: 0 },
					{ variantId: 'v1', locationId: 'aga', free: 0, held: 0, inOrders: 0 },
				],
			}),
		);
		expect(online.page.tipRows().map((row) => row.id)).toEqual(['bar', 'hin', 'mad']);
	});

	it('opens the panel after a pause on the side with room, reads its stock once, and closes after leaving', async () => {
		vi.useFakeTimers();
		const { page } = mountCard();
		page.enter();
		vi.advanceTimersByTime(110);
		expect(page.tipOpen()).toBe(true);
		await vi.runAllTimersAsync();
		expect(orders.cardStock).toHaveBeenCalledWith('p1', 'mad');
		expect(page.cardStock()?.title).toBe('Maroon silk');
		// Open already: a second hover changes nothing.
		page.enter();
		page.leave();
		page.keepTip();
		vi.advanceTimersByTime(300);
		expect(page.tipOpen()).toBe(true);
		page.hideTipSoon();
		vi.advanceTimersByTime(220);
		expect(page.tipOpen()).toBe(false);
		// The stock is kept: opening again doesn't read it again.
		const width = window.innerWidth;
		Object.defineProperty(window, 'innerWidth', { value: 100, configurable: true });
		page.enter();
		vi.advanceTimersByTime(110);
		expect(page.tipOpen()).toBe(true);
		Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
		await vi.runAllTimersAsync();
		expect(orders.cardStock).toHaveBeenCalledTimes(1);
	});

	it('stands whole in the window beside its card, also at the end of a row and in the last row, and follows it', () => {
		vi.useFakeTimers();
		const { page, fixture } = mountCard();
		const box = vi.spyOn(fixture.nativeElement as HTMLElement, 'getBoundingClientRect');
		const at = (left: number, top: number) =>
			box.mockReturnValue({ left, top, right: left + 150, bottom: top + 400 } as DOMRect);
		const size = { innerWidth: window.innerWidth, innerHeight: window.innerHeight };
		const sized = (to: typeof size) =>
			Object.entries(to).forEach(([name, value]) =>
				Object.defineProperty(window, name, { value, configurable: true }),
			);
		const opened = () => {
			page.enter();
			vi.advanceTimersByTime(110);
			fixture.detectChanges();
			return page.tipAt();
		};
		const closed = () => {
			page.leave();
			vi.advanceTimersByTime(220);
			fixture.detectChanges();
		};
		sized({ innerWidth: 1440, innerHeight: 1000 });

		// A list of cards that ends right behind the card doesn't count: only the window's edge does.
		at(680, 640);
		expect(opened()).toEqual({ x: 826, y: 680 });
		// The list scrolls: the panel stays beside its card. Closed, it listens no more.
		at(680, 540);
		document.dispatchEvent(new Event('scroll'));
		expect(page.tipAt()).toEqual({ x: 826, y: 580 });
		closed();
		at(680, 440);
		document.dispatchEvent(new Event('scroll'));
		expect(page.tipAt()).toEqual({ x: 826, y: 580 });

		// No room to the right: on the card's left. The last row: as low as the whole panel still fits.
		at(1200, 900);
		expect(opened()).toEqual({ x: 904, y: 712 });
		closed();
		// Room on neither side, and a card partly above the window: kept inside it.
		sized({ innerWidth: 390, innerHeight: 844 });
		at(200, -100);
		expect(opened()).toEqual({ x: 8, y: 8 });
		sized(size);
	});

	it('says when no store has a piece, what is still to come from suppliers, and where to order more (co-hover)', () => {
		const online = mountCard({ stock: 0 }, null, '');
		// Not read yet: no verdict.
		expect(online.page.noneAnywhere()).toBe(false);
		const none = [{ variantId: 'v1', locationId: 'bar', free: 0, held: 0, inOrders: 0 }];
		online.page.cardStock.set(stockView({ at: null, stock: none }));
		expect([online.page.noneAnywhere(), online.page.onOrder(), online.page.mayOrderMore()]).toEqual([
			true,
			0,
			false,
		]);
		online.page.cardStock.set(
			stockView({
				at: null,
				stock: none,
				onOrder: [
					{ variantId: 'v2', quantity: 3 },
					{ variantId: 'v1', quantity: 12 },
				],
			}),
		);
		expect(online.page.onOrder()).toBe(12);
		// A store with a free piece lists it instead.
		online.page.cardStock.set(stockView({ at: null }));
		expect(online.page.noneAnywhere()).toBe(false);

		granted = ['purchase_order.create'];
		expect(mountCard({ stock: 0 }, null, '').page.mayOrderMore()).toBe(true);
	});

	it('never opens the panel for a card in stock or while its menu is open, and a failed read says so', async () => {
		vi.useFakeTimers();
		const inStock = mountCard({ stock: 5 });
		inStock.page.enter();
		vi.advanceTimersByTime(500);
		expect(inStock.page.tipOpen()).toBe(false);

		const { page } = mountCard();
		page.menu(new MouseEvent('contextmenu', { clientX: 10, clientY: 10 }));
		page.enter();
		vi.advanceTimersByTime(500);
		expect(page.tipOpen()).toBe(false);

		orders.cardStock.mockImplementation(() => throwError(() => new Error('down')));
		const failed = mountCard();
		failed.page.enter();
		await vi.advanceTimersByTimeAsync(200);
		expect(failed.page.tipOpen()).toBe(true);
		expect(failed.page.cardStock()).toBeNull();
		expect(failed.page.stockFailed()).toBe(true);
		expect(failed.page.noneAnywhere()).toBe(false);
	});

	it('opens its menu on right-click or a long press, kept on screen, and closes it on a click away or Escape', () => {
		vi.useFakeTimers();
		const { page } = mountCard();
		const event = new MouseEvent('contextmenu', { clientX: 5000, clientY: 5000, cancelable: true });
		page.tipOpen.set(true);
		page.menu(event);
		expect(event.defaultPrevented).toBe(true);
		expect(page.tipOpen()).toBe(false);
		expect(page.menuAt()).toEqual({ x: window.innerWidth - 270, y: window.innerHeight - 150 });
		// The click that ends the press is not a click away.
		page.closeMenu(new MouseEvent('click'));
		expect(page.menuAt()).not.toBeNull();
		vi.advanceTimersByTime(500);
		page.closeMenu(new MouseEvent('click'));
		expect(page.menuAt()).toBeNull();

		page.press({ pointerType: 'mouse', clientX: 1, clientY: 1 } as PointerEvent);
		vi.advanceTimersByTime(600);
		expect(page.menuAt()).toBeNull();
		page.press({ pointerType: 'touch', clientX: 20, clientY: 30 } as PointerEvent);
		page.release();
		vi.advanceTimersByTime(600);
		expect(page.menuAt()).toBeNull();
		page.press({ pointerType: 'touch', clientX: 20, clientY: 30 } as PointerEvent);
		vi.advanceTimersByTime(550);
		expect(page.menuAt()).toEqual({ x: 20, y: 30 });

		page.tipOpen.set(true);
		page.closeMenu(new KeyboardEvent('keydown', { key: 'Escape' }));
		expect(page.menuAt()).toBeNull();
		expect(page.tipOpen()).toBe(false);
		page.menuAt.set({ x: 1, y: 1 });
		page.closeMenu();
		expect(page.menuAt()).toBeNull();
		page.ngOnDestroy();
	});

	it('opens Stock in every location, toasts what was sent once it closes, and reads the cards again', async () => {
		popupInstance = { start: vi.fn(async () => undefined) };
		const { page } = mountCard();
		page.cardStock.set(stockView());
		popupAnswer = 1;
		page.askFrom('bar');
		await vi.waitFor(() => expect(notifier.showSuccess).toHaveBeenCalledWith('tr_request_sent_one'));
		expect(modals.open).toHaveBeenCalledWith(OrderStockPopup, expect.objectContaining({ size: 'xl' }));
		expect(popupInstance['start']).toHaveBeenCalledWith({
			productId: 'p1',
			at: 'mad',
			variantId: 'v1',
			stock: expect.objectContaining({ title: 'Maroon silk' }),
			ask: { bar: 1 },
		});
		await vi.waitFor(() => expect(queries.invalidateQueries).toHaveBeenCalledTimes(3));
		expect(page.cardStock()).toBeNull();

		popupAnswer = 3;
		await page.openStock();
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('tr_requests_sent(3)');
		expect((popupInstance['start'] as ReturnType<typeof vi.fn>).mock.lastCall?.[0]).not.toHaveProperty('ask');

		notifier.showSuccess.mockClear();
		popupAnswer = new Error('closed');
		await page.openStock();
		expect(notifier.showSuccess).not.toHaveBeenCalled();
	});

	it('asks a metre of fabric from the panel’s store', async () => {
		popupInstance = { start: vi.fn(async () => undefined) };
		const { page } = mountCard({ soldBy: 'metre' });
		page.askFrom('hin');
		await vi.waitFor(() => expect(popupInstance['start']).toHaveBeenCalled());
		expect((popupInstance['start'] as ReturnType<typeof vi.fn>).mock.lastCall?.[0].ask).toEqual({ hin: 10 });
	});

	it('requests stock for its store through Transfers › Request stock, found by SKU or else by title', async () => {
		const to = { set: vi.fn() };
		popupInstance = { start: vi.fn(), to };
		const item = { variantId: 'v1', sku: 'ST-1' };
		transfers.stock.mockImplementation(() => of({ items: [{ variantId: 'v9' }, item], reach: ['mad'] }));
		popupAnswer = { id: 'tr1' };
		const { page } = mountCard();
		page.menuAt.set({ x: 1, y: 1 });
		await page.requestHere();
		expect(page.menuAt()).toBeNull();
		expect(transfers.stock).toHaveBeenCalledWith({ search: 'ST-1', pageSize: 25 });
		expect(modals.open).toHaveBeenCalledWith(RequestPopup, expect.objectContaining({ size: 'lg' }));
		expect(popupInstance['start']).toHaveBeenCalledWith({ view: expect.anything(), item });
		expect(to.set).toHaveBeenCalledWith('mad');
		expect(queries.invalidateQueries).toHaveBeenCalledTimes(3);

		// Not in reach: the popup keeps its own choice; closed without sending: nothing is read again.
		vi.clearAllMocks();
		orders.cardStock.mockImplementation(() => of(stockView({ requestFor: 'kan' })));
		transfers.stock.mockImplementation(() => of({ items: [{ variantId: 'v9' }], reach: ['mad'] }));
		popupAnswer = new Error('closed');
		const other = mountCard();
		await other.page.requestHere();
		expect(popupInstance['start']).toHaveBeenCalledWith({ view: expect.anything(), item: null });
		expect(to.set).not.toHaveBeenCalled();
		expect(queries.invalidateQueries).not.toHaveBeenCalled();

		// No stock answer and no request place: the title is searched.
		vi.clearAllMocks();
		orders.cardStock.mockImplementation(() => throwError(() => new Error('down')));
		transfers.stock.mockImplementation(() => of({ items: [{ variantId: 'v1' }], reach: [] }));
		popupAnswer = null;
		const unread = mountCard({ variantId: 'v7' });
		await unread.page.requestHere();
		expect(transfers.stock).toHaveBeenCalledWith({ search: 'Maroon silk', pageSize: 25 });
		expect(to.set).not.toHaveBeenCalled();

		// The variant isn't among the stock's variants either: the title again.
		vi.clearAllMocks();
		orders.cardStock.mockImplementation(() => of(stockView()));
		const unknown = mountCard({ variantId: 'v8' });
		await unknown.page.requestHere();
		expect(transfers.stock).toHaveBeenCalledWith({ search: 'Maroon silk', pageSize: 25 });
	});

	it('asks one shop that doesn’t ship for the shipping place the server names (picture 11)', async () => {
		const online = mountCard({ stock: 0 }, null, '');
		// Not read yet, then read: Barasat is where it goes, by name.
		expect(online.page.requestPlace()).toBeNull();
		online.page.cardStock.set(stockView({ at: null, requestFor: 'bar' }));
		expect(online.page.requestPlace()).toBe('Barasat');
		// The reader works at no place that ships online orders, or the place isn't in the list.
		online.page.cardStock.set(stockView({ at: null, requestFor: null }));
		expect(online.page.requestPlace()).toBeNull();
		online.page.cardStock.set(stockView({ at: null, requestFor: 'gone' }));
		expect(online.page.requestPlace()).toBeNull();
		// Never at a counter, nor without Transfers › Request stock.
		const counter = mountCard();
		counter.page.cardStock.set(stockView());
		expect(counter.page.requestPlace()).toBeNull();
		granted = [];
		const reader = mountCard({ stock: 0 }, null, '');
		reader.page.cardStock.set(stockView({ at: null, requestFor: 'bar' }));
		expect(reader.page.requestPlace()).toBeNull();
	});

	it('opens Request stock from the shop whose link was pressed, and keeps the popup’s own choice otherwise', async () => {
		granted = ['transfer.create'];
		const to = Object.assign(
			vi.fn(() => 'bar'),
			{ set: vi.fn() },
		);
		const from = { set: vi.fn() };
		popupInstance = { start: vi.fn(), to, from };
		popupAnswer = null;
		orders.cardStock.mockImplementation(() => of(stockView({ at: null, requestFor: 'bar' })));
		transfers.stock.mockImplementation(() =>
			of({ items: [{ variantId: 'v1' }], reach: ['bar'], locations: [{ id: 'bar' }, { id: 'hin' }] }),
		);
		const { page } = mountCard({ stock: 0 }, null, '');
		page.requestFrom('hin');
		await vi.waitFor(() => expect(from.set).toHaveBeenCalledWith('hin'));
		expect(to.set).toHaveBeenCalledWith('bar');

		// The place asked for itself, or a shop the popup doesn't list: the popup picks the one with the most free.
		from.set.mockClear();
		await page.requestHere('bar');
		await page.requestHere('gone');
		expect(modals.open).toHaveBeenCalledTimes(3);
		expect(from.set).not.toHaveBeenCalled();
	});

	it('keeps a long press through a finger’s tremble, and gives it up once the finger scrolls', () => {
		vi.useFakeTimers();
		const { page } = mountCard();
		const touch = (clientX: number, clientY: number) =>
			({ pointerType: 'touch', clientX, clientY }) as PointerEvent;
		page.moved(touch(200, 200));
		page.press(touch(20, 30));
		page.moved(touch(26, 34));
		vi.advanceTimersByTime(550);
		expect(page.menuAt()).toEqual({ x: 20, y: 30 });
		page.menuAt.set(null);
		page.press(touch(20, 30));
		page.moved(touch(20, 41));
		vi.advanceTimersByTime(600);
		expect(page.menuAt()).toBeNull();
	});

	it('opens nothing when the item can’t be found or the stock list fails', async () => {
		const { page } = mountCard();
		await page.requestHere();
		expect(modals.open).not.toHaveBeenCalled();
		transfers.stock.mockImplementation(() => throwError(() => new Error('down')));
		await page.requestHere();
		expect(modals.open).not.toHaveBeenCalled();
	});
});

describe('Stock in every location (§8)', () => {
	it('starts on the card’s variant (else the first), reads the stock when the panel hadn’t, and says a failed read', async () => {
		const { page } = mountPopupWithActive();
		await page.start({ productId: 'p1', at: 'mad', variantId: 'v2', stock: stockView() });
		expect(orders.cardStock).not.toHaveBeenCalled();
		expect(page.variantId()).toBe('v2');
		expect(page.sku()).toBe('ST-2');

		const read = mountPopupWithActive();
		await read.page.start({ productId: 'p1', at: null, variantId: 'zz', ask: { bar: 2 } });
		expect(orders.cardStock).toHaveBeenCalledWith('p1', null);
		expect(read.page.variantId()).toBe('v1');
		expect(read.page.ask()).toEqual({ bar: 2 });

		const empty = mountPopupWithActive();
		await empty.page.start({ productId: 'p1', at: null, variantId: null, stock: stockView({ variants: [] }) });
		expect(empty.page.variantId()).toBe('');
		expect(empty.page.sku()).toBe('');

		orders.cardStock.mockImplementation(() => throwError(() => new Error('down')));
		const failed = mountPopupWithActive();
		await failed.page.start({ productId: 'p1', at: 'mad', variantId: 'v1' });
		expect(failed.page.error()).toBe('ord_action_failed');
		expect(failed.page.rows()).toEqual([]);
		expect(failed.page.soldBy()).toBe('piece');
	});

	it('lists your store first, then the most free, each with its kind, and who may be asked', async () => {
		const { page } = mountPopupWithActive();
		await page.start({ productId: 'p1', at: 'mad', variantId: 'v1', stock: stockView() });
		const rows = page.rows();
		expect(rows.map((row) => [row.id, row.free, row.askable])).toEqual([
			['mad', 0, false],
			['bar', 30, true],
			['hin', 6, true],
			['aga', 6, true],
			['kan', 0, false],
		]);
		expect(rows[0]).toMatchObject({
			here: true,
			held: 1,
			inOrders: 2,
			kind: 'location_store · ord_stock_this_counter',
		});
		expect(rows[1]?.kind).toBe('location_warehouse · ord_stock_ships_online');
		expect(rows[3]?.kind).toBe('location_store · ord_stock_branch_invoice(Tripura)');
		expect(page.canAsk()).toBe(true);
		expect(page.requestLabel()).toBe('tr_request_stock');

		// Online: the place a request asks stock for is "you", named as one that ships online (picture 11); no counter
		// words; the variant's missing rows read 0.
		const online = mountPopupWithActive();
		await online.page.start({
			productId: 'p1',
			at: null,
			variantId: 'v2',
			stock: stockView({ at: null, requestFor: 'bar' }),
		});
		expect(online.page.rows()[0]).toMatchObject({
			id: 'bar',
			here: true,
			kind: 'location_warehouse · ord_stock_ships_online',
			free: 4,
		});
		expect(online.page.rows()[1]).toMatchObject({ held: 0, inOrders: 0, free: 0 });
	});

	it('needs Request stock and somewhere to ask for', async () => {
		granted = [];
		const { page } = mountPopupWithActive();
		await page.start({ productId: 'p1', at: 'mad', variantId: 'v1', stock: stockView() });
		expect(page.canAsk()).toBe(false);
		expect(page.rows().some((row) => row.askable)).toBe(false);
		granted = ['transfer.create'];
		const nowhere = mountPopupWithActive();
		await nowhere.page.start({
			productId: 'p1',
			at: null,
			variantId: 'v1',
			stock: stockView({ at: null, requestFor: null }),
		});
		expect(nowhere.page.canAsk()).toBe(false);
	});

	it('caps each box at the store’s free stock, in pieces or metres, and names the request', async () => {
		const { page } = mountPopupWithActive();
		await page.start({ productId: 'p1', at: 'mad', variantId: 'v1', stock: stockView() });
		const [, bar, hin] = page.rows();
		if (!bar || !hin) throw new Error('rows');
		page.type(bar, '50');
		expect(page.shown(bar)).toBe('30');
		page.type(bar, 'abc');
		expect(page.ask()['bar']).toBe(0);
		page.type(bar, '2.7 pcs');
		expect(page.ask()['bar']).toBe(2);
		page.step(bar, -1);
		page.step(bar, -1);
		page.step(bar, -1);
		expect(page.ask()['bar']).toBe(0);
		page.step(hin, 1);
		expect(page.shown(bar)).toBe('0');
		expect(page.requestLabel()).toBe('ord_stock_request_one(1|Hindustan Park)');
		page.step(bar, 1);
		expect(page.requestLabel()).toBe('ord_stock_request_many(2)');
		page.ask.update((ask) => ({ ...ask, bar: 99 }));
		expect(page.asking().find((a) => a.row.id === 'bar')?.quantity).toBe(30);
		page.pickVariant('v2');
		expect(page.variantId()).toBe('v2');
		expect(page.ask()).toEqual({});

		const metres = mountPopupWithActive();
		await metres.page.start({
			productId: 'p1',
			at: 'mad',
			variantId: 'v1',
			stock: stockView({ soldBy: 'metre' }),
		});
		const row = metres.page.rows()[1];
		if (!row) throw new Error('row');
		metres.page.type(row, '1.25');
		expect(metres.page.ask()['bar']).toBe(13);
		expect(metres.page.shown(row)).toBe('1.3');
		metres.page.step(row, 1);
		expect(metres.page.ask()['bar']).toBe(23);
		expect(metres.page.text(25)).toBe('unit_metres(2.5)');
		const none = metres.page.rows()[4];
		if (!none) throw new Error('row');
		expect(metres.page.shown(none)).toBe('0');
	});

	it('sends one request per store; all sent closes with the count', async () => {
		const { page } = mountPopupWithActive();
		await page.start({ productId: 'p1', at: 'mad', variantId: 'v1', stock: stockView(), ask: { bar: 2, hin: 1 } });
		transfers.requestEach.mockImplementation(async (writes: unknown[]) =>
			writes.map((write) => ({ write, sent: { id: 'tr' }, problem: null })),
		);
		await page.send();
		expect(transfers.requestEach).toHaveBeenCalledWith([
			{
				fromLocationId: 'bar',
				toLocationId: 'mad',
				lines: [{ variantId: 'v1', quantity: 2 }],
				neededBy: null,
				forOrderId: null,
				note: '',
			},
			expect.objectContaining({ fromLocationId: 'hin', lines: [{ variantId: 'v1', quantity: 1 }] }),
		]);
		expect(active.close).toHaveBeenCalledWith(2);
		expect(page.busy()).toBe(false);
	});

	it('keeps the refused stores asked with their reasons and says what went', async () => {
		const { page } = mountPopupWithActive();
		await page.start({
			productId: 'p1',
			at: 'mad',
			variantId: 'v1',
			stock: stockView(),
			ask: { bar: 2, hin: 1, aga: 1 },
		});
		const answer = (sentIds: string[], problems: Record<string, string | null>) =>
			transfers.requestEach.mockImplementation(async (writes: unknown[]) =>
				(writes as { fromLocationId: string }[]).map((write) => ({
					write,
					sent: sentIds.includes(write.fromLocationId) ? { id: 'tr' } : null,
					problem: sentIds.includes(write.fromLocationId) ? null : (problems[write.fromLocationId] ?? null),
				})),
			);
		answer(['bar'], { hin: 'transfer_same_location' });
		await page.send();
		expect(active.close).not.toHaveBeenCalled();
		expect(page.sentNote()).toBe('tr_request_sent_one');
		expect(page.ask()).toEqual({ hin: 1, aga: 1 });
		expect(page.problems()).toEqual([
			{ place: 'Hindustan Park', key: 'tr_problem_transfer_same_location', params: {} },
			{ place: 'Agartala', key: 'something_went_wrong_please_try_again', params: {} },
		]);

		answer([], { hin: 'boom' });
		await page.send();
		expect(page.sentNote()).toBe('');

		page.ask.set({ bar: 1, hin: 1, aga: 1 });
		answer(['bar', 'hin'], {});
		await page.send();
		expect(page.sentNote()).toBe('tr_requests_sent(2)');
	});

	it('names a refused store it no longer lists by nothing, and sends nothing while busy, empty or nowhere to ask for', async () => {
		const { page } = mountPopupWithActive();
		await page.send();
		expect(transfers.requestEach).not.toHaveBeenCalled();
		await page.start({ productId: 'p1', at: 'mad', variantId: 'v1', stock: stockView() });
		await page.send();
		expect(transfers.requestEach).not.toHaveBeenCalled();
		page.ask.set({ bar: 1 });
		page.busy.set(true);
		await page.send();
		expect(transfers.requestEach).not.toHaveBeenCalled();
		page.busy.set(false);
		transfers.requestEach.mockImplementation(async () => [
			{ write: { fromLocationId: 'gone' }, sent: null, problem: 'boom' },
		]);
		await page.send();
		expect(page.problems()[0]?.place).toBe('');

		const nowhere = mountPopupWithActive();
		await nowhere.page.start({
			productId: 'p1',
			at: null,
			variantId: 'v1',
			stock: stockView({ at: null, requestFor: null }),
			ask: { bar: 1 },
		});
		await nowhere.page.send();
		expect(transfers.requestEach).toHaveBeenCalledTimes(1);
	});
});

function mountPopupWithActive() {
	configure();
	TestBed.overrideComponent(OrderStockPopup, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(OrderStockPopup);
	return { fixture, page: fixture.componentInstance };
}

describe('a counter’s variant popup and the card stock route (§8)', () => {
	it('reads each variant’s stock at the counter’s store, and none online', async () => {
		configure();
		TestBed.overrideComponent(OrderVariantPopup, { set: { imports: [], template: '' } });
		const popup = TestBed.createComponent(OrderVariantPopup).componentInstance;
		await popup.start(card(), 'INR', null, 'mad');
		expect(orders.variantChoices).toHaveBeenLastCalledWith('p1', { currency: 'INR', at: 'mad' });
		expect(popup.soldAlready()).toBe(false);
		// Sold on a leaf of a paper book already: a variant with none left can still be added.
		await popup.start(card(), 'INR', null, 'mad', true);
		expect(popup.soldAlready()).toBe(true);
		await popup.start(card(), 'INR', 'biz_1');
		expect(orders.variantChoices).toHaveBeenLastCalledWith('p1', { currency: 'INR', businessId: 'biz_1' });
	});

	it('says each variant’s stock and price in the reader’s language, and why the list could not be read', async () => {
		configure();
		TestBed.overrideComponent(OrderVariantPopup, { set: { imports: [], template: '' } });
		const popup = TestBed.createComponent(OrderVariantPopup).componentInstance;
		await popup.start(card(), 'INR', null);
		const row = (over: object) => ({ stock: 1, price: 1_25_000, ...over }) as never;
		expect(popup.stock(row({}), { soldBy: 'piece' } as never)).toBe('ord_card_one_left');
		expect(popup.stock(row({ stock: 25 }), { soldBy: 'metre' } as never)).toBe('ord_card_metres(2.5)');
		expect(popup.price(row({}))).toContain('1,25,000');
		expect(popup.price(row({ price: null }))).toMatch(/0/);
		lang = 'bn';
		// Bengali screens keep English digits (owner, 8 Nov 2026).
		expect(popup.price(row({}))).toContain('1,25,000');
		orders.variantChoices.mockImplementationOnce(() =>
			throwError(() => ({ error: { message: 'This product is no longer sold.' } })),
		);
		await popup.start(card(), 'INR', null);
		expect(popup.error()).toBe('This product is no longer sold.');
	});

	it('asks for a card’s stock in every location, with the counter’s store when there is one', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(OrdersGateway);
		const http = TestBed.inject(HttpTestingController);
		gateway.cardStock('p/1', 'mad').subscribe();
		gateway.cardStock('p1', null).subscribe();
		const base = `${runtimeConfig.apiUrl}/admin/orders/cards`;
		http.expectOne(`${base}/p%2F1/stock?at=mad`).flush({});
		http.expectOne(`${base}/p1/stock`).flush({});
		http.verify();
	});
});
