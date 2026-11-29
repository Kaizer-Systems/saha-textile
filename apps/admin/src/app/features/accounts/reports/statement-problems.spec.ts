import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ReportsGateway } from '@core/accounts/reports.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { ExportMenu } from '@shared/ui/export-menu/export-menu';

import { StatementPage } from './statement-page';

/**
 * A statement's problems in words (brief 26 B13): a ledger with a balance that no line of the statement reads is
 * named, so the totals don't leave it out unseen; a line reading a source the books don't have says so, as before.
 */

const WORDS = {
	statement_ledger_left_out: '{{ledger}} is left out of the totals',
	statement_ledger_not_itemised: '{{ledger}} is on no line above the profit',
	statement_source_missing: 'No such source in the books: {{source}}',
};
const statement = (problems: string[]) => ({
	asAt: '2027-03-31',
	lastAsAt: null,
	code: 'BS-PROPRIETOR',
	name: 'Balance sheet (proprietorship)',
	version: 3,
	problems,
	rows: [{ key: 'assets', label: 'Assets', depth: 0, thisYearPaise: 12_000_000, lastYearPaise: null }],
});

async function statementPage(problems: string[]) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			StatementPage,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ kind: 'balanceSheet' })) } },
			{ provide: ReportsGateway, useValue: { statement: vi.fn(() => of(statement(problems))) } },
			{ provide: LocationsGateway, useValue: { list: vi.fn(() => of([])) } },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
		],
	});
	TestBed.overrideComponent(StatementPage, {
		remove: { imports: [ExportMenu] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(StatementPage);
	fixture.detectChanges();
	await vi.waitFor(() => {
		fixture.detectChanges();
		expect(fixture.componentInstance.statement.data()).toBeTruthy();
	});
	fixture.detectChanges();
	const alerts = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.alert-warning')].map((a) =>
		a.textContent?.trim(),
	);
	return { page: fixture.componentInstance, alerts };
}

describe('a statement’s problems in words (B13)', () => {
	it('names a ledger the statement leaves out, a colon in its name and all, and a missing source as before', async () => {
		const { alerts } = await statementPage([
			'report_ledger_left_out:Salary payable: March',
			'report_source_unknown',
		]);
		expect(alerts).toEqual([
			'Salary payable: March is left out of the totals',
			'No such source in the books: report_source_unknown',
		]);
	});

	it('names a ledger in the profit that no line above it lists (owner, 29 Nov 2026)', async () => {
		const { alerts } = await statementPage(['report_ledger_not_itemised:Electricity: shop']);
		expect(alerts).toEqual(['Electricity: shop is on no line above the profit']);
	});

	it('shows no problem when there is none', async () => {
		const { alerts } = await statementPage([]);
		expect(alerts).toEqual([]);
	});

	it('names the ledger in both languages’ words', () => {
		for (const lang of ['en', 'bn']) {
			const words = JSON.parse(
				readFileSync(resolve(__dirname, `../../../../../public/assets/i18n/${lang}.json`), 'utf8'),
			) as Record<string, string>;
			expect(words['statement_ledger_left_out']).toMatch(/\{\{\s*ledger\s*\}\}/);
			expect(words['statement_ledger_not_itemised']).toMatch(/\{\{\s*ledger\s*\}\}/);
		}
	});
});
