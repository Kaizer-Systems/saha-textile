import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { NEVER, of } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { dayLimits, pickDay, saidBy, writeInto } from '@core/date-rules/day-limits.testing';
import { ActiveLanguages } from '@core/i18n/active-languages';
import { InsightsGateway } from '@core/insights/insights.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { InsightsSettingsPage } from './insights-settings';
import en from '../../../../../public/assets/i18n/en.json';

import type { InsightSettings } from '@saha-textile/contracts';

/** The days of the festival seasons (date rules, Part 9): picked, each season's end after its start and within a year. */

const TODAY = '2026-12-26';
const SETTINGS: InsightSettings = {
	seasons: [{ id: 's1', name: { en: 'Durga Puja 2026' }, from: '2026-10-17', to: '2026-10-21' }],
	attributeRoles: { fabric: null, colour: null, occasion: null },
	kindLevel: 1,
	demandWeights: { faster: 25, hearts: 25, searches: 25, alerts: 25, soldOut: 25 },
	packingPerOrder: 40,
	tabAccess: [],
	revision: 3,
	updatedAt: null,
	updatedBy: null,
};

async function open(settings$: unknown = null) {
	const save = vi.fn((sent: Partial<InsightSettings>) => of({ ...SETTINGS, ...sent }));
	const access = { tabs: ['overview'], attributes: [], settings: SETTINGS };
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			InsightsSettingsPage,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			dayLimits(TODAY, { last: { on: '2027-12-26', why: 'beyond_horizon' } }).provider,
			{ provide: InsightsGateway, useValue: { access: () => settings$ ?? of(access), saveSettings: save } },
			{ provide: AdminRolesGateway, useValue: { list: () => of({ items: [] }) } },
			{ provide: ActiveLanguages, useValue: { list: () => ['en', 'bn'], isDraft: () => false } },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(InsightsSettingsPage);
	const shown = async () => {
		for (let i = 0; i < 4; i++) {
			await new Promise((done) => setTimeout(done, 0));
			fixture.detectChanges();
		}
	};
	await shown();
	const at = <T extends HTMLElement>(id: string) =>
		(fixture.nativeElement as HTMLElement).querySelector(`#${id}`) as T;
	const pick = async (id: string, day: string) => {
		pickDay(at(id), day);
		await shown();
	};
	const page = fixture.componentInstance;
	return {
		page,
		save,
		notifier,
		at,
		pick,
		shown,
		saveOff: () => at<HTMLButtonElement>('ins_settings_save').disabled,
	};
}

it('shows each season’s days, and what is written into the page isn’t taken', async () => {
	const { page, save, at, shown } = await open();
	const start = at<HTMLInputElement>('ins_season_from_0');
	expect([start.type, start.readOnly, start.value]).toEqual(['text', true, 'Sat, 17 Oct 2026']);
	writeInto(start, '2099-01-01');
	await shown();
	await page.save();
	expect(save.mock.lastCall?.[0]).toMatchObject({ seasons: SETTINGS.seasons });
});

it('has no season to check before the settings are read', async () => {
	const { page, save, at } = await open(NEVER);
	expect([page.longest(), page.daysReady(), at('ins_season_from_0')]).toEqual([[], true, null]);
	await page.save();
	expect(save).not.toHaveBeenCalled();
});

it('puts in today for a new season, as the API knows it, and keeps the end after the start', async () => {
	const { page, save, at, pick, saveOff, shown } = await open();
	page.addSeason();
	// Not saved before its two days are there.
	expect(page.daysReady()).toBe(false);
	page.setSeasonName(page.draft()?.seasons[1] as never, 'Durga Puja 2027');
	await page.save();
	expect(save).not.toHaveBeenCalled();
	await shown();
	expect(page.draft()?.seasons[1]).toMatchObject({ from: TODAY, to: TODAY });
	await pick('ins_season_to_1', '2026-12-20');
	expect(saidBy(at('ins_season_to_1')).why).toContain('Season to 20 Dec 2026');
	expect(saveOff()).toBe(true);
	await pick('ins_season_to_1', '2099-10-10');
	expect(saidBy(at('ins_season_to_1')).why).toContain('Season to 10 Oct 2099');
	await pick('ins_season_to_1', '2027-10-10');
	await pick('ins_season_from_1', '2027-10-06');
	expect(saveOff()).toBe(false);
	await page.save();
	expect(save.mock.lastCall?.[0].seasons?.[1]).toMatchObject({ from: '2027-10-06', to: '2027-10-10' });
});

it('covers a year at the longest, also when only its start is moved', async () => {
	const { page, save, notifier, at, pick } = await open();
	await pick('ins_season_to_0', '2027-10-20');
	expect(saidBy(at('ins_season_to_0')).why).toContain('makes the range too long. It can end on 18 Oct 2027');
	await pick('ins_season_to_0', '2026-10-21');
	await pick('ins_season_from_0', '2025-10-01');
	expect(page.daysReady()).toBe(true);
	await page.save();
	expect(notifier.showError).toHaveBeenCalledWith('A season can cover at most a year.');
	expect(save).not.toHaveBeenCalled();
});
