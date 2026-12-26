import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { Table } from '@shared/ui/table/table';

import { DifferencesPage, yearStart } from './differences-page';
import { EntryList } from './entry-list';
import routes from './entry.routes';

import type { PurchaseDifference, PurchaseDifferenceQuery } from '@saha-textile/contracts';

/**
 * Purchases › Bills that differ (brief 26 B12): posted bill lines whose HSN or GST rate is not our product's, with
 * the supplier's wording and the reason given, for the CA; exported like every list, and opened from the entries.
 */

vi.mock('@core/purchasing/purchasing.gateway', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing.gateway')>()),
	injectEntriesQuery: () => ({ data: () => undefined }),
}));

const difference = (lineId: string, over: Partial<PurchaseDifference> = {}): PurchaseDifference => ({
	entryId: 'pe_7',
	entryNumber: 'PE/26-27/000007',
	supplierName: 'Banaras Silk Weavers',
	billNumber: 'BSW/118',
	billDate: '2026-10-12',
	lineId,
	title: 'Red Banarasi Katan Silk Saree',
	descriptionOnBill: 'Katan silk saree red',
	hsnOnBill: '6211',
	rateOnBill: 5,
	productHsn: '5007',
	productRatePct: 5,
	differReason: 'Supplier bills it as a garment',
	...over,
});
const ROWS = [
	// The HSN differs.
	difference('l1'),
	// The rate differs, with nothing as billed, no HSN on the bill and no reason.
	difference('l2', {
		supplierName: 'Ghosh, Sons',
		descriptionOnBill: null,
		hsnOnBill: null,
		productHsn: null,
		rateOnBill: 12,
		productRatePct: null,
		differReason: null,
	}),
];

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

async function differences(options: { rows?: PurchaseDifference[]; now?: string } = {}) {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(options.now ?? '2026-11-28T06:00:00.000Z'));
	TestBed.resetTestingModule();
	const gateway = { differences: vi.fn((_query: PurchaseDifferenceQuery) => of(options.rows ?? ROWS)) };
	TestBed.configureTestingModule({
		imports: [
			DifferencesPage,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: PurchasingGateway, useValue: gateway },
		],
	});
	const fixture = TestBed.createComponent(DifferencesPage);
	const settle = async () => {
		for (let i = 0; i < 6; i++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			await fixture.whenStable();
			fixture.detectChanges();
		}
	};
	fixture.detectChanges();
	await settle();
	const el = fixture.nativeElement as HTMLElement;
	const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();
	const cells = () =>
		[...el.querySelectorAll('#pe_differences tbody tr')].map((tr) =>
			[...tr.querySelectorAll('td')].map((td) => text(td)),
		);
	const enter = async (id: string, value: string) => {
		const box = el.querySelector(`#${id}`) as HTMLInputElement;
		box.value = value;
		box.dispatchEvent(new Event('input'));
		await settle();
	};
	return { fixture, page: fixture.componentInstance, gateway, el, cells, enter };
}

const capture = () => {
	const files: Blob[] = [];
	const names: string[] = [];
	URL.createObjectURL = vi.fn((blob: Blob) => {
		files.push(blob);
		return 'blob:differences';
	});
	URL.revokeObjectURL = vi.fn();
	vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
		names.push(this.download);
	});
	const lines = async () => (await (files.at(-1) as Blob).text()).replace(/^﻿/, '').split('\r\n');
	return { names, lines };
};

describe('the financial year’s first day (B12)', () => {
	it('is 1 April, the year turning on 1 April', () => {
		expect(['2026-04-01', '2026-03-31', '2027-01-15', '2026-11-28'].map((day) => yearStart(day))).toEqual([
			'2026-04-01',
			'2025-04-01',
			'2026-04-01',
			'2026-04-01',
		]);
	});
});

