import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { AuthStore } from '@core/state/auth.store';

import { Form3cdPage } from './form-3cd-page';

import type { Clause35Report } from '@saha-textile/contracts';

/** Form 3CD quantities: what each item traded in a books year, and whether a tax audit applies on its turnover. */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const item = (patch: Partial<Clause35Report['items'][number]>): Clause35Report['items'][number] => ({
	productId: 'p_1',
	title: 'Katan silk saree',
	soldBy: 'piece',
	opening: 10,
	openingLoaded: 0,
	purchases: 6,
	purchaseReturns: 1,
	sales: 8,
	salesReturns: 2,
	shortage: 1,
	excess: 0,
	other: 0,
	closing: 8,
	...patch,
});
const report = (taxAudit: Partial<Clause35Report['taxAudit']> = {}): Clause35Report => ({
	year: '2025-26',
	from: '2025-04-01',
	to: '2026-03-31',
	taxAudit: {
		turnoverINR: 5_000,
		turnoverFrom: 'books',
		limitINR: 9_000,
		lowCashLimitINR: null,
		applies: 'no',
		...taxAudit,
	},
	items: [
		item({}),
		item({ productId: 'p_2', title: 'Cotton <plain>', soldBy: 'metre', opening: 125, closing: 1_250 }),
	],
});

async function open(answer: Clause35Report | 'down') {
	const form3cdQuantities = vi.fn(() => (answer === 'down' ? throwError(() => new Error('down')) : of(answer)));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			Form3cdPage,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						c35_audit_no: 'No audit: {{turnover}} within {{limit}}',
						c35_audit_depends_on_cash_share: 'Depends: {{turnover}} over {{limit}}, within {{low}}',
						c35_audit_no_rule_data: 'Not known: {{turnover}}[{{limit}}][{{low}}]',
						c35_turnover_books: 'Books, {{from}} to {{to}}',
						c35_turnover_confirmed: 'Confirmed, {{from}} to {{to}}',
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
			{ provide: ReportsGateway, useValue: { form3cdQuantities } },
		],
	});
	const fixture = TestBed.createComponent(Form3cdPage);
	fixture.detectChanges();
	const page = fixture.componentInstance;
	expect(page.table().data).toEqual([]);
	await settle(fixture);
	const audit = () => (fixture.nativeElement.querySelector('#c35_tax_audit') as HTMLElement | null)?.textContent;
	return { fixture, page, form3cdQuantities, audit };
}

describe('Form 3CD quantities', () => {
	it('lists each item’s quantities for the last year ended, pieces as pieces and fabric in metres', async () => {
		const { page, form3cdQuantities } = await open(report());
		expect(page.years).toContain(page.year());
		expect(form3cdQuantities).toHaveBeenCalledWith(page.year());
		const { data, total } = page.table();
		expect(total).toBe(2);
		expect(data?.[0]).toMatchObject({
			id: 'p_1',
			title: 'Katan silk saree',
			opening: '10 pc',
			purchases: '6 pc',
			purchaseReturns: '1 pc',
			sales: '8 pc',
			salesReturns: '2 pc',
			shortage: '1 pc',
			closing: '8 pc',
		});
		expect(data?.[1]).toMatchObject({ title: 'Cotton &lt;plain&gt;', opening: '12.5 m', closing: '125 m' });
	});

	it('reads another year when one offered is picked, and stays on its year for anything else', async () => {
		const { fixture, page, form3cdQuantities } = await open(report());
		const other = page.years.find((year) => year !== page.year()) as string;
		page.pickYear({ value: other } as never);
		await settle(fixture);
		expect(form3cdQuantities).toHaveBeenLastCalledWith(other);
		expect(REPORT_KEYS.form3cd(other)).toContain(other);
		page.pickYear({ value: 'someday' } as never);
		page.pickYear({ value: null } as never);
		expect(page.year()).toBe(other);
	});

	it('says whether a tax audit applies, on which turnover, and leaves out a limit no rule gives', async () => {
		const within = await open(report());
		expect(within.audit()).toContain('No audit: ₹5,000.00 within ₹9,000.00');
		expect(within.audit()).toContain('Books, 1 Apr 2025 to 31 Mar 2026');
		const between = await open(
			report({
				applies: 'depends_on_cash_share',
				turnoverFrom: 'confirmed',
				limitINR: 4_000,
				lowCashLimitINR: 8_000,
			}),
		);
		expect(between.audit()).toContain('Depends: ₹5,000.00 over ₹4,000.00, within ₹8,000.00');
		expect(between.audit()).toContain('Confirmed, ');
		const unknown = await open(report({ applies: 'no_rule_data', limitINR: null }));
		expect(unknown.audit()).toContain('Not known: ₹5,000.00[][]');
	});

	it('says so when the report could not be read', async () => {
		const { fixture, audit } = await open('down');
		expect(audit()).toBeUndefined();
		expect(fixture.nativeElement.textContent).toContain('Could not be read');
	});
});
