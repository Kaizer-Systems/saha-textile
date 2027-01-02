import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { AuthStore } from '@core/state/auth.store';

import { DUE_WITHIN_CHOICES, StatutoryDuesPage, duePeriod } from './statutory-dues-page';

import type { StatutoryDue, StatutoryDues } from '@saha-textile/contracts';

/** Statutory dues: every GST, TDS and payroll payment or return that is overdue, due soon or due later. */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const due = (patch: Partial<StatutoryDue>): StatutoryDue => ({
	area: 'gst',
	kind: 'GSTR-3B',
	period: '2026-04',
	of: null,
	due: '2026-05-20',
	owedPaise: null,
	status: 'later',
	...patch,
});
const dues = (patch: Partial<StatutoryDues> = {}): StatutoryDues => ({
	rows: [
		due({ of: '19AAAAA0000A1Z5', status: 'overdue' }),
		due({ area: 'tds', kind: 'tds_payment', owedPaise: 125_050, status: 'soon' }),
		due({ area: 'payroll', kind: 'pf' }),
	],
	tanMissing: null,
	gstSkipped: [],
	...patch,
});

async function open(answer: StatutoryDues | 'down') {
	const statutoryDues = vi.fn(() => (answer === 'down' ? throwError(() => new Error('down')) : of(answer)));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			StatutoryDuesPage,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						dues_within_days: 'within {{days}} days',
						dues_tds_payment: 'TDS payable',
						payroll_return_pf: 'Provident fund',
						payroll_return_tds: 'TDS on salary',
						tds_form: 'Form {{form}}',
						dues_status_overdue: 'Overdue',
						dues_status_soon: 'Due soon',
						dues_status_later: 'Later',
						dues_tan_missing: 'No TAN since {{since}}',
						dues_tan_missing_by: 'No TAN since {{since}}, apply by {{by}}',
						dues_gst_skipped: 'Not read: {{gstins}}',
						statement_problem: 'Could not be read',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: AuthStore, useValue: { permissions: signal(['accounts.index']) } },
			{ provide: ReportsGateway, useValue: { statutoryDues } },
		],
	});
	const fixture = TestBed.createComponent(StatutoryDuesPage);
	fixture.detectChanges();
	const page = fixture.componentInstance;
	expect(page.table().data).toEqual([]);
	await settle(fixture);
	const text = (id: string) => (fixture.nativeElement.querySelector(id) as HTMLElement | null)?.textContent;
	return { fixture, page, statutoryDues, text };
}

describe('Statutory dues', () => {
	it('names each due, its month, its day, what is still owed and how it stands', async () => {
		const { page } = await open(dues());
		const { data = [], total } = page.table();
		expect(total).toBe(3);
		const [gst, tds, pf] = data;
		expect(gst).toMatchObject({ period: 'April 2026', due: '20 May 2026', owed: '—' });
		expect(gst?.what).toContain('GSTR-3B');
		expect(gst?.what).toContain('19AAAAA0000A1Z5');
		expect(gst?.status).toContain('Overdue');
		expect(tds).toMatchObject({ what: 'TDS payable', owed: '₹1,250.50' });
		expect(tds?.status).toContain('Due soon');
		expect(pf?.what).toBe('Provident fund');
		expect(pf?.status).toContain('Later');
		expect(new Set(data.map((row) => row.id)).size).toBe(3);
	});

	it('calls the return of salary TDS by its form, when the rules name one', async () => {
		const salary = { area: 'payroll', kind: 'tds', period: '2026-10' } as const;
		const { page } = await open(dues({ rows: [due({ ...salary, form: '138' }), due(salary)] }));
		expect(page.table().data?.map((row) => row.what)).toEqual(['TDS on salary · Form 138', 'TDS on salary']);
	});

	it('reads a month by its name, and the annual return’s year, or anything else, as it is', () => {
		expect(duePeriod({ kind: 'GSTR-1', period: '2026-04' }, 'en')).toBe('April 2026');
		// The financial year 2010-11 reads like a month.
		expect(duePeriod({ kind: 'GSTR-9', period: '2010-11' }, 'en')).toBe('2010-11');
		expect(duePeriod({ kind: 'GSTR-9C', period: '2026-27' }, 'en')).toBe('2026-27');
		expect(duePeriod({ kind: 'lwf', period: '2026-H1' }, 'en')).toBe('2026-H1');
	});

	it('looks as many days ahead as picked, and no other number', async () => {
		const { fixture, page, statutoryDues } = await open(dues());
		expect(page.withinOptions()).toHaveLength(DUE_WITHIN_CHOICES.length);
		expect(page.withinOptions()).toContainEqual(expect.objectContaining({ value: '30', label: 'within 30 days' }));
		expect(statutoryDues).toHaveBeenLastCalledWith(DUE_WITHIN_CHOICES[0]);
		page.pickWithin({ value: '30' } as never);
		await settle(fixture);
		expect(statutoryDues).toHaveBeenLastCalledWith(30);
		expect(REPORT_KEYS.statutoryDues(30)).toContain(30);
		page.pickWithin({ value: '31' } as never);
		expect(page.within()).toBe(30);
	});

	it('says when TDS was deducted with no TAN, and which GSTINs’ due dates could not be read', async () => {
		const quiet = await open(dues());
		expect([quiet.text('#dues_tan_missing'), quiet.text('#dues_gst_skipped')]).toEqual([undefined, undefined]);
		const by = await open(
			dues({
				tanMissing: { since: '2026-04', applyBy: '2026-05-31' },
				gstSkipped: ['19AAAAA0000A1Z5', '16AAAAA0000A1ZB'],
			}),
		);
		expect(by.text('#dues_tan_missing')).toContain('No TAN since April 2026, apply by 31 May 2026');
		expect(by.text('#dues_gst_skipped')).toContain('Not read: 19AAAAA0000A1Z5, 16AAAAA0000A1ZB');
		const undated = await open(dues({ tanMissing: { since: '2026-04', applyBy: null } }));
		expect(undated.text('#dues_tan_missing')?.trim()).toBe('No TAN since April 2026');
	});

	it('says so when the dues could not be read', async () => {
		const { fixture } = await open('down');
		expect(fixture.nativeElement.textContent).toContain('Could not be read');
	});
});
