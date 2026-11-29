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

import { capitalFigure, capitalRows, statementCsv, StatementPage } from './statement-page';

import type { CapitalAccount, FinancialStatement } from '@saha-textile/contracts';

/** Revision 6, C3: the owners' funds as a capital account on the balance sheet, on screen and in the export. */

const WORDS = {
	cap_row_opening: 'Capital as on {{date}}',
	cap_row_brought_in: 'Add: capital brought in',
	cap_row_profit: 'Add: profit for the year',
	cap_row_loss: 'Less: loss for the year',
	cap_row_share: "Add: the year's share, less TDS",
	cap_row_drawings: 'Less: drawings',
	cap_row_other: 'Other entries',
	cap_row_balance: 'Balance as on {{date}}',
	cap_partners_title: "Partners' capital and current accounts",
};
const words = (key: string, params: Record<string, string> = {}) =>
	(WORDS as Record<string, string>)[key]?.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => params[name] ?? '') ?? key;

const column = (patch: Record<string, unknown> = {}) => ({
	name: '',
	openingPaise: 40_000_000,
	broughtInPaise: 100_000_000,
	profitPaise: -102_822_624,
	drawingsPaise: 2_500_000,
	otherPaise: 0,
	closingPaise: 34_677_376,
	...patch,
});
/** K.R. Marketing at 31 March 2027, as the year-of-books test works it out. */
const OWNER: CapitalAccount = {
	style: 'rows',
	underKey: 'owners_funds',
	replaces: ['year_profit'],
	openingOn: '2026-04-01',
	columns: [column()],
};
const FIRM: CapitalAccount = {
	style: 'columns',
	underKey: 'partners_capital',
	replaces: [],
	openingOn: '2026-04-01',
	columns: [
		column({
			name: 'Partner One capital',
			openingPaise: 50_000_000,
			broughtInPaise: 10_000_000,
			profitPaise: 0,
			drawingsPaise: 0,
			closingPaise: 60_000_000,
		}),
		column({
			name: 'Partner One current account',
			openingPaise: 0,
			broughtInPaise: 0,
			profitPaise: 42_124_741,
			drawingsPaise: 6_000_000,
			closingPaise: 36_124_741,
		}),
	],
};
const statement = (capitalAccount: CapitalAccount | null, lastAsAt: string | null = null): FinancialStatement => ({
	asAt: '2027-03-31',
	lastAsAt,
	code: 'RP-NCE-BS-PROP',
	name: 'Balance sheet',
	version: 1,
	problems: [],
	capitalAccount,
	rows: [
		{
			key: 'funds',
			label: "Owner's funds and liabilities",
			depth: 0,
			side: 'credit',
			thisYearPaise: 49_445_676,
			lastYearPaise: lastAsAt ? 1 : null,
			ledgers: [],
		},
		{
			key: 'owners_funds',
			label: "Owner's funds",
			depth: 1,
			side: 'credit',
			thisYearPaise: 34_677_376,
			lastYearPaise: lastAsAt ? 2 : null,
			ledgers: [],
		},
		{
			key: 'year_profit',
			label: 'Profit (loss) for the year',
			depth: 2,
			side: 'credit',
			thisYearPaise: -102_822_624,
			lastYearPaise: lastAsAt ? 3 : null,
			ledgers: [],
		},
		{
			key: 'partners_capital',
			label: "Partners' capital accounts",
			depth: 1,
			side: 'credit',
			thisYearPaise: 60_000_000,
			lastYearPaise: lastAsAt ? 4 : null,
			ledgers: [],
		},
	],
});

