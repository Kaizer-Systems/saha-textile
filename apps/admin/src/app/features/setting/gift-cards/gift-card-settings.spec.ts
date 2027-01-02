import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GIFT_CARD_REFUSALS, refusedGiftCard } from '@core/gift-cards/gift-card-refusals.testing';
import { GIFT_CARD_KEYS, GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { GiftCardSettingsPage, amountOf } from './gift-card-settings';

import type { AdminGiftCardDesigns, GiftCardSettings } from '@saha-textile/contracts';

/** Settings › Gift cards (brief A4): every rule the cards follow, in one place. */

const saved = {
	sellOnWebsite: false,
	validityMonths: 24,
	amountsINR: [1000, 2500, 5000, 10000],
	minINR: 500,
	maxINR: 50000,
	updatedAt: '2026-12-31T10:00:00.000Z',
} as GiftCardSettings;

const designs = {
	occasions: [
		{ id: 'o1', name: { en: 'Durga Puja', bn: 'দুর্গাপুজো' } },
		{ id: 'o2', name: { en: 'Birthday' } },
		{ id: 'o3', name: {} },
	],
	designs: [],
	sold: {},
} as unknown as AdminGiftCardDesigns;

async function render(granted = ['setting.index', 'setting.edit'], withData = true, inTab = false) {
	TestBed.resetTestingModule();
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
	if (withData) {
		queries.setQueryData(GIFT_CARD_KEYS.settings, saved);
		queries.setQueryData(GIFT_CARD_KEYS.designs, designs);
	}
	vi.spyOn(queries, 'invalidateQueries').mockResolvedValue(undefined);
	const gateway = { saveSettings: vi.fn(() => of(saved)) };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			GiftCardSettingsPage,
			TranslocoTestingModule.forRoot({
				langs: GIFT_CARD_REFUSALS,
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideHttpClient(),
			provideHttpClientTesting(),
			provideTanStackQuery(queries),
			provideRouter([]),
			// Inside Products › Gift card's Amounts and rules tab, the route says so (real tabs, 11 Dec 2026).
			...(inTab ? [{ provide: ActivatedRoute, useValue: { snapshot: { data: { inTab: true } } } }] : []),
			{ provide: AuthStore, useValue: { permissions: signal(granted) } },
			{ provide: GiftCardsGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(GiftCardSettingsPage);
	fixture.detectChanges();
	await fixture.whenStable();
	fixture.detectChanges();
	return {
		fixture,
		page: fixture.componentInstance,
		el: fixture.nativeElement as HTMLElement,
		gateway,
		notifier,
		queries,
	};
}

describe('Settings › Gift cards', () => {
	it('reads the chips as typed, in any separators, and writes them back', () => {
		expect(amountOf('₹2,500')).toBe(2500);
		expect(amountOf('abc')).toBeNull();
	});

	it('fills the form from the saved settings, with the occasions’ names', async () => {
		const { page, el } = await render();
		expect(page.sell()).toBe(false);
		expect(page.months()).toBe(24);
		expect(page.amounts()).toEqual([1000, 2500, 5000, 10000]);
		expect(page.occasions()).toEqual(['Durga Puja', 'Birthday', '']);
		TestBed.inject(TranslocoService).setActiveLang('bn');
		expect(page.occasions()).toEqual(['দুর্গাপুজো', 'Birthday', '']);
		expect(el.querySelector('#gc_settings_save')).not.toBeNull();
	});

	it('keeps its defaults until the settings are read, and hides Save from someone who may not change them', async () => {
		const { page, el } = await render(['setting.index'], false);
		expect(page.sell()).toBe(true);
		expect(page.occasions()).toEqual([]);
		expect(el.querySelector('#gc_settings_save')).toBeNull();
	});

	it('saves the rules and reads them again, or says why not', async () => {
		const { page, gateway, notifier, queries } = await render();
		page.amounts.set([500, 1000]);
		await page.save();
		expect(gateway.saveSettings).toHaveBeenCalledWith({
			sellOnWebsite: false,
			validityMonths: 24,
			amountsINR: [500, 1000],
			minINR: 500,
			maxINR: 50000,
			expectedUpdatedAt: '2026-12-31T10:00:00.000Z',
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('gc_settings_saved');
		expect(queries.invalidateQueries).toHaveBeenCalledWith({ queryKey: GIFT_CARD_KEYS.settings });
		gateway.saveSettings.mockReturnValueOnce(throwError(() => new Error('refused')));
		await page.save();
		expect(page.problem()).toBe('gc_settings_failed');
		expect(page.busy()).toBe(false);
		gateway.saveSettings.mockReturnValueOnce(throwError(() => refusedGiftCard('gift_card_chip_outside_range')));
		await page.save();
		expect(page.problem()).toBe('Every amount offered must be between the lowest and the highest amount.');
	});

	it('names the settings its answer gave on the next Save, and keeps what was typed when somebody else saved first', async () => {
		const { page, gateway, queries, fixture } = await render();
		const LATER = '2026-12-31T10:05:00.000Z';
		page.maxINR.set(40_000);
		gateway.saveSettings.mockReturnValueOnce(of({ ...saved, maxINR: 40_000, updatedAt: LATER }));
		await page.save();
		page.maxINR.set(30_000);
		// Somebody else's save is read while this form holds what was typed.
		queries.setQueryData(GIFT_CARD_KEYS.settings, { ...saved, minINR: 900, updatedAt: '2026-12-31T10:06:00.000Z' });
		await vi.waitFor(() => {
			fixture.detectChanges();
			expect(page.settings.data()?.minINR).toBe(900);
		});
		const older = { code: 'stale_revision', message: 'Someone else saved this first', path: ['expectedUpdatedAt'] };
		gateway.saveSettings.mockReturnValueOnce(throwError(() => ({ error: { error: { issues: [older] } } })));
		await page.save();
		expect(gateway.saveSettings).toHaveBeenLastCalledWith(
			expect.objectContaining({ maxINR: 30_000, minINR: 500, expectedUpdatedAt: LATER }),
		);
		expect([page.maxINR(), page.minINR()]).toEqual([30_000, 500]);
		expect(page.problem()).toBe('Someone else saved this first. Reload to see their changes.');
	});

	it('adds a typed amount as a chip once, in order, up to eight, and removes one by its ×', async () => {
		const { page, fixture, el } = await render();
		expect(page.chip(2500)).toBe('₹2,500');
		const box = { value: ' ₹20,000 ' };
		page.addAmount(box);
		expect(box.value).toBe('');
		expect(page.amounts()).toEqual([1000, 2500, 5000, 10000, 20000]);
		for (const value of ['2500', 'abc', '0', '']) page.addAmount({ value });
		expect(page.amounts()).toEqual([1000, 2500, 5000, 10000, 20000]);
		page.addAmount({ value: '500' });
		page.addAmount({ value: '1500' });
		page.addAmount({ value: '3000' });
		expect(page.amounts()).toHaveLength(page.maxChips);
		page.addAmount({ value: '4000' });
		expect(page.amounts()).not.toContain(4000);
		page.removeAmount(20000);
		expect(page.amounts()).toEqual([500, 1000, 1500, 2500, 3000, 5000, 10000]);
		fixture.detectChanges();
		expect(el.textContent).toContain('₹1,500');
	});

	it('shows the form without its own page inside the Gift card tab', async () => {
		const { page } = await render(['setting.index', 'setting.edit'], true, true);
		expect(page.inTab).toBe(true);
		const standalone = await render();
		expect(standalone.page.inTab).toBe(false);
	});
});
