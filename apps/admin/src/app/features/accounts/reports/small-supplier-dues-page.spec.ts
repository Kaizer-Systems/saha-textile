import { readFileSync } from 'node:fs';

import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ReportsGateway } from '@core/accounts/reports.gateway';
import { Table } from '@shared/ui/table/table';

import { SmallSupplierDuesPage } from './small-supplier-dues-page';

import type { SmallSupplierDues } from '@saha-textile/contracts';

/** Accounts › Reports › Unpaid to small suppliers, for the CA, in English. */
const en = JSON.parse(readFileSync('public/assets/i18n/en.json', 'utf8')) as Record<string, string>;
type Row = SmallSupplierDues['rows'][number];

const row = (id: string, over: Partial<Row> = {}): Row => ({
	kind: 'purchaseEntry',
	id,
	number: `PE/${id}`,
	billNumber: `NW-${id}`,
	supplierId: 'sup_a',
	supplierName: 'Nadia <Weavers>',
	msme: { udyam: 'UDYAM-WB-10-0012345', size: 'micro', activity: 'manufacturer', agreedDays: null },
	acceptedOn: '2027-03-01',
	on: '2027-03-16',
	days: 15,
	basis: 'none_agreed',
	daysLate: 15,
	late: true,
	totalINR: 47_200,
	leftINR: 20_000,
	...over,
});
const report = (over: Partial<SmallSupplierDues> = {}): SmallSupplierDues => ({
	year: '2026-27',
	asAt: '2027-03-31',
	rows: [row('1')],
	totals: { lateINR: 20_000, withinINR: 0 },
	incomeTax: { name: 'Rule', code: '37(2)(g)', source: 'Act' },
	notAsked: [],
	...over,
});

async function open(answer: SmallSupplierDues | 'fails') {
	TestBed.resetTestingModule();
	const smallSupplierDues = vi.fn(() => (answer === 'fails' ? throwError(() => new Error('down')) : of(answer)));
	TestBed.configureTestingModule({
		imports: [
			SmallSupplierDuesPage,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ReportsGateway, useValue: { smallSupplierDues } },
		],
	});
	// The shared table has its own specs; what the page gives it is read from `table()`.
	TestBed.overrideComponent(SmallSupplierDuesPage, {
		remove: { imports: [Table] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(SmallSupplierDuesPage);
	for (let i = 0; i < 4; i++) {
		fixture.detectChanges();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
	}
	fixture.detectChanges();
	const text = (selector: string) =>
		(fixture.nativeElement as HTMLElement).querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
	return { fixture, page: fixture.componentInstance, smallSupplierDues, text };
}

describe('Unpaid to small suppliers', () => {
	it('lists nothing while the report can’t be read', async () => {
		const { page } = await open('fails');
		expect(page.table().data).toEqual([]);
	});

	it('totals what is past its day apart from what is not, with the income-tax section', async () => {
		const { text, page, smallSupplierDues } = await open(report({ totals: { lateINR: 20_000, withinINR: 500 } }));
		expect(smallSupplierDues).toHaveBeenCalledWith(page.year());
		expect(text('#ssd_totals')).toContain(
			'On 31 Mar 2027: ₹20,000 unpaid past its last day · ₹500 still within its days',
		);
		expect(text('#ssd_income_tax')).toBe(
			'What is past its last day is deducted from income only in the year it is paid (Income-tax Act, section 37(2)(g)).',
		);
		expect(text('#ssd_none')).toBeUndefined();
		expect((await open(report({ incomeTax: null }))).text('#ssd_income_tax')).toBeUndefined();
	});

	it('lists each bill with who they are, its last day and how it stood, and opens it', async () => {
		const { page } = await open(
			report({
				rows: [
					row('1'),
					row('2', { daysLate: 0, on: '2027-03-31' }),
					row('3', { late: false, daysLate: 0, on: '2027-04-04', kind: 'expenseBill' }),
					row('4', { kind: 'selfInvoice', billNumber: '', daysLate: 1 }),
					row('5', { kind: 'openingBill' }),
				],
			}),
		);
		const data = page.table().data ?? [];
		expect(data[0]).toMatchObject({
			supplier: 'Nadia &lt;Weavers&gt;<br>UDYAM-WB-10-0012345<br>Micro · Makes goods',
			bill: 'NW-1<br>Bill of ₹47,200',
			taken: '1 Mar 2027',
			last: '16 Mar 2027<br>15 days late',
			owed: '₹20,000',
		});
		expect(data.slice(1, 4).map((bill) => bill['last'])).toEqual([
			'31 Mar 2027<br>Not paid on that day',
			'4 Apr 2027<br>Within its days',
			'16 Mar 2027<br>1 day late',
		]);
		expect(data[3]?.['bill']).toBe('PE/4<br>Bill of ₹47,200');
		const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
		for (const bill of data) page.open(bill);
		expect(go.mock.calls.map(([path]) => path)).toEqual([
			['/purchase-entries', '1'],
			['/purchase-entries', '2'],
			['/expense-bills', '3'],
			['/accounts/self-invoices', '4'],
			['/suppliers', 'sup_a'],
		]);
	});

	it('says when nothing was unpaid, and names the suppliers nobody has asked', async () => {
		const { fixture, text } = await open(
			report({ rows: [], notAsked: [{ supplierId: 'sup_c', supplierName: 'Bose Traders', leftINR: 100 }] }),
		);
		expect(text('#ssd_none')).toBe('Nothing was unpaid to a micro or small supplier on 31 Mar 2027.');
		expect(text('#ssd_not_asked')).toContain('Bose Traders · ₹100');
		expect(fixture.nativeElement.querySelector('#ssd_not_asked a')?.getAttribute('href')).toBe('/suppliers/sup_c');
	});

	it('reads another year when one is picked, and says when it can’t be worked out', async () => {
		const { page, smallSupplierDues, fixture } = await open(report());
		const other = page.years.find((year) => year !== page.year()) as string;
		page.pickYear({ value: 'not a year' } as never);
		page.pickYear({ value: null } as never);
		page.pickYear({ value: other } as never);
		expect(page.year()).toBe(other);
		fixture.detectChanges();
		await fixture.whenStable();
		expect(smallSupplierDues).toHaveBeenLastCalledWith(other);
		expect((await open('fails')).text('.alert-warning')).toContain('The report could not be worked out.');
	});
});