describe('the capital account’s rows', () => {
	it('reads a proprietor’s year: the opening, brought in, the loss or profit and drawings, the owner’s funds above', () => {
		const rows = capitalRows(OWNER, '2027-03-31');
		const first = OWNER.columns[0]!;
		expect(rows.map((r) => [r.label, r.paise(first)])).toEqual([
			['cap_row_opening', 40_000_000],
			['cap_row_brought_in', 100_000_000],
			['cap_row_loss', -102_822_624],
			['cap_row_drawings', -2_500_000],
		]);
		expect(rows[0]?.params).toEqual({ date: expect.stringContaining('2026') });
		const profit = { ...OWNER, columns: [column({ profitPaise: 5_000, otherPaise: 7 })] };
		expect(capitalRows(profit, '2027-03-31').map((r) => r.label)).toEqual([
			'cap_row_opening',
			'cap_row_brought_in',
			'cap_row_profit',
			'cap_row_drawings',
			'cap_row_other',
		]);
		expect(capitalRows(profit, '2027-03-31')[4]?.paise(profit.columns[0]!)).toBe(7);
	});

	it('gives a firm’s partners their share less TDS and each account’s balance on the day', () => {
		const rows = capitalRows(FIRM, '2027-03-31');
		expect(rows.map((r) => r.label)).toEqual([
			'cap_row_balance',
			'cap_row_brought_in',
			'cap_row_share',
			'cap_row_drawings',
			'cap_row_balance',
		]);
		expect(rows.map((r) => r.paise(FIRM.columns[1]!))).toEqual([0, 0, 42_124_741, -6_000_000, 36_124_741]);
		expect(rows[4]?.params).toEqual({ date: expect.stringContaining('2027') });
	});

	it('brackets what goes out, as a capital account prints it', () => {
		expect(capitalFigure(-2_500_000)).toBe('(₹25,000.00)');
		expect(capitalFigure(40_000_000)).toBe('₹4,00,000.00');
	});
});

describe('the capital account in the export', () => {
	it('puts a proprietor’s rows under the owner’s funds in place of the loss row', () => {
		const { rows } = statementCsv(statement(OWNER, '2026-03-31'), words);
		expect(rows.map((r) => r[0])).toEqual([
			"Owner's funds and liabilities",
			"  Owner's funds",
			'    Capital as on 1 Apr 2026',
			'    Add: capital brought in',
			'    Less: loss for the year',
			'    Less: drawings',
			"  Partners' capital accounts",
		]);
		expect(rows[4]).toEqual(['    Less: loss for the year', -1_028_226.24, null]);
		// Without the words (or a capital account) the rows are the statement's own.
		expect(statementCsv(statement(OWNER)).rows).toHaveLength(4);
		expect(statementCsv(statement(null), words).rows).toHaveLength(4);
	});

	it('follows a firm’s statement with its partners’ accounts, a column each', () => {
		const { rows } = statementCsv(statement(FIRM), words);
		expect(rows.slice(4)).toEqual([
			[],
			["Partners' capital and current accounts", 'Partner One capital', 'Partner One current account'],
			['Balance as on 1 Apr 2026', 500_000, 0],
			['Add: capital brought in', 100_000, 0],
			["Add: the year's share, less TDS", 0, 421_247.41],
			['Less: drawings', 0, -60_000],
			['Balance as on 31 Mar 2027', 600_000, 361_247.41],
		]);
	});
});

async function statementPage(s: FinancialStatement) {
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
			{ provide: ReportsGateway, useValue: { statement: vi.fn(() => of(s)) } },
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
	return { page: fixture.componentInstance, root: fixture.nativeElement as HTMLElement };
}

describe('the capital account on the balance sheet', () => {
	it('shows a proprietor’s capital account under the owner’s funds, the loss row gone', async () => {
		const { page, root } = await statementPage(statement(OWNER, '2026-03-31'));
		const text = root.textContent ?? '';
		expect(text).toContain('Capital as on');
		expect(text).toContain('(₹10,28,226.24)');
		expect(text).not.toContain('Profit (loss) for the year');
		expect(root.querySelector('#statement_capital_accounts')).toBeNull();
		expect(page.ownerFigure(OWNER, capitalRows(OWNER, '2027-03-31')[3]!)).toBe('(₹25,000.00)');
		// The Export menu carries the same rows, in words.
		expect(
			page
				.exportSource(statement(OWNER))()
				.rows.map((r) => r[0]),
		).toContain('    Less: drawings');
	});

	it('shows a firm’s partners’ accounts in their own table', async () => {
		const { root } = await statementPage(statement(FIRM));
		const table = root.querySelector('#statement_capital_accounts');
		expect(table?.textContent).toContain('Partner One current account');
		expect(table?.textContent).toContain('₹3,61,247.41');
		expect(table?.querySelectorAll('tbody tr')).toHaveLength(5);
		expect(root.textContent).toContain('Profit (loss) for the year');
	});
});
