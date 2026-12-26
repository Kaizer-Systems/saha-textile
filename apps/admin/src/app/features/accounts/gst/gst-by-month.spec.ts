// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, type Observable, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GST_KEYS, GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { CompanyGateway } from '@core/company/company.gateway';
import { runtimeConfig } from '@core/config/runtime-config';
import { dayLimits, pickDay } from '@core/date-rules/day-limits.testing';

import routes from '../edocs.routes';
import { GstByMonthPage, financialYearMonths } from './gst-by-month-page';
import { GST_REPORTS } from './gst-reports-page';

import type { GstMonthQuery, GstMonthRow, GstYear, GstYears } from '@saha-textile/contracts';

/**
 * Accounts › GST › Input and output tax by month (brief 26 B11): for one GSTIN and a range of months, each month's
 * output tax, input credit beside its GSTR-2B, credit reversed, tax paid in cash and credit carried, split CGST,
 * SGST and IGST, exported as a spreadsheet.
 */

const split = (cgst: number, sgst: number, igst: number) => ({ cgst, sgst, igst, total: cgst + sgst + igst });
const row = (month: string, over: Partial<GstMonthRow> = {}): GstMonthRow => ({
	month,
	output: split(90_000, 90_000, 18_000),
	input: split(45_000, 45_000, 0),
	reversed: split(1_000, 1_000, 0),
	paidInCashPaise: 1_00_000,
	carried: split(5_000, 5_000, 0),
	in2b: split(45_000, 45_000, 0),
	...over,
});
const ROWS = [
	// The credit taken matches the GSTR-2B.
	row('2026-04'),
	// More taken than the GSTR-2B allows.
	row('2026-05', { in2b: split(40_000, 40_000, 0) }),
	// No GSTR-2B imported yet.
	row('2026-06', { in2b: null }),
];
const REGISTRATIONS = [
	{ id: 'reg_old', gstin: '19AAACK1234A1Z0', active: false },
	{ id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', active: true },
	{ id: 'reg_od', gstin: '21DBYPS6736R1ZQ' },
];

afterEach(() => {
	vi.restoreAllMocks();
});

async function byMonth(
	options: {
		registrations?: unknown[];
		rows?: GstMonthRow[];
		first?: string;
		last?: string;
		year?: GstYear;
		unread?: true;
	} = {},
) {
	TestBed.resetTestingModule();
	const gateway = {
		byMonth: vi.fn((_query: GstMonthQuery) => of(options.rows ?? ROWS)),
		// GST's financial year today falls in, as the API reads it from the rule data (28 November 2026 unless given).
		years: vi.fn((): Observable<GstYears> =>
			options.unread
				? NEVER
				: of({
						current: options.year ?? { label: '2026-27', from: '2026-04-01', to: '2027-03-31' },
						past: [],
					}),
		),
	};
	TestBed.configureTestingModule({
		imports: [
			GstByMonthPage,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			dayLimits('2026-11-28', {
				first: options.first ? { on: options.first, why: 'before_books' } : null,
				last: { on: options.last ?? '2026-11', why: 'after_today' },
			}).provider,
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: GstReturnsGateway, useValue: gateway },
			{ provide: CompanyGateway, useValue: { registrations: () => of(options.registrations ?? REGISTRATIONS) } },
		],
	});
	const fixture = TestBed.createComponent(GstByMonthPage);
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
		[...el.querySelectorAll('#gst_by_month tbody tr')].map((tr) =>
			[...tr.querySelectorAll('td')].map((td) => text(td)),
		);
	const enter = async (id: string, value: string) => {
		const box = el.querySelector(`#${id}`) as HTMLSelectElement;
		box.value = value;
		box.dispatchEvent(new Event('change'));
		await settle();
	};
	const pick = async (id: string, month: string) => {
		pickDay(el.querySelector(`#${id}`), month);
		await settle();
	};
	return { fixture, page: fixture.componentInstance, gateway, el, text, cells, enter, pick, settle };
}

