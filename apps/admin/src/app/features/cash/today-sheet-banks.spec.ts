import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { cashProblemKey } from '@core/cash/cash-refusal';
import { CashGateway } from '@core/cash/cash.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CashMovePopup } from './move-popup';
import { CashTodayPage } from './today-sheet';

import type { TodaysSheet } from '@saha-textile/contracts';

/**
 * A cash sheet's bank accounts (brief 26 B6, B7): deposits go only into an account linked to the box's location;
 * without one the sheet says so, links to the location, and offers no deposit.
 */

const BOX = { id: 'box_till', name: 'Counter till', locationId: 'loc_gar', kind: 'day_sheet' } as TodaysSheet['box'];
const HDFC = { id: 'led_hdfc', name: 'HDFC Gariahat' };
const sheet = (banksHere: { id: string; name: string }[]) => ({
	sheet: {
		id: 'sh1',
		date: '2026-11-28',
		status: 'open',
		openedAt: '2026-11-28T04:30:00.000Z',
		opening: { totalPaise: 200_000 },
	},
	box: BOX,
	locationName: 'Gariahat store',
	openedByName: 'Priya Sen',
	amounts: false,
	banksHere,
	rows: [],
	waiting: [],
	arriving: [],
});
const today = (banksHere: { id: string; name: string }[] | null): TodaysSheet =>
	({
		box: BOX,
		boxes: [BOX],
		today: '2026-11-28',
		sheet: banksHere ? sheet(banksHere) : null,
		stillOpen: null,
		unsettled: [],
		denominations: [],
	}) as unknown as TodaysSheet;

async function todaySheet(data: TodaysSheet) {
	TestBed.resetTestingModule();
	const use = vi.fn();
	const modals = {
		open: vi.fn((_what: unknown) => ({ componentInstance: { use }, result: Promise.resolve(null) })),
	};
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
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{
				provide: CashGateway,
				useValue: {
					today: vi.fn(() => of(data)),
					choices: vi.fn(() =>
						of({
							boxes: [{ ...BOX, locationName: 'Gariahat store' }],
							banks: [HDFC, { id: 'led_sbi', name: 'SBI' }],
							heads: [],
						}),
					),
				},
			},
			{ provide: NgbModal, useValue: modals },
			{ provide: AuthStore, useValue: { permissions: () => ['cash.count'] } },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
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
	return { fixture, page: fixture.componentInstance, el, modals, use };
}

describe('a cash sheet without a bank account here (B7)', () => {
	it('says deposits wait for a bank account, links to the location, and offers no deposit', async () => {
		const { el } = await todaySheet(today([]));
		const notice = el.querySelector('#cash_no_bank') as HTMLElement;
		expect(notice.textContent?.replace(/\s+/g, ' ').trim()).toBe('cash_no_bank_notice cash_link_bank');
		expect(notice.querySelector('a')?.getAttribute('href')).toBe('/setting/locations/loc_gar');
		expect([
			(el.querySelector('#cash_move_open') as HTMLButtonElement).disabled,
			(el.querySelector('#cash_petty_open') as HTMLButtonElement).disabled,
		]).toEqual([true, false]);
	});

	it('offers the deposit, with no notice, once a bank account is linked', async () => {
		const { el } = await todaySheet(today([HDFC]));
		expect([
			el.querySelector('#cash_no_bank'),
			(el.querySelector('#cash_move_open') as HTMLButtonElement).disabled,
		]).toEqual([null, false]);
	});
});

describe('the cash move pop-up’s bank accounts (B6)', () => {
	it('offers only the accounts linked to this box’s location, not every bank', async () => {
		const { el, modals, use } = await todaySheet(today([HDFC]));
		(el.querySelector('#cash_move_open') as HTMLButtonElement).click();
		expect(modals.open.mock.calls.map(([what]) => what)).toEqual([CashMovePopup]);
		// The bank accounts of this sheet, not the business's every bank from the choices.
		expect(use.mock.calls).toEqual([[expect.objectContaining({ sheetId: 'sh1', box: BOX, banks: [HDFC] })]]);
	});

	it('offers none before there is a sheet', async () => {
		const { page, modals, use } = await todaySheet(today(null));
		await page.move(today(null), 'sh1');
		expect(modals.open.mock.lastCall?.[0]).toBe(CashMovePopup);
		expect(use.mock.lastCall?.[0]).toMatchObject({ sheetId: 'sh1', banks: [] });
	});

	it('puts the refusals for a bank not linked here in words', () => {
		expect([cashProblemKey('cash_no_bank_linked'), cashProblemKey('cash_bank_not_linked_here')]).toEqual([
			{ key: 'cash_problem_cash_no_bank_linked', params: {} },
			{ key: 'cash_problem_cash_bank_not_linked_here', params: {} },
		]);
	});
});
