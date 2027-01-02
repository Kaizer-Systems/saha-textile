import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, type Observable, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { dayLimits, refusedDay } from '@core/date-rules/day-limits.testing';
import { ActiveLanguages } from '@core/i18n/active-languages';
import { INSIGHT_KEYS, InsightsGateway } from '@core/insights/insights.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import {
	ADMINISTRATOR_KEY,
	DEMAND_PARTS,
	InsightsSettingsPage,
	KIND_LEVELS,
	seasonId,
	settingsRequest,
} from './insights-settings';

import type { InsightSettings } from '@saha-textile/contracts';

/** Settings › Insights: seasons, attribute roles, kind level, demand weights, tab access, save and rebuild. */

const settings = (over: Partial<InsightSettings> = {}): InsightSettings => ({
	seasons: [
		{ id: 's1', name: { en: 'Durga Puja' }, from: '2026-10-01', to: '2026-10-20' },
		{ id: 's2', name: { en: 'Wedding season' }, from: '2026-11-15', to: '2026-12-31' },
	],
	attributeRoles: { fabric: 'fabric', colour: null, occasion: null },
	kindLevel: 1,
	demandWeights: { faster: 25, hearts: 25, searches: 25, alerts: 25, soldOut: 25 },
	packingPerOrder: 40,
	tabAccess: [{ roleId: 'r1', tabs: ['overview'] }],
	revision: 3,
	updatedAt: null,
	updatedBy: null,
	...over,
});

const access = (over: Partial<InsightSettings> = {}) => ({
	tabs: ['overview'],
	cost: true,
	accounts: true,
	create: true,
	export: true,
	manage: true,
	attributes: [
		{ code: 'fabric', name: { en: 'Fabric', bn: 'কাপড়' } },
		{ code: 'colour', name: { en: 'Colour', bn: '' } },
	],
	settings: settings(over),
});

interface Options {
	access?: () => Observable<unknown>;
	saveSettings?: () => Observable<unknown>;
	rebuild?: () => Observable<unknown>;
}

function setup(options: Options = {}) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const gateway = {
		access: vi.fn(options.access ?? (() => of(access()))),
		saveSettings: vi.fn(
			options.saveSettings ??
				((body: Record<string, unknown>) =>
					of({ ...body, updatedAt: '2026-11-30T00:00:00.000Z', updatedBy: 'Asha' })),
		),
		rebuild: vi.fn(
			options.rebuild ?? (() => of({ orders: 120, rows: 900, refreshedAt: '2026-11-30T00:00:00.000Z' })),
		),
	};
	const roles = {
		list: vi.fn(() =>
			of({
				items: [
					{ id: 'r0', key: ADMINISTRATOR_KEY, label: 'Administrator' },
					{ id: 'r1', key: 'manager', label: 'Store manager' },
				],
			}),
		),
	};
	const lang = new BehaviorSubject('en');
	const transloco = {
		translate: vi.fn((key: string, params?: Record<string, unknown>) =>
			params ? `${key} ${JSON.stringify(params)}` : key,
		),
		langChanges$: lang,
		getActiveLang: () => lang.value,
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(client),
			dayLimits('2026-12-26').provider,
			{ provide: InsightsGateway, useValue: gateway },
			{ provide: AdminRolesGateway, useValue: roles },
			{ provide: ActiveLanguages, useValue: { list: () => ['en', 'bn'] } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: TranslocoService, useValue: transloco },
		],
	});
	TestBed.overrideComponent(InsightsSettingsPage, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(InsightsSettingsPage);
	fixture.detectChanges();
	const invalidate = vi.spyOn(client, 'invalidateQueries');
	return { fixture, page: fixture.componentInstance, gateway, roles, notifier, client, lang, invalidate };
}

const filled = async (page: InsightsSettingsPage) => {
	await vi.waitFor(() => expect(page.draft()).not.toBeNull());
	return page.draft() as InsightSettings;
};

