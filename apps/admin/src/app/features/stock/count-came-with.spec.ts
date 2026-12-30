import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, RouterModule, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoModule, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { RupeesPipe, ShortDatePipe, StockQuantityPipe } from '@core/purchasing/purchasing-format';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PluralPipe } from '@shared/pipes/language.pipes';
import { NarrowScreen } from '@shared/util/narrow-screen';

import { CountPage } from './count-page';

import type { StockCount, StockCountLine } from '@saha-textile/contracts';

/** A posted count says, under an item it had found over, which bill entered later brought those pieces. */

const line = (sku: string, over: Partial<StockCountLine>) =>
	({
		variantId: `v_${sku}`,
		productId: 'p1',
		sku,
		title: 'Tant saree',
		optionsLabel: '',
		soldBy: 'piece',
		atStart: 2,
		soldDuring: 0,
		expected: 2,
		counted: 5,
		difference: 3,
		valueINR: 9_000,
		note: null,
		...over,
	}) as unknown as StockCountLine;
const came = (gainINR: number | null, units = 3) => ({
	entryId: 'pe_1',
	number: 'PE/26-27/00041',
	units,
	goodsOn: '2026-12-08',
	enteredOn: '2026-12-26',
	gainINR,
});

async function notes(lines: StockCountLine[], lang: 'en' | 'bn' = 'en', narrow = false) {
	const count = {
		id: 'cnt_1',
		number: 'SC-9',
		label: 'Shelf',
		scope: { kind: 'skus', categoryIds: [], variantIds: [] },
		locationId: null,
		blind: false,
		counterIds: [],
		counterNames: [],
		status: 'posted',
		startedAt: '2026-12-10T06:00:00.000Z',
		lines,
		totals: { skus: lines.length, counted: lines.length, differences: lines.length },
	} as unknown as StockCount;
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [CountPage, TranslocoTestingModule.forRoot({ langs: {} })],
		providers: [
			provideTanStackQuery(new QueryClient()),
			provideRouter([]),
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'cnt_1' }) } } },
			{ provide: StockGateway, useValue: { count: () => of(count), places: () => of([]) } },
			{ provide: LocationsGateway, useValue: { chip: () => of({ current: null }) } },
			{ provide: NarrowScreen, useValue: { is: signal(narrow) } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			{
				provide: AuthStore,
				useValue: { administrator: () => false, permissions: signal([]), user: signal({ id: 'adm_1' }) },
			},
		],
	});
	TestBed.overrideComponent(CountPage, {
		set: {
			imports: [PluralPipe, RouterModule, RupeesPipe, ShortDatePipe, StockQuantityPipe, TranslocoModule],
			schemas: [CUSTOM_ELEMENTS_SCHEMA],
		},
	});
	speak(lang);
	const fixture = TestBed.createComponent(CountPage);
	const page = fixture.nativeElement as HTMLElement;
	await vi.waitFor(() => (fixture.detectChanges(), expect(page.querySelectorAll('tbody tr')).not.toHaveLength(0)));
	return {
		said: [...page.querySelectorAll('.count-came-with')].map((of) => of.textContent?.replace(/\s+/g, ' ').trim()),
		links: [...page.querySelectorAll('.count-came-with a')].map((of) => of.getAttribute('href')),
		under: [...page.querySelectorAll('tbody td:first-child small')].map((of) => [
			of.textContent?.replace(/\s+/g, ' ').trim(),
			of.classList.contains('text-wrap'),
		]),
	};
}

afterEach(() => setDateLanguage('en'));

describe('a counted item whose bill was entered after the count', () => {
	it('names the bill, its goods’ day and the gain turned back', async () => {
		const page = await notes([line('TANT-1', { cameWith: [came(9_000)] }), line('SILK-3', {})]);
		expect(page.said).toEqual([
			'3 of these came with a bill entered on 26 Dec 2026, for goods of 8 Dec 2026. Their gain of ₹9,000 is turned back. PE/26-27/00041',
		]);
		expect(page.links).toEqual(['/purchase-entries/pe_1']);
	});

	it('says no gain to a person who sees no cost, and metres as metres', async () => {
		const page = await notes([line('LINEN-2', { soldBy: 'metre', cameWith: [came(null, 125)] })]);
		expect(page.said).toEqual([
			'12.5 m of these came with a bill entered on 26 Dec 2026, for goods of 8 Dec 2026. PE/26-27/00041',
		]);
	});

	it.each([true, false])(
		'wraps the line about pieces that moved after the count on a card only (%s)',
		async (card) => {
			const lines = [line('TANT-1', { movedAfter: -1 }), line('SILK-3', { movedAfter: 2 })];
			const page = await notes(lines, 'en', card);
			expect(page.under.filter(([words]) => String(words).includes('after this was counted'))).toEqual([
				[expect.stringMatching(/^1 left stock/), card],
				[expect.stringMatching(/^2 came into stock/), card],
			]);
		},
	);

	it('says it in Bengali', async () => {
		const page = await notes([line('TANT-1', { cameWith: [came(9_000)] })], 'bn');
		expect(page.said[0]).toContain('26 ডিসেঃ 2026');
		expect(page.said[0]).toContain('₹9,000');
	});
});
