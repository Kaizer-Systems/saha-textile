// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { EntryForm } from './entry-form';
import { LineSearch } from '../shared/line-search';

/**
 * Goods that came ten days ago, entered by store staff (developer, 26 Dec 2026): the calendar of the draft offers their
 * true day and doesn't call the books' first day the furthest back the person may enter, and the two lines are said for it.
 */
const TODAY = '2026-11-20';

vi.mock('@core/purchasing/purchasing.gateway', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing.gateway')>()),
	injectSuppliersQuery: () => ({ data: () => undefined }),
}));
vi.mock('@core/purchasing/stock.gateway', async (original) => ({
	...(await original<typeof import('@core/purchasing/stock.gateway')>()),
	injectInventorySettingsQuery: () => ({ data: () => ({ priceChangeWarnPct: 10, marginFloorPct: 20 }) }),
}));
vi.mock('../shared/purchase-places', async (original) => {
	const real = await original<typeof import('../shared/purchase-places')>();
	const { signal: make } = await import('@angular/core');
	const places = [{ id: 'loc_mad', name: 'Madhyamgram store', isDefault: true }] as never;
	return { ...real, injectPurchasePlaces: () => real.purchasePlacesFrom(make(places), make('loc_mad')) };
});
/** The API's two lines for the days picked, and nothing for every other question of the form. */
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: (options: () => { queryKey: [string, string, { goodsReceivedOn: string }] }) => ({
		data: () => {
			const [, what, days] = options().queryKey;
			return what === 'two-places'
				? { booksOn: days.goodsReceivedOn, booksOpen: true, creditIn: '2026-11', filedMonth: null }
				: undefined;
		},
	}),
}));

function form(lang: 'en' | 'bn') {
	const rules = dayRules(TODAY, { accountant: false, booksStartOn: '2026-04-01' }, () => ({ draft: true }));
	TestBed.configureTestingModule({
		imports: [EntryForm, TranslocoTestingModule.forRoot({ langs: {} })],
		providers: [
			rules.provider,
			{
				provide: ActivatedRoute,
				useValue: { snapshot: { paramMap: convertToParamMap({}), queryParamMap: convertToParamMap({}) } },
			},
			{ provide: Router, useValue: { navigate: vi.fn() } },
			{ provide: PurchasingGateway, useValue: { orders: () => of({ items: [], total: 0 }) } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal<string[]>([]) } },
		],
	});
	TestBed.overrideComponent(EntryForm, {
		remove: { imports: [LineSearch] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	speak(lang);
	const fixture = TestBed.createComponent(EntryForm);
	fixture.detectChanges();
	const host = fixture.nativeElement as HTMLElement;
	document.body.append(host);
	const box = host.querySelector('#pe_received')?.closest('app-date-box') as HTMLElement;
	const press = (target: Element | null | undefined) => {
		(target as HTMLElement).click();
		fixture.detectChanges();
	};
	const text = (of: Element | null | undefined) => of?.textContent?.replace(/\s+/g, ' ').trim();
	return {
		page: fixture.componentInstance,
		asked: rules.asked,
		press,
		opener: () => box.querySelector('.ri-calendar-line')?.closest('button'),
		menu: () => box.querySelector('[ngbdropdownmenu]') ?? document.querySelector('[ngbdropdownmenu].show'),
		text,
		lines: () => [...host.querySelectorAll('#pe_two_places p')].map(text),
		note: () => text(box.querySelector('.invalid-feedback')),
	};
}

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T06:00:00.000Z`) }));
afterEach(() => {
	TestBed.resetTestingModule();
	setDateLanguage('en');
	vi.useRealTimers();
});

describe('goods that came ten days ago, on a draft', () => {
	it.each([
		['en', 'Tue, 10 Nov 2026', /^Books: 10 Nov 2026, the day the goods came/],
		['bn', '10 নভেঃ 2026', /^খাতায়: 10 নভেঃ 2026, মাল যেদিন এসেছে/],
	] as const)('their true day is picked, and the two lines are said for it, in %s', (lang, day, books) => {
		const { page, asked, press, opener, menu, text, lines, note } = form(lang);
		press(opener());
		expect(asked).toContainEqual({ field: 'purchase.goodsReceivedOn' });
		const line = text(menu()?.querySelector('.help-text'));
		const words = speak(lang);
		expect(line).toContain(words['date_from_before_books']);
		expect(line).not.toContain(words['date_from_past_role_limit']);
		const cell = [...(menu() as Element).querySelectorAll('.ngb-dp-day')].find((one) =>
			one.getAttribute('aria-label')?.includes(day),
		);
		expect(cell?.classList).not.toContain('disabled');
		press(cell);
		expect([page.goodsReceivedOn(), note()]).toEqual(['2026-11-10', undefined]);
		expect(lines()[0]).toMatch(books);
		expect(lines()).toHaveLength(2);
	});
});
