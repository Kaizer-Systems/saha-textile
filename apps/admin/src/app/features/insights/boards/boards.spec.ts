import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, NEVER, type Observable, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { INSIGHT_KEYS, InsightsGateway } from '@core/insights/insights.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { WIDGETS } from '../widgets';
import { BOARD_DATES, boardRequest, CARD_SIZES, InsBoards, MAX_CARDS, SHOP_SCREEN_MS } from './boards';

import type { InsightBoard, InsightBoardCard } from '@saha-textile/contracts';

/** Insights › My boards (brief B2): which board shows, saving changes, sharing and the Shop screen. */

const cardA: InsightBoardCard = { id: 'c1', widget: 'E2', chartId: null, size: 'm' };
const cardB: InsightBoardCard = { id: 'c2', widget: null, chartId: 'ch1', size: 'l' };

const board = (over: Partial<InsightBoard> = {}): InsightBoard => ({
	id: 'b1',
	name: 'Morning',
	cards: [cardA, cardB],
	dates: 'page',
	openTo: 'me',
	roleIds: ['r1'],
	ownerId: 'u1',
	ownerName: 'Asha',
	mine: true,
	home: false,
	revision: 2,
	createdAt: '2026-11-01T00:00:00.000Z',
	updatedAt: '2026-11-01T00:00:00.000Z',
	...over,
});

const chart = { id: 'ch1', name: 'Best sellers by kind' };

interface Options {
	template?: string;
	query?: Record<string, string>;
	boards?: () => Observable<unknown>;
	charts?: () => Observable<unknown>;
	saveBoard?: (id: string | null, body: Record<string, unknown>) => Observable<unknown>;
	deleteBoard?: () => Observable<unknown>;
}

function setup(options: Options = {}) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const gateway = {
		boards: vi.fn(
			options.boards ?? (() => of({ items: [board(), board({ id: 'b2', name: 'Evening', home: true })] })),
		),
		charts: vi.fn(options.charts ?? (() => of({ items: [chart] }))),
		saveBoard: vi.fn(
			options.saveBoard ??
				((id: string | null, body: Record<string, unknown>) =>
					of(board({ ...(body as Partial<InsightBoard>), id: id ?? 'b9' }))),
		),
		deleteBoard: vi.fn(options.deleteBoard ?? (() => of(undefined))),
	};
	const roles = { list: vi.fn(() => of({ items: [{ id: 'r1', key: 'manager', label: 'Store manager' }] })) };
	const transloco = {
		translate: vi.fn((key: string, params?: Record<string, unknown>) =>
			params ? `${key} ${JSON.stringify(params)}` : key,
		),
		langChanges$: new BehaviorSubject('en'),
		getActiveLang: () => 'en',
		selectTranslation: () => new BehaviorSubject({}),
	};
	const route = { snapshot: { queryParamMap: convertToParamMap(options.query ?? {}) } };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideRouter([]),
			provideTanStackQuery(client),
			{ provide: ActivatedRoute, useValue: route },
			{ provide: InsightsGateway, useValue: gateway },
			{ provide: AdminRolesGateway, useValue: roles },
			{ provide: NotificationService, useValue: notifier },
			{ provide: TranslocoService, useValue: transloco },
		],
	});
	TestBed.overrideComponent(InsBoards, { set: { imports: [], template: options.template ?? '' } });
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const fixture = TestBed.createComponent(InsBoards);
	fixture.detectChanges();
	const invalidate = vi.spyOn(client, 'invalidateQueries');
	return { fixture, page: fixture.componentInstance, gateway, roles, notifier, navigate, client, route, invalidate };
}

const loaded = async (page: InsBoards) => {
	await vi.waitFor(() => expect(page.boards.data()).toBeDefined());
	await vi.waitFor(() => expect(page.charts.data()).toBeDefined());
};

const at = (box: Partial<DOMRect>) =>
	({ currentTarget: { getBoundingClientRect: () => box } }) as unknown as MouseEvent;

/** Gives the page a full-screen element (or none) and an exit, put back after each test. */
const fullscreen = (() => {
	let current: Element | null = null;
	const exit = vi.fn(() => Promise.resolve());
	return {
		exit,
		install() {
			Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => current });
			Object.defineProperty(document, 'exitFullscreen', { configurable: true, writable: true, value: exit });
		},
		set(element: Element | null) {
			current = element;
		},
		remove() {
			current = null;
			exit.mockClear();
			delete (document as unknown as Record<string, unknown>)['fullscreenElement'];
			delete (document as unknown as Record<string, unknown>)['exitFullscreen'];
		},
	};
})();