describe('Bills that differ (B12)', () => {
	it('opens on this financial year to today in India, and reads its lines', async () => {
		const { page, gateway } = await differences();
		expect([page.from(), page.to()]).toEqual(['2026-04-01', '2026-11-28']);
		expect(gateway.differences.mock.calls).toEqual([[{ from: '2026-04-01', to: '2026-11-28' }]]);
		// Half past midnight on 1 April in India starts the next year, though it is still 31 March in UTC.
		const april = await differences({ now: '2027-03-31T19:00:00.000Z' });
		expect([april.page.from(), april.page.to()]).toEqual(['2027-04-01', '2027-04-01']);
	});

	it('reads again for the days picked, and not while they run backwards or one is missing', async () => {
		const { gateway, enter } = await differences();
		await enter('pe_diff_from', '2026-10-01');
		expect(gateway.differences.mock.lastCall).toEqual([{ from: '2026-10-01', to: '2026-11-28' }]);
		const asked = gateway.differences.mock.calls.length;
		await enter('pe_diff_from', '2026-12-01');
		await enter('pe_diff_from', '');
		expect(gateway.differences.mock.calls).toHaveLength(asked);
	});

	it('shows each line’s supplier and bill, as billed, our product, HSN and rate in red where they differ, and the reason', async () => {
		const { el, cells } = await differences();
		expect(cells()).toEqual([
			[
				'Banaras Silk Weavers BSW/118 · 2026-10-12 · PE/26-27/000007',
				'Katan silk saree red',
				'Red Banarasi Katan Silk Saree',
				'6211 / 5007',
				'5 / 5',
				'Supplier bills it as a garment',
			],
			[
				'Ghosh, Sons BSW/118 · 2026-10-12 · PE/26-27/000007',
				'—',
				'Red Banarasi Katan Silk Saree',
				'— / —',
				'12 / —',
				'—',
			],
		]);
		const red = [...el.querySelectorAll('#pe_differences tbody tr')].map((tr) =>
			[3, 4].map((at) => tr.querySelectorAll('td')[at]?.classList.contains('text-danger')),
		);
		// Neither HSN on the second line is known: the same, so not in red.
		expect(red).toEqual([
			[true, false],
			[false, true],
		]);
		expect([(el.querySelector('#pe_diff_export') as HTMLButtonElement).disabled, el.textContent]).toEqual([
			false,
			expect.stringContaining('pe_diff_help'),
		]);
	});

	it('says when no bill differs, and offers no export', async () => {
		const { el, cells } = await differences({ rows: [] });
		expect([cells(), (el.querySelector('#pe_diff_export') as HTMLButtonElement).disabled]).toEqual([
			[['pe_diff_none']],
			true,
		]);
	});

	it('exports the lines for the CA, named for the days, nothing where none was given', async () => {
		const { el } = await differences();
		const { names, lines } = capture();
		(el.querySelector('#pe_diff_export') as HTMLButtonElement).click();
		expect(names).toEqual(['bills-that-differ-2026-04-01-2026-11-28.csv']);
		expect(await lines()).toEqual([
			'pe_diff_bill,supplier,pe_diff_entry,pe_diff_ours,pe_as_billed,HSN,%,pe_differ_reason',
			'BSW/118 · 2026-10-12,Banaras Silk Weavers,PE/26-27/000007,Red Banarasi Katan Silk Saree,Katan silk saree red,6211 / 5007,5 / 5,Supplier bills it as a garment',
			'BSW/118 · 2026-10-12,"Ghosh, Sons",PE/26-27/000007,Red Banarasi Katan Silk Saree,,— / —,12 / —,',
		]);
	});

	it('exports only the headings before the lines are read', async () => {
		const { page, enter } = await differences();
		await enter('pe_diff_to', '');
		const { lines } = capture();
		page.exportRows();
		expect(await lines()).toHaveLength(1);
	});
});

describe('where Bills that differ is found (B12)', () => {
	it('is /purchase-entries/differences', () => {
		expect(routes.find((r) => r.path === 'differences')?.component).toBe(DifferencesPage);
	});

	it('reads posted lines that differ between two days', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const http = TestBed.inject(HttpTestingController);
		TestBed.inject(PurchasingGateway).differences({ from: '2026-04-01', to: '2026-11-28' }).subscribe();
		http.expectOne(
			(req) =>
				req.method === 'GET' &&
				req.urlWithParams ===
					`${runtimeConfig.apiUrl}/admin/purchases/entries/differences?from=2026-04-01&to=2026-11-28`,
		).flush([]);
		http.verify();
	});

	it('is linked from the purchase entries, for someone who may make them', () => {
		const mount = (permissions: string[]) => {
			TestBed.resetTestingModule();
			TestBed.configureTestingModule({
				imports: [
					EntryList,
					TranslocoTestingModule.forRoot({
						langs: { en: {} },
						translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
						preloadLangs: true,
					}),
				],
				providers: [
					provideRouter([]),
					{ provide: PurchasingGateway, useValue: {} },
					{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
					{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
				],
			});
			TestBed.overrideComponent(EntryList, {
				remove: { imports: [Table] },
				add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
			});
			const fixture = TestBed.createComponent(EntryList);
			fixture.detectChanges();
			return fixture.nativeElement.querySelector('#pe_differences_open') as HTMLAnchorElement | null;
		};
		const link = mount(['purchase.index', 'purchase.create']) as HTMLAnchorElement;
		expect([link.getAttribute('href'), link.textContent?.trim()]).toEqual([
			'/purchase-entries/differences',
			'pe_diff_title',
		]);
		expect(mount(['purchase.index'])).toBeNull();
	});
});
