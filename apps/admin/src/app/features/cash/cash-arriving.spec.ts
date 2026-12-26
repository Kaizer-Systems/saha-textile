import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { cashProblemKey } from '@core/cash/cash-refusal';
import { CASH_KEYS, CashGateway } from '@core/cash/cash.gateway';
import { runtimeConfig } from '@core/config/runtime-config';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CashMovePopup } from './move-popup';
import { CashTodayPage } from './today-sheet';

import type { CashMoveRequest, TodaysSheet } from '@saha-textile/contracts';

/**
 * Deposits and moves made by one person and approved by another (brief 26 B5): the sheet lists what waits for a
 * second person, and the cash on its way here to count and confirm; a move goes to any active box.
 */

const BOX = { id: 'box_till', name: 'Counter till', locationId: 'loc_gar', kind: 'day_sheet' } as TodaysSheet['box'];
const request = (id: string, over: Partial<CashMoveRequest> = {}) =>
	({
		id,
		kind: 'box_move',
		boxId: 'box_bar',
		boxName: 'Barasat till',
		locationId: 'loc_bar',
		toId: 'box_till',
		toName: 'Counter till',
		toLocationId: 'loc_gar',
		amountPaise: 150_000,
		slip: '',
		note: 'Weekend float',
		status: 'approved',
		madeBy: 'adm_2',
		madeByName: 'Rina Paul',
		makerRank: 1,
		madeAt: '2026-11-28T05:00:00.000Z',
		version: 4,
		...over,
	}) as CashMoveRequest;
const today = (waiting: CashMoveRequest[], arriving: CashMoveRequest[], sheet = true): TodaysSheet =>
	({
		box: BOX,
		boxes: [BOX],
		today: '2026-11-28',
		sheet: sheet
			? {
					sheet: {
						id: 'sh1',
						date: '2026-11-28',
						status: 'open',
						openedAt: '2026-11-28T04:30:00.000Z',
						opening: { totalPaise: 0 },
					},
					box: BOX,
					locationName: 'Gariahat store',
					openedByName: 'Priya Sen',
					amounts: false,
					banksHere: [{ id: 'led_hdfc', name: 'HDFC' }],
					rows: [],
					waiting,
					arriving,
				}
			: null,
		stillOpen: null,
		unsettled: [],
		denominations: [],
	}) as unknown as TodaysSheet;

const MOVE_TO = [
	{ id: 'box_till', name: 'Counter till', locationName: 'Gariahat store' },
	{ id: 'box_bar', name: 'Barasat till', locationName: 'Barasat' },
];

async function cashSheet(
	data: TodaysSheet,
	receive: () => unknown = () => of(request('mv1')),
	choices: Record<string, unknown> = { moveTo: MOVE_TO },
) {
	TestBed.resetTestingModule();
	const use = vi.fn();
	const modals = {
		open: vi.fn((_what: unknown) => ({ componentInstance: { use }, result: Promise.resolve(null) })),
	};
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const gateway = {
		today: vi.fn(() => of(data)),
		choices: vi.fn(() => of({ boxes: [], banks: [], heads: [], ...choices })),
		receive: vi.fn(receive),
	};
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	TestBed.configureTestingModule({
		imports: [
			CashTodayPage,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(queries),
			{ provide: CashGateway, useValue: gateway },
			{ provide: AuthStore, useValue: { permissions: () => ['cash.count'] } },
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: new Map([['box', 'box_till']]) } } },
		],
	});
	const fixture = TestBed.createComponent(CashTodayPage);
	const el = fixture.nativeElement as HTMLElement;
	await vi.waitFor(() => {
		fixture.detectChanges();
		expect(el.textContent).toContain('cash_today');
		expect(fixture.componentInstance.choices.data()).toBeTruthy();
	});
	fixture.detectChanges();
	invalidate.mockClear();
	const cells = (selector: string) =>
		[...el.querySelectorAll(`${selector} tbody tr`)].map((row) =>
			[...row.querySelectorAll('td')].map((td) => td.textContent?.replace(/\s+/g, ' ').trim()),
		);
	const type = async (id: string, value: string) => {
		const box = el.querySelector(`#cash_counted_${id}`) as HTMLInputElement;
		box.value = value;
		box.dispatchEvent(new Event('input'));
		await fixture.whenStable();
		fixture.detectChanges();
	};
	return { fixture, page: fixture.componentInstance, el, cells, type, modals, use, notifier, gateway, invalidate };
}