describe('the financial year’s months (B11)', () => {
	it('are the first and last months of the year the API read from the rule data', () => {
		expect(financialYearMonths({ from: '2026-04-01', to: '2027-03-31' })).toEqual({
			from: '2026-04',
			to: '2027-03',
		});
		expect(financialYearMonths({ from: '2025-01-01', to: '2025-12-31' })).toEqual({
			from: '2025-01',
			to: '2025-12',
		});
	});
});

describe('Input and output tax by month (B11)', () => {
	it('names no month and reads nothing before the API has said which financial year runs', async () => {
		const { page, gateway } = await byMonth({ unread: true });
		expect([page.from(), page.to(), page.registrationId()]).toEqual(['', '', 'reg_wb']);
		expect(gateway.byMonth).not.toHaveBeenCalled();
	});

	it('opens on this financial year’s months so far and the first GSTIN in use, and reads them', async () => {
		const { page, gateway, el } = await byMonth();
		expect([page.from(), page.to(), page.registrationId()]).toEqual(['2026-04', '2026-11', 'reg_wb']);
		expect(gateway.byMonth.mock.calls).toEqual([[{ gstRegistrationId: 'reg_wb', from: '2026-04', to: '2026-11' }]]);
		const options = [...(el.querySelector('#gst_month_registration') as HTMLSelectElement).options];
		expect(options.map((o) => [o.value, o.textContent?.trim()])).toEqual([
			['reg_wb', 'GSTIN: 19DBYPS6736R1ZZ'],
			['reg_od', 'GSTIN: 21DBYPS6736R1ZQ'],
		]);
		// The year is the API's answer for today, never worked out on the page: half past midnight on 1 April in India
		// the API names the next year, and the page opens on its months.
		const april = await byMonth({
			last: '2027-04',
			year: { label: '2027-28', from: '2027-04-01', to: '2028-03-31' },
		});
		expect([april.page.from(), april.page.to()]).toEqual(['2027-04', '2027-04']);
		// Books that began in July are read from the month of their eve.
		const july = await byMonth({ first: '2026-06' });
		expect([july.page.from(), july.page.to()]).toEqual(['2026-06', '2026-11']);
	});

	it('reads again for the months and GSTIN picked, and not while the months run backwards', async () => {
		const { gateway, enter, pick } = await byMonth();
		await enter('gst_month_registration', 'reg_od');
		await pick('gst_month_from', '2026-09');
		await pick('gst_month_to', '2026-10');
		expect(gateway.byMonth.mock.lastCall).toEqual([
			{ gstRegistrationId: 'reg_od', from: '2026-09', to: '2026-10' },
		]);
		const asked = gateway.byMonth.mock.calls.length;
		await pick('gst_month_from', '2026-11');
		expect(gateway.byMonth.mock.calls).toHaveLength(asked);
	});

	it('reads nothing with no GSTIN in use', async () => {
		const { page, gateway, cells } = await byMonth({
			registrations: [{ id: 'reg_old', gstin: 'X', active: false }],
		});
		expect([page.registrationId(), gateway.byMonth.mock.calls, cells()]).toEqual(['', [], [['gst_by_month_none']]]);
	});

	it('shows each month’s totals split CGST · SGST · IGST, and the GSTR-2B credit beside the credit taken', async () => {
		const { el, cells } = await byMonth();
		expect(cells()).toEqual([
			[
				'April 2026',
				'₹1,980.00 ₹900.00 · ₹900.00 · ₹180.00',
				'₹900.00 gst_in_2b ₹900.00',
				'₹20.00',
				'₹1,000.00',
				'₹100.00 ₹50.00 · ₹50.00 · ₹0.00',
			],
			[
				'May 2026',
				'₹1,980.00 ₹900.00 · ₹900.00 · ₹180.00',
				'₹900.00 gst_in_2b ₹800.00',
				'₹20.00',
				'₹1,000.00',
				'₹100.00 ₹50.00 · ₹50.00 · ₹0.00',
			],
			[
				'June 2026',
				'₹1,980.00 ₹900.00 · ₹900.00 · ₹180.00',
				'₹900.00 gst_no_2b',
				'₹20.00',
				'₹1,000.00',
				'₹100.00 ₹50.00 · ₹50.00 · ₹0.00',
			],
		]);
		// The GSTR-2B line is in red only when it differs from the credit taken.
		const twoB = [...el.querySelectorAll('#gst_by_month tbody tr')].map((tr) => {
			const line = tr.querySelectorAll('td')[2]?.querySelector('small') as HTMLElement;
			return [line.classList.contains('text-muted'), line.classList.contains('text-danger')];
		});
		expect(twoB).toEqual([
			[true, false],
			[false, true],
			[true, false],
		]);
		expect([(el.querySelector('#gst_month_export') as HTMLButtonElement).disabled, el.textContent]).toEqual([
			false,
			expect.stringContaining('gst_by_month_help'),
		]);
	});

	it('says when there are no months, and offers no export', async () => {
		const { el, cells } = await byMonth({ rows: [] });
		expect([cells(), (el.querySelector('#gst_month_export') as HTMLButtonElement).disabled]).toEqual([
			[['gst_by_month_none']],
			true,
		]);
	});

	it('exports the months in rupees, named for the GSTIN and the months, the GSTR-2B empty where none is imported', async () => {
		const { el, page } = await byMonth();
		const files: Blob[] = [];
		URL.createObjectURL = vi.fn((blob: Blob) => {
			files.push(blob);
			return 'blob:gst';
		});
		URL.revokeObjectURL = vi.fn();
		const names: string[] = [];
		vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
			names.push(this.download);
		});
		(el.querySelector('#gst_month_export') as HTMLButtonElement).click();
		expect(names).toEqual(['gst-by-month-19DBYPS6736R1ZZ-2026-04-2026-11.csv']);
		expect((await (files[0] as Blob).text()).replace(/^﻿/, '').split('\r\n')).toEqual([
			'gst_month,gst_output CGST,gst_output SGST,gst_output IGST,gst_input CGST,gst_input SGST,gst_input IGST,gst_in_2b,gst_reversed,gst_paid_cash,gst_carried',
			'2026-04,900,900,180,450,450,0,900,20,1000,100',
			'2026-05,900,900,180,450,450,0,800,20,1000,100',
			'2026-06,900,900,180,450,450,0,,20,1000,100',
		]);
		// A GSTIN no longer in use leaves the name without one.
		page.registrationId.set('reg_gone');
		page.exportRows();
		expect(names.at(-1)).toBe('gst-by-month--2026-04-2026-11.csv');
	});

	it('exports only the headings before the months are read', async () => {
		const { page } = await byMonth({ registrations: [] });
		const files: Blob[] = [];
		URL.createObjectURL = vi.fn((blob: Blob) => {
			files.push(blob);
			return 'blob:gst';
		});
		URL.revokeObjectURL = vi.fn();
		vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
		page.exportRows();
		expect((await (files[0] as Blob).text()).split('\r\n')).toHaveLength(1);
	});
});

describe('where Input and output tax by month is found (B11)', () => {
	it('is the last GST report, at /accounts/gst/by-month', async () => {
		expect(GST_REPORTS.at(-1)).toEqual({
			key: 'by_month',
			name: null,
			forWhom: 'any_time',
			link: '/accounts/gst/by-month',
		});
		const route = routes.find((r) => r.path === 'gst/by-month');
		expect(await route?.loadComponent?.()).toBe(GstByMonthPage);
	});

	it('is read from the books by GSTIN and months, under its own key', () => {
		const query = { gstRegistrationId: 'reg/wb', from: '2026-04', to: '2027-03' };
		expect(GST_KEYS.byMonth(query)).toEqual(['gst-returns', 'by-month', query]);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const http = TestBed.inject(HttpTestingController);
		TestBed.inject(GstReturnsGateway).byMonth(query).subscribe();
		http.expectOne(
			(req) =>
				req.method === 'GET' &&
				req.urlWithParams ===
					`${runtimeConfig.apiUrl}/admin/accounts/gst/by-month?gstRegistrationId=reg/wb&from=2026-04&to=2027-03`,
		).flush([]);
		http.verify();
	});
});
