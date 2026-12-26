import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { ReportsGateway } from '@core/accounts/reports.gateway';
import { AuthStore } from '@core/state/auth.store';

import { REPORT_LIBRARY, ReportsLibraryPage } from './reports-library';

/** The reports list (accounts brief U1): the built-in groups, the saved reports by folder, and Find over both. */

const SAVED = [
	{ id: 's1', name: 'Sales by State', folder: 'Sales' },
	{ id: 's2', name: 'Sales by month', folder: 'Sales' },
	{ id: 's3', name: 'Cost centres', folder: 'Mine' },
];

async function open(permissions: string[] = [], saved: unknown = SAVED) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{
				provide: ReportsGateway,
				useValue: { saved: () => (saved === null ? throwError(() => new Error('down')) : of(saved)) },
			},
			{ provide: AuthStore, useValue: { permissions: () => permissions } },
			{
				provide: TranslocoService,
				useValue: { translate: (key: string) => key.replace('report_', '').replaceAll('_', ' ').toUpperCase() },
			},
		],
	});
	TestBed.overrideComponent(ReportsLibraryPage, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(ReportsLibraryPage);
	for (let i = 0; i < 4; i += 1) {
		fixture.detectChanges();
		await new Promise((done) => setTimeout(done, 5));
	}
	return fixture.componentInstance;
}

describe('the reports list', () => {
	it('leaves out a report this person may not open', async () => {
		const keys = (page: ReportsLibraryPage) =>
			page.groups().flatMap((group) => group.items.map((item) => item.key));
		const all = REPORT_LIBRARY.flatMap((group) => group.items.map((item) => item.key));
		expect(keys(await open(['accounts.lock']))).toEqual(all);
		expect(keys(await open())).toEqual(all.filter((key) => key !== 'audit_report'));
	});

	it('finds by the name shown, whatever its capitals, and drops a group with nothing left', async () => {
		const page = await open();
		page.find.set('  Ageing ');
		expect(page.groups().map((group) => [group.group, group.items.map((item) => item.key)])).toEqual([
			['receivables', ['customer_ageing', 'supplier_ageing']],
			['stock', ['stock_ageing']],
		]);
		expect(page.folders()).toEqual([]);
	});

	it('shows saved reports by folder, narrowed the same way, and none while they can’t be read', async () => {
		const page = await open();
		expect(page.folders()).toEqual([
			{
				folder: 'Sales',
				items: [
					{ id: 's1', name: 'Sales by State' },
					{ id: 's2', name: 'Sales by month' },
				],
			},
			{ folder: 'Mine', items: [{ id: 's3', name: 'Cost centres' }] },
		]);
		page.find.set('state');
		expect(page.folders()).toEqual([{ folder: 'Sales', items: [{ id: 's1', name: 'Sales by State' }] }]);
		expect((await open([], null)).folders()).toEqual([]);
	});
});