describe('what waits for a second person (B5)', () => {
	it('lists each deposit and move made from this sheet, to where, how much, by whom and how far it got', async () => {
		const { el, cells } = await cashSheet(
			today(
				[
					request('dp1', {
						kind: 'bank_deposit',
						toName: 'HDFC Gariahat',
						amountPaise: 4_000_000,
						status: 'waiting',
					}),
					request('mv2', { toName: 'Barasat till', madeByName: 'Priya Sen' }),
				],
				[],
			),
		);
		expect(el.textContent).toContain('cash_waiting_title');
		expect(cells('#cash_waiting')).toEqual([
			['cash_move_bank_deposit', 'HDFC Gariahat', '₹40,000.00', 'Rina Paul', 'cash_move_status_waiting'],
			['cash_move_box_move', 'Barasat till', '₹1,500.00', 'Priya Sen', 'cash_move_status_approved'],
		]);
		expect([el.querySelector('#cash_arriving'), el.textContent?.includes('cash_arriving_help')]).toEqual([
			null,
			false,
		]);
	});

	it('shows neither list when nothing waits and nothing is on its way', async () => {
		const { el } = await cashSheet(today([], []));
		expect([el.querySelector('#cash_waiting'), el.querySelector('#cash_arriving')]).toEqual([null, null]);
		expect(el.textContent).not.toContain('cash_waiting_title');
	});
});