describe('Insights settings', () => {
	afterEach(() => vi.restoreAllMocks());

	it('names new seasons and strips who saved last from the save', () => {
		expect(seasonId(36)).toBe('season-10');
		const request = settingsRequest(settings({ updatedAt: '2026-11-29T00:00:00.000Z', updatedBy: 'Asha' }));
		expect(request).not.toHaveProperty('updatedAt');
		expect(request).not.toHaveProperty('updatedBy');
		expect(request).toEqual(
			Object.fromEntries(Object.entries(settings()).filter(([key]) => !key.startsWith('updated'))),
		);
		expect(DEMAND_PARTS).toHaveLength(5);
		expect(KIND_LEVELS).toEqual([1, 2, 3, 4]);
	});

	it('fills the draft once from the saved settings, and leaves it alone when they are read again', async () => {
		const { fixture, page, gateway, client } = setup();
		expect(page.locales).toEqual(['en', 'bn']);
		expect(page.hasTab('r1', 'overview')).toBe(false);
		page.addSeason();
		expect(page.draft()).toBeNull();
		const draft = await filled(page);
		expect(draft).toEqual(settings());
		gateway.access.mockReturnValue(of(access({ kindLevel: 3 })));
		await client.invalidateQueries({ queryKey: INSIGHT_KEYS.access });
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.access.data()?.settings.kindLevel).toBe(3));
		expect(page.draft()?.kindLevel).toBe(1);
	});

	it('names the attributes in the page’s language, falling back to English', async () => {
		const { page, lang } = setup();
		await vi.waitFor(() => expect(page.attributes()).toHaveLength(2));
		expect(page.attributes()).toEqual([
			{ code: 'fabric', name: 'Fabric' },
			{ code: 'colour', name: 'Colour' },
		]);
		lang.next('bn');
		expect(page.attributes()).toEqual([
			{ code: 'fabric', name: 'কাপড়' },
			{ code: 'colour', name: 'Colour' },
		]);
	});

	it('lists every role but the Administrator, who sees everything', async () => {
		const { page } = setup();
		expect(page.otherRoles()).toEqual([]);
		await vi.waitFor(() => expect(page.otherRoles()).toHaveLength(1));
		expect(page.otherRoles()[0]?.key).toBe('manager');
	});

	it('adds, changes, names and removes seasons', async () => {
		const { page } = setup();
		await filled(page);
		page.addSeason();
		const added = page.draft()?.seasons.at(-1);
		expect(added).toEqual({
			id: expect.stringMatching(/^season-[0-9a-z]+$/),
			name: { en: '' },
			// Its two boxes put in today, as the API knows it.
			from: '',
			to: '',
		});
		page.setSeason('s1', { from: '2026-09-28' });
		expect(page.draft()?.seasons.map((season) => season.from)).toEqual(['2026-09-28', '2026-11-15', '']);
		page.locale.set('bn');
		page.setSeasonName(page.draft()?.seasons[1] as never, 'বিয়ের মরসুম');
		expect(page.draft()?.seasons[1]?.name).toEqual({ en: 'Wedding season', bn: 'বিয়ের মরসুম' });
		page.removeSeason(added?.id as string);
		expect(page.draft()?.seasons.map((season) => season.id)).toEqual(['s1', 's2']);
	});

	it('sets the attribute roles, the numbers and the demand weights, ignoring what is not a number', async () => {
		const { page } = setup();
		await filled(page);
		page.setRole('colour', 'colour');
		page.setRole('fabric', '');
		expect(page.draft()?.attributeRoles).toEqual({ fabric: null, colour: 'colour', occasion: null });
		page.setNumber('kindLevel', '2');
		page.setNumber('packingPerOrder', 'lots');
		expect(page.draft()?.kindLevel).toBe(2);
		expect(page.draft()?.packingPerOrder).toBe(40);
		page.setWeight('faster', '150');
		page.setWeight('hearts', '-5');
		page.setWeight('searches', 'many');
		page.setWeight('alerts', '40');
		expect(page.draft()?.demandWeights).toEqual({ faster: 100, hearts: 0, searches: 0, alerts: 40, soldOut: 25 });
	});

	it('opens and closes tabs for each role, dropping a role left with none', async () => {
		const { page } = setup();
		await filled(page);
		expect(page.hasTab('r1', 'overview')).toBe(true);
		expect(page.hasTab('r2', 'overview')).toBe(false);
		page.toggleTab('r2', 'sales');
		expect(page.hasTab('r2', 'sales')).toBe(true);
		page.toggleTab('r1', 'sales');
		expect(page.draft()?.tabAccess.find((entry) => entry.roleId === 'r1')?.tabs).toEqual(['overview', 'sales']);
		page.toggleTab('r1', 'overview');
		expect(page.draft()?.tabAccess.find((entry) => entry.roleId === 'r1')?.tabs).toEqual(['sales']);
		page.toggleTab('r1', 'sales');
		expect(page.draft()?.tabAccess.map((entry) => entry.roleId)).toEqual(['r2']);
	});

	it('saves nothing without a draft or with a season unnamed in English, then saves and reads everything again', async () => {
		const { page, gateway, notifier, invalidate } = setup();
		// Not read yet: there is no season, so none of its days is waited for; and one without a start has no longest end.
		expect([page.longest(''), page.daysReady()]).toEqual([{}, true]);
		await page.save();
		expect(gateway.saveSettings).not.toHaveBeenCalled();
		await filled(page);
		page.addSeason();
		await page.save();
		expect(notifier.showError).toHaveBeenCalledWith('ins_season_name_needed');
		expect(gateway.saveSettings).not.toHaveBeenCalled();

		const id = page.draft()?.seasons.at(-1)?.id as string;
		page.removeSeason(id);
		const draft = page.draft() as InsightSettings;
		await page.save();
		expect(gateway.saveSettings).toHaveBeenCalledWith(settingsRequest(draft));
		expect(page.draft()?.updatedBy).toBe('Asha');
		expect(invalidate).toHaveBeenCalledWith({ queryKey: INSIGHT_KEYS.all });
		expect(notifier.showSuccess).toHaveBeenCalledWith('ins_settings_saved');
		expect(page.saving()).toBe(false);
		expect(page.stale()).toBeNull();
	});

	it('refuses a save over a newer change, naming who saved the refetched copy and when', async () => {
		const when = '2026-11-29T20:00:00.000Z';
		const { page, gateway, invalidate } = setup({
			saveSettings: () => throwError(() => new HttpErrorResponse({ status: 409 })),
		});
		await filled(page);
		expect(page.access.data()?.settings.updatedBy).toBeNull();
		gateway.access.mockReturnValue(of(access({ updatedBy: 'Rina', updatedAt: when })));
		page.setNumber('kindLevel', '2');
		await page.save();
		expect(invalidate).toHaveBeenCalledWith({ queryKey: INSIGHT_KEYS.access });
		expect(gateway.access).toHaveBeenCalledTimes(2);
		expect(page.stale()).toBe(
			`ins_settings_stale ${JSON.stringify({ who: 'Rina', when: '30 Nov 2026, 1:30 am' })}`,
		);
		expect(page.saving()).toBe(false);

		expect(page.draft()?.kindLevel).toBe(2);
		await vi.waitFor(() => expect(page.access.data()?.settings.updatedBy).toBe('Rina'));
		page.reload();
		expect(page.draft()?.kindLevel).toBe(1);
		expect(page.draft()?.updatedBy).toBe('Rina');
		expect(page.stale()).toBeNull();
	});

	it('names nobody when the refetched copy does not say who saved it or when', async () => {
		const unknown = setup({
			access: () => of(access({ updatedBy: 'Old', updatedAt: '2026-11-01T10:00:00.000Z' })),
			saveSettings: () => throwError(() => new HttpErrorResponse({ status: 409 })),
		});
		await filled(unknown.page);
		unknown.gateway.access.mockReturnValue(of(access()));
		await unknown.page.save();
		expect(unknown.gateway.access).toHaveBeenCalledTimes(2);
		expect(unknown.page.stale()).toBe(`ins_settings_stale ${JSON.stringify({ who: '—', when: '—' })}`);
	});

	it('names nobody when the newer settings cannot be read, and keeps the draft on reload', async () => {
		const { page } = setup({
			access: () => throwError(() => new Error('down')),
			saveSettings: () => throwError(() => new HttpErrorResponse({ status: 409 })),
		});
		await vi.waitFor(() => expect(page.access.isError()).toBe(true));
		page.draft.set(settings());
		await page.save();
		expect(page.stale()).toBe(`ins_settings_stale ${JSON.stringify({ who: '—', when: '—' })}`);
		page.reload();
		expect(page.draft()).toEqual(settings());
		expect(page.stale()).toBeNull();
	});

	it('says plainly when a save fails for another reason', async () => {
		const down = setup({ saveSettings: () => throwError(() => new HttpErrorResponse({ status: 500 })) });
		await filled(down.page);
		await down.page.save();
		expect(down.notifier.showError).toHaveBeenCalledWith('ins_save_failed');
		expect(down.page.stale()).toBeNull();

		const late = refusedDay('insightSeason.to', '2099-10-20', 'beyond_horizon', { last: '2027-12-26' });
		const refused = setup({ saveSettings: () => throwError(() => late) });
		await filled(refused.page);
		await refused.page.save();
		expect(refused.notifier.showError).toHaveBeenCalledWith(expect.stringContaining('date_refused_beyond_horizon'));

		const broken = setup({ saveSettings: () => throwError(() => new Error('offline')) });
		await filled(broken.page);
		await broken.page.save();
		expect(broken.notifier.showError).toHaveBeenCalledWith('ins_save_failed');
		expect(broken.page.saving()).toBe(false);
	});

	it('rebuilds the summaries from all orders, or says it could not', async () => {
		const { page, notifier, invalidate } = setup();
		await page.rebuild();
		expect(invalidate).toHaveBeenCalledWith({ queryKey: INSIGHT_KEYS.all });
		expect(notifier.showSuccess).toHaveBeenCalledWith(`ins_rebuilt ${JSON.stringify({ orders: 120, rows: 900 })}`);
		expect(page.rebuilding()).toBe(false);

		const failing = setup({ rebuild: () => throwError(() => new Error('down')) });
		await failing.page.rebuild();
		expect(failing.notifier.showError).toHaveBeenCalledWith('ins_rebuild_failed');
		expect(failing.page.rebuilding()).toBe(false);
	});
});