describe('My boards', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		fullscreen.remove();
	});

	it('offers the dates, sizes and limits the brief sets', () => {
		expect(BOARD_DATES[0]).toBe('page');
		expect(CARD_SIZES).toEqual(['s', 'm', 'l', 'xl']);
		expect(SHOP_SCREEN_MS).toBe(300_000);
		expect(MAX_CARDS).toBe(40);
	});

	it('builds a save from the board as it is, with the fields changed', () => {
		const b = board();
		expect(boardRequest(b)).toEqual({
			name: 'Morning',
			cards: [cardA, cardB],
			dates: 'page',
			openTo: 'me',
			roleIds: ['r1'],
			home: false,
			revision: 2,
		});
		expect(boardRequest(b, { name: 'Night', home: true })).toMatchObject({
			name: 'Night',
			home: true,
			revision: 2,
		});
	});

	it('shows the board chosen, else the person’s home board, else the first, else none', async () => {
		const { page, client } = setup({
			query: { board: 'b3' },
			boards: () =>
				of({ items: [board(), board({ id: 'b2', home: true }), board({ id: 'b3', home: true, mine: false })] }),
		});
		expect(page.board()).toBeNull();
		await loaded(page);
		expect(page.chosen()).toBe('b3');
		expect(page.board()?.id).toBe('b3');
		page.chosen.set(null);
		expect(page.board()?.id).toBe('b2');
		client.setQueryData(INSIGHT_KEYS.boards, { items: [board(), board({ id: 'b3', home: true, mine: false })] });
		await vi.waitFor(() => expect(page.board()?.id).toBe('b1'));
		client.setQueryData(INSIGHT_KEYS.boards, { items: [] });
		await vi.waitFor(() => expect(page.board()).toBeNull());
	});

	it('reads the page’s dates, or the board’s own preset in their place', async () => {
		const { fixture, page, client } = setup({ boards: () => of({ items: [] }) });
		fixture.componentRef.setInput('params', { preset: 'custom', from: '2026-11-01', to: '2026-11-05', kind: 'k1' });
		await loaded(page);
		expect(page.boardParams()).toEqual({ preset: 'custom', from: '2026-11-01', to: '2026-11-05', kind: 'k1' });
		client.setQueryData(INSIGHT_KEYS.boards, { items: [board()] });
		await vi.waitFor(() => expect(page.board()?.id).toBe('b1'));
		expect(page.boardParams()).toEqual({ preset: 'custom', from: '2026-11-01', to: '2026-11-05', kind: 'k1' });
		client.setQueryData(INSIGHT_KEYS.boards, { items: [board({ dates: 'this_month' })] });
		await vi.waitFor(() =>
			expect(page.boardParams()).toEqual({
				preset: 'this_month',
				from: null,
				to: null,
				season: null,
				kind: 'k1',
			}),
		);
	});

	it('puts the chosen board in the address', () => {
		const { page, navigate, route } = setup();
		page.choose('b2');
		expect(page.chosen()).toBe('b2');
		expect(navigate).toHaveBeenCalledWith([], {
			relativeTo: route,
			queryParams: { board: 'b2' },
			queryParamsHandling: 'merge',
			replaceUrl: true,
		});
	});

	it('loads the roles only while a board shared with roles has its settings open', async () => {
		const { fixture, page, roles, client } = setup();
		await loaded(page);
		page.settingsOpen.set(true);
		fixture.detectChanges();
		expect(roles.list).not.toHaveBeenCalled();
		client.setQueryData(INSIGHT_KEYS.boards, { items: [board({ openTo: 'roles' })] });
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.roleList.data()?.items).toHaveLength(1));
		expect(roles.list).toHaveBeenCalledTimes(1);
	});

	it('saves a change into the list, and keeps the list when it had not loaded', async () => {
		const { page, gateway, client } = setup();
		await loaded(page);
		const saved = await page.save(board(), { name: 'Renamed' });
		expect(saved?.name).toBe('Renamed');
		expect(gateway.saveBoard).toHaveBeenCalledWith('b1', expect.objectContaining({ name: 'Renamed', revision: 2 }));
		expect(
			(client.getQueryData(INSIGHT_KEYS.boards) as { items: InsightBoard[] }).items.map((item) => item.name),
		).toEqual(['Renamed', 'Evening']);
		expect(page.busy()).toBe(false);

		const empty = setup({ boards: () => NEVER });
		await empty.page.save(board(), { home: true });
		expect(empty.client.getQueryData(INSIGHT_KEYS.boards)).toEqual({ items: [] });
	});

	it('reads the boards again when someone else changed the board, and says other failures plainly', async () => {
		const stale = setup({ saveBoard: () => throwError(() => new HttpErrorResponse({ status: 409 })) });
		expect(await stale.page.save(board(), { name: 'x' })).toBeNull();
		expect(stale.notifier.showError).toHaveBeenCalledWith('ins_board_changed');
		expect(stale.invalidate).toHaveBeenCalledWith({ queryKey: INSIGHT_KEYS.boards });
		expect(stale.page.busy()).toBe(false);

		const down = setup({ saveBoard: () => throwError(() => new HttpErrorResponse({ status: 500 })) });
		await down.page.save(board(), { name: 'x' });
		expect(down.notifier.showError).toHaveBeenCalledWith('ins_save_failed');
		expect(down.invalidate).not.toHaveBeenCalled();

		const broken = setup({ saveBoard: () => throwError(() => new Error('offline')) });
		await broken.page.save(board(), { name: 'x' });
		expect(broken.notifier.showError).toHaveBeenCalledWith('ins_save_failed');
	});

	it('creates a board, opens it with its settings, or says it could not', async () => {
		const { page, gateway, invalidate, navigate } = setup();
		await page.create();
		expect(gateway.saveBoard).toHaveBeenCalledWith(null, {
			name: 'ins_new_board_name',
			cards: [],
			dates: 'page',
			openTo: 'me',
			roleIds: [],
			home: false,
		});
		expect(invalidate).toHaveBeenCalledWith({ queryKey: INSIGHT_KEYS.boards });
		expect(page.chosen()).toBe('b9');
		expect(page.settingsOpen()).toBe(true);
		expect(navigate).toHaveBeenCalled();

		const failing = setup({ saveBoard: () => throwError(() => new Error('down')) });
		await failing.page.create();
		expect(failing.notifier.showError).toHaveBeenCalledWith('ins_save_failed');
		expect(failing.page.settingsOpen()).toBe(false);
	});

	it('deletes a board only once confirmed, and says when it could not', async () => {
		const confirm = vi.spyOn(document.defaultView as Window, 'confirm').mockReturnValue(false);
		const { page, gateway, invalidate } = setup();
		page.chosen.set('b1');
		page.settingsOpen.set(true);
		await page.remove(board());
		expect(confirm).toHaveBeenCalledWith(`ins_board_delete_confirm ${JSON.stringify({ name: 'Morning' })}`);
		expect(gateway.deleteBoard).not.toHaveBeenCalled();

		confirm.mockReturnValue(true);
		await page.remove(board());
		expect(gateway.deleteBoard).toHaveBeenCalledWith('b1');
		expect(page.chosen()).toBeNull();
		expect(page.settingsOpen()).toBe(false);
		expect(invalidate).toHaveBeenCalledWith({ queryKey: INSIGHT_KEYS.boards });

		const failing = setup({ deleteBoard: () => throwError(() => new Error('down')) });
		await failing.page.remove(board());
		expect(failing.notifier.showError).toHaveBeenCalledWith('ins_save_failed');
	});

	it('moves, resizes and takes cards off', () => {
		const { page, gateway } = setup();
		page.drop(board(), { previousIndex: 1, currentIndex: 1 } as never);
		expect(gateway.saveBoard).not.toHaveBeenCalled();
		page.drop(board(), { previousIndex: 1, currentIndex: 0 } as never);
		expect(gateway.saveBoard).toHaveBeenLastCalledWith('b1', expect.objectContaining({ cards: [cardB, cardA] }));
		page.resize(board(), cardA, 'xl');
		expect(gateway.saveBoard).toHaveBeenLastCalledWith(
			'b1',
			expect.objectContaining({ cards: [{ ...cardA, size: 'xl' }, cardB] }),
		);
		page.removeCard(board(), cardB);
		expect(gateway.saveBoard).toHaveBeenLastCalledWith('b1', expect.objectContaining({ cards: [cardA] }));
	});

	it('offers every chart the person may see under ＋ Add, then their built charts', async () => {
		const early = setup({ charts: () => NEVER });
		early.page.openAdd(at({ left: 10, top: 20 }));
		const all = early.page.adding();
		expect(all?.x).toBe(10);
		expect(all?.y).toBe(20);
		expect(all?.items).toHaveLength(WIDGETS.length - 1);
		expect(all?.items).not.toContainEqual(expect.objectContaining({ key: 'widget:E1' }));
		expect(all?.items[0]).toEqual({ key: 'widget:E2', icon: 'ri-bar-chart-2-line', label: 'ins_e2_title' });
		expect(all?.items).toContainEqual({ key: 'widget:D9', icon: 'ri-line-chart-line', label: 'ins_d9_title' });
		expect(all?.items).not.toContain('divider');
		expect(early.page.chartName('ch1')).toBe('ins_chart_gone');

		const { fixture, page } = setup();
		fixture.componentRef.setInput('access', { cost: false, accounts: false });
		await loaded(page);
		page.openAdd(at({ left: 0, top: 0 }));
		const items = page.adding()?.items ?? [];
		expect(items).not.toContainEqual(expect.objectContaining({ key: 'widget:D9' }));
		expect(items.at(-2)).toBe('divider');
		expect(items.at(-1)).toEqual({
			key: 'chart:ch1',
			icon: 'ri-artboard-line',
			label: 'ins_built_chart',
			text: 'Best sellers by kind',
		});

		const none = setup({ charts: () => of({ items: [] }) });
		await loaded(none.page);
		none.page.openAdd(at({ left: 0, top: 0 }));
		expect(none.page.adding()?.items).not.toContain('divider');
	});

	it('adds a ready-made or a built chart, up to forty cards', () => {
		const { page, gateway, notifier } = setup();
		page.adding.set({ x: 0, y: 0, items: [] });
		page.add(board(), 'widget:E5');
		expect(page.adding()).toBeNull();
		const first = gateway.saveBoard.mock.calls.at(-1)?.[1] as { cards: InsightBoardCard[] };
		expect(first.cards.at(-1)).toEqual({
			id: expect.stringMatching(/^card-[0-9a-z]+$/),
			widget: 'E5',
			chartId: null,
			size: 'm',
		});
		page.add(board(), 'chart:ch7');
		const second = gateway.saveBoard.mock.calls.at(-1)?.[1] as { cards: InsightBoardCard[] };
		expect(second.cards.at(-1)).toMatchObject({ widget: null, chartId: 'ch7', size: 'm' });

		const full = board({ cards: Array.from({ length: MAX_CARDS }, (_, index) => ({ ...cardA, id: `c${index}` })) });
		gateway.saveBoard.mockClear();
		page.add(full, 'widget:E3');
		expect(gateway.saveBoard).not.toHaveBeenCalled();
		expect(notifier.showError).toHaveBeenCalledWith(`ins_board_full ${JSON.stringify({ count: MAX_CARDS })}`);
	});

	it('shares with roles keeping the roles picked, or with others clearing them, and picks roles one by one', () => {
		const { page, gateway } = setup();
		page.setOpenTo(board(), 'roles');
		expect(gateway.saveBoard).toHaveBeenLastCalledWith(
			'b1',
			expect.objectContaining({ openTo: 'roles', roleIds: ['r1'] }),
		);
		page.setOpenTo(board(), 'all');
		expect(gateway.saveBoard).toHaveBeenLastCalledWith(
			'b1',
			expect.objectContaining({ openTo: 'all', roleIds: [] }),
		);
		page.toggleRole(board(), 'r1');
		expect(gateway.saveBoard).toHaveBeenLastCalledWith('b1', expect.objectContaining({ roleIds: [] }));
		page.toggleRole(board(), 'r2');
		expect(gateway.saveBoard).toHaveBeenLastCalledWith('b1', expect.objectContaining({ roleIds: ['r1', 'r2'] }));
	});

	it('offers the board’s dates as the theme dropdown and saves only a new choice', () => {
		const { page, gateway } = setup();
		expect(page.dateOptions()).toEqual(
			BOARD_DATES.map((choice) => ({
				value: choice,
				label: choice === 'page' ? 'ins_board_follows_page' : `ins_preset_${choice}`,
			})),
		);
		const current = board({ dates: 'page' });
		page.pickDates(current, 'page');
		page.pickDates(current, ['this_month']);
		expect(gateway.saveBoard).not.toHaveBeenCalled();
		page.pickDates(current, 'this_month');
		expect(gateway.saveBoard).toHaveBeenCalledWith('b1', expect.objectContaining({ dates: 'this_month' }));
	});

	it('renames with the name trimmed and cut, and leaves an unchanged or empty name alone', () => {
		const { page, gateway } = setup();
		page.rename(board(), '  Stock room  ');
		expect(gateway.saveBoard).toHaveBeenLastCalledWith('b1', expect.objectContaining({ name: 'Stock room' }));
		page.rename(board(), 'x'.repeat(90));
		expect(gateway.saveBoard).toHaveBeenLastCalledWith('b1', expect.objectContaining({ name: 'x'.repeat(80) }));
		gateway.saveBoard.mockClear();
		page.rename(board(), ' Morning ');
		page.rename(board(), '   ');
		expect(gateway.saveBoard).not.toHaveBeenCalled();
	});

	it('runs the Shop screen full screen, refreshing every five minutes, even when full screen is refused', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		fullscreen.install();
		const { fixture, page, invalidate } = setup({ template: '<div #screen></div>' });
		const element = page.screen()?.nativeElement as HTMLElement;
		const request = vi.fn(() => Promise.resolve());
		Object.assign(element, { requestFullscreen: request });
		await page.startShopScreen();
		expect(request).toHaveBeenCalled();
		expect(page.shopScreen()).toBe(true);
		vi.advanceTimersByTime(SHOP_SCREEN_MS);
		expect(invalidate).toHaveBeenCalledWith({ queryKey: INSIGHT_KEYS.all });

		request.mockImplementation(() => Promise.reject(new Error('refused')));
		await page.startShopScreen();
		expect(page.shopScreen()).toBe(true);
		invalidate.mockClear();
		vi.advanceTimersByTime(SHOP_SCREEN_MS);
		expect(invalidate).toHaveBeenCalledTimes(1);

		fullscreen.set(element);
		await page.stopShopScreen();
		expect(fullscreen.exit).toHaveBeenCalledTimes(1);
		expect(page.shopScreen()).toBe(false);
		invalidate.mockClear();
		vi.advanceTimersByTime(SHOP_SCREEN_MS * 2);
		expect(invalidate).not.toHaveBeenCalled();

		fullscreen.set(null);
		await page.stopShopScreen();
		expect(fullscreen.exit).toHaveBeenCalledTimes(1);
		fixture.destroy();
	});

	it('runs the Shop screen without a full-screen box, and follows the browser leaving full screen', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		fullscreen.install();
		const remove = vi.spyOn(document, 'removeEventListener');
		const { fixture, page, invalidate } = setup();
		expect(page.screen()).toBeUndefined();
		await page.startShopScreen();
		expect(page.shopScreen()).toBe(true);

		fullscreen.set(document.body);
		document.dispatchEvent(new Event('fullscreenchange'));
		expect(page.shopScreen()).toBe(true);
		fullscreen.set(null);
		document.dispatchEvent(new Event('fullscreenchange'));
		expect(page.shopScreen()).toBe(false);

		fixture.destroy();
		expect(remove).toHaveBeenCalledWith('fullscreenchange', expect.any(Function));
		invalidate.mockClear();
		vi.advanceTimersByTime(SHOP_SCREEN_MS * 2);
		expect(invalidate).not.toHaveBeenCalled();
		fullscreen.set(document.body);
		document.dispatchEvent(new Event('fullscreenchange'));
		expect(page.shopScreen()).toBe(false);
	});

	it('closes cleanly when the Shop screen never ran', () => {
		const { fixture, page } = setup();
		expect(() => fixture.destroy()).not.toThrow();
		expect(page.shopScreen()).toBe(false);
	});

	it('names a built chart, or says it is gone', async () => {
		const { page } = setup();
		await loaded(page);
		expect(page.chartName(null)).toBe('');
		expect(page.chartName('ch1')).toBe('Best sellers by kind');
		expect(page.chartName('gone')).toBe('ins_chart_gone');
	});

	it('measures the window for its menus', () => {
		const { page } = setup();
		expect(page.view()).toEqual({ width: window.innerWidth, height: window.innerHeight });
	});
});