describe('cash on its way here (B5)', () => {
	it('lists each move with where it comes from, who sent it, how much, and a box for what arrived', async () => {
		const { el, cells } = await cashSheet(today([], [request('mv1'), request('mv3', { amountPaise: 50_000 })]));
		expect(el.querySelector('#cash_waiting')).toBeNull();
		expect(cells('#cash_arriving').map((row) => row.slice(0, 2))).toEqual([
			['Barasat till Rina Paul · Weekend float', '₹1,500.00'],
			['Barasat till Rina Paul · Weekend float', '₹500.00'],
		]);
		const counted = el.querySelector('#cash_counted_mv1') as HTMLInputElement;
		expect([counted.value, counted.getAttribute('aria-label'), counted.inputMode]).toEqual([
			'',
			'cash_arriving_counted',
			'decimal',
		]);
		expect(el.textContent).toContain('cash_arriving_help');
	});

	it('reads what was counted as rupees, nothing arrived allowed, and holds Confirm until it can be read', async () => {
		const { fixture, page, el, type } = await cashSheet(today([], [request('mv1')]));
		const confirm = () => (el.querySelector('#cash_receive_mv1') as HTMLButtonElement).disabled;
		expect([page.countedPaise('mv1'), confirm()]).toEqual([null, true]);
		// B11-ED3T: the box takes digits and one point with two decimals at most, so a sign, letters or a third decimal
		// never reach the count.
		for (const [typed, kept] of [
			['-5', '5'],
			['a lot', ''],
			['₹ 1,499.505', '1499.50'],
		] as const) {
			await type('mv1', typed);
			expect(page.counted()['mv1']).toBe(kept);
		}
		for (const [typed, paise] of [
			['', null],
			['  ', null],
			['a lot', null],
			['-5', null],
			['0', 0],
			['₹ 1,499.505', 149_951],
		] as const) {
			page.setCounted('mv1', typed);
			fixture.detectChanges();
			expect([page.counted()['mv1'], page.countedPaise('mv1'), confirm()]).toEqual([
				typed,
				paise,
				paise === null,
			]);
		}
		// Each move keeps its own count.
		expect([page.countedPaise('mv9'), page.counted()]).toEqual([null, { mv1: '₹ 1,499.505' }]);
		page.setCounted('mv9', '20');
		expect([page.countedPaise('mv9'), page.countedPaise('mv1')]).toEqual([2_000, 149_951]);
	});

	it('confirms what arrived over the move’s version, holding the button, and says it is on both sheets', async () => {
		const done = new Subject<CashMoveRequest>();
		const { fixture, page, el, type, gateway, notifier, invalidate } = await cashSheet(
			today([], [request('mv1')]),
			() => done,
		);
		await type('mv1', '1,450');
		(el.querySelector('#cash_receive_mv1') as HTMLButtonElement).click();
		fixture.detectChanges();
		expect(gateway.receive.mock.calls).toEqual([['mv1', { receivedPaise: 145_000, version: 4 }]]);
		expect([page.busy(), (el.querySelector('#cash_receive_mv1') as HTMLButtonElement).disabled]).toEqual([
			true,
			true,
		]);
		done.next(request('mv1', { status: 'received' }));
		done.complete();
		await vi.waitFor(() => expect(notifier.showSuccess).toHaveBeenCalledWith('cash_move_received'));
		expect([page.busy(), invalidate.mock.calls.map(([filters]) => filters?.queryKey)]).toEqual([
			false,
			[CASH_KEYS.all, CASH_KEYS.all],
		]);
	});

	it('confirms nothing until a count can be read, and says why a confirm was refused', async () => {
		const { page, gateway, notifier } = await cashSheet(today([], [request('mv1')]), () =>
			throwError(() => ({ error: { message: 'cash_move_more_than_sent' } })),
		);
		await page.receive(request('mv1'));
		expect(gateway.receive).not.toHaveBeenCalled();
		page.setCounted('mv1', '2000');
		await page.receive(request('mv1'));
		expect([notifier.showError.mock.calls, notifier.showSuccess.mock.calls, page.busy()]).toEqual([
			[['cash_problem_cash_move_more_than_sent']],
			[],
			false,
		]);
	});
});

describe('a cash move to any box (B5)', () => {
	it('offers every active box, at this location or another, named with its location', async () => {
		const { el, modals, use } = await cashSheet(today([], []));
		(el.querySelector('#cash_move_open') as HTMLButtonElement).click();
		expect(modals.open.mock.calls.map(([what]) => what)).toEqual([CashMovePopup]);
		expect(use.mock.calls[0]?.[0]).toMatchObject({
			boxes: [
				{ id: 'box_till', name: 'Counter till · Gariahat store' },
				{ id: 'box_bar', name: 'Barasat till · Barasat' },
			],
		});
	});

	it('offers none before the boxes are read', async () => {
		const { page, use } = await cashSheet(today([], []), undefined, {});
		await page.move(today([], []), 'sh1');
		expect(use.mock.lastCall?.[0]).toMatchObject({ boxes: [] });
	});
});

describe('the cash gateway’s receive and refusals (B5)', () => {
	it('posts what arrived of a move', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const http = TestBed.inject(HttpTestingController);
		TestBed.inject(CashGateway).receive('mv/1', { receivedPaise: 145_000, version: 4 }).subscribe();
		const post = http.expectOne(
			(req) =>
				req.method === 'POST' &&
				req.urlWithParams === `${runtimeConfig.apiUrl}/admin/cash/moves/mv%2F1/receive`,
		);
		expect(post.request.body).toEqual({ receivedPaise: 145_000, version: 4 });
		post.flush({});
		http.verify();
	});

	it('puts the move refusals in words', () => {
		const codes = [
			'cash_move_needs_approval',
			'cash_move_not_on_its_way',
			'cash_move_changed',
			'cash_move_more_than_sent',
			'cash_move_not_found',
		];
		expect(codes.map((code) => cashProblemKey(code).key)).toEqual(codes.map((code) => `cash_problem_${code}`));
	});
});
