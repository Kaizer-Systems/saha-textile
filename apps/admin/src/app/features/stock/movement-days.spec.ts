// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { dayLimits, pickDay } from '@core/date-rules/day-limits.testing';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { ExportMenu } from '@shared/ui/export-menu/export-menu';

import { Reports } from './reports';

/** Stock › Reports › Movements: the days are picked in the theme's calendar, and either end may stay open. */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

describe('the days of the stock movements', () => {
	it('are picked, each from the first page again, up to today and until never before from', async () => {
		const movements = vi.fn((_query: unknown) => of({ rows: [], total: 0 }));
		const days = dayLimits('2026-12-26');
		TestBed.configureTestingModule({
			imports: [
				Reports,
				TranslocoTestingModule.forRoot({
					langs: { en: {} },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
			providers: [
				days.provider,
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				provideRouter([]),
				{
					provide: ActivatedRoute,
					useValue: { snapshot: { data: { tab: 'movements' }, queryParamMap: convertToParamMap({}) } },
				},
				{ provide: StockGateway, useValue: { movements } },
				{ provide: NgbModal, useValue: { open: vi.fn() } },
				{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
				{
					provide: AuthStore,
					useValue: { permissions: signal(['stock_report.index']), user: signal({ id: 'adm_1' }) },
				},
			],
		});
		TestBed.overrideComponent(Reports, {
			remove: { imports: [ExportMenu] },
			add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
		});
		const fixture = TestBed.createComponent(Reports);
		const page = fixture.componentInstance;
		await settle(fixture);
		const box = (id: string) => (fixture.nativeElement as HTMLElement).querySelector(`#${id}`);
		const asked = () => {
			const { from, to, page: at } = movements.mock.lastCall?.[0] as Record<string, unknown>;
			return { from, to, page: at };
		};
		expect(asked()).toEqual({ from: undefined, to: undefined, page: 1 });
		page.movementPage.set(3);
		pickDay(box('moves_from'), '2026-12-01');
		await settle(fixture);
		expect(asked()).toEqual({ from: '2026-12-01', to: undefined, page: 1 });
		page.movementPage.set(2);
		pickDay(box('moves_to'), '2026-12-15');
		await settle(fixture);
		expect(asked()).toEqual({ from: '2026-12-01', to: '2026-12-15', page: 1 });
		expect(days.asked.every((query) => query.field === 'stockReport.asOn')).toBe(true);
	});
});
