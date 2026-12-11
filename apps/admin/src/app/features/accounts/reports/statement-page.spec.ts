import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ReportsGateway } from '@core/accounts/reports.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { openPdf, saveBlob } from '@core/purchasing/purchasing-format';
import { accountsRange } from '@features/accounts/accounts-period';

import { PlByLocationPage } from './pl-by-location-page';
import { StatementPage, longDate, periodText, statementAmount, wholeYear } from './statement-page';

import type { FinancialStatement, PlByLocation } from '@saha-textile/contracts';

vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	openPdf: vi.fn(),
	saveBlob: vi.fn(),
}));

/**
 * Statements brief v2 (approved 7 Dec 2026): the profit and loss account, the balance sheet and profit and loss by
 * location as the pictures draw them, and their PDF and Excel buttons.
 */

const WORDS = {
	stmt_for_year_ended: 'for the year ended {{date}}',
	stmt_for_period: 'for the period {{from}} to {{to}}',
	stmt_as_at: 'as at {{date}}',
	stmt_amounts_in: 'amounts in ₹',
	stmt_location_only: '{{name}} only',
	stmt_plloc_about: 'how each location did',
	stmt_col_year_ended: 'Year ended {{date}}',
	stmt_col_as_at: 'As at {{date}}',
	stmt_first_year: 'The first year of these books (they start on {{date}}), so the year before is blank.',
	stmt_books_start_blank: 'The books start on {{start}}, so there are no figures as at {{date}}.',
	stmt_balanced: 'Balanced: {{amount}} on both sides.',
	stmt_unbalanced: 'Not balanced: the two sides are {{amount}} apart.',
	stmt_unbalanced_last: '{{date}} column: the two sides are {{amount}} apart.',
	stmt_opening_this: '{{date}} column: the opening balances are {{amount}} apart (in {{line}}).',
	stmt_opening_cleared: '{{date}} column: were {{amount}} apart (in {{line}}); cleared during the year.',
	stmt_opening_still: '{{date}} column: were {{amount}} apart (in {{line}}); still apart on {{to}}.',
	stmt_total: 'Total',
	stmt_total_of: 'Total {{label}}',
	stmt_loss_year_capital: 'Loss for the year, taken to the capital account',
	stmt_overdraft: 'Bank overdraft: {{name}} (overdrawn)',
	stmt_as_on: 'As on {{date}}',
	statement_ledger_left_out: '{{ledger}} is left out',
	statement_ledger_not_itemised: '{{ledger}} is not listed',
	statement_source_missing: 'Missing: {{source}}',
};

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

function mount<T>(component: Type<T>, providers: unknown[], route: Record<string, string> = {}) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			component,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			provideHttpClient(),
			provideHttpClientTesting(),
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap(route)) } },
			{
				provide: LocationsGateway,
				useValue: {
					list: vi.fn(() =>
						of([
							{ id: 'l1', name: 'Barasat warehouse', active: true },
							{ id: 'l2', name: 'Old shop', active: false },
						]),
					),
				},
			},
			...(providers as never[]),
		],
	});
	const fixture = TestBed.createComponent(component);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance };
}

const el = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	fixture.nativeElement.querySelector(selector) as HTMLElement | null;
const all = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	[...fixture.nativeElement.querySelectorAll(selector)] as HTMLElement[];
const text = (node: HTMLElement | null | undefined) => (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
/** A row's cells, each as it reads, one space apart. */
const cells = (row: HTMLElement) =>
	[...row.querySelectorAll('td')]
		.map((cell) => text(cell as HTMLElement))
		.join(' ')
		.trim();
const pick = (control: HTMLElement | null, value: string) => {
	(control as HTMLSelectElement).value = value;
	(control as HTMLSelectElement).dispatchEvent(new Event('change'));
};

const COMPANY = {
	tradeName: 'K.R. Marketing',
	legalName: 'Ananya Sen',
	kind: 'proprietorship',
	pan: 'DBYPS6736R',
	cin: null,
	llpin: null,
	people: [],
	address: '',
	place: '',
	gstins: [],
};
const line = (over: Record<string, unknown>) => ({
	label: 'Line',
	words: null,
	depth: 1,
	note: null,
	thisPaise: 0,
	lastPaise: null,
	warn: [],
	...over,
});
const PROFIT_LOSS = {
	asAt: '2026-03-31',
	lastAsAt: '2025-03-31',
	rows: [],
	problems: ['report_ledger_left_out:Odd ledger', 'report_ledger_not_itemised:Petty', 'report_source_unknown:role:x'],
	code: 'RP-NCE-PL',
	name: 'Profit and loss account (non-corporate)',
	version: 1,
	capitalAccount: null,
	kind: 'profitLoss',
	from: '2025-04-01',
	to: '2026-03-31',
	compare: { from: '2024-04-01', to: '2025-03-31', blank: true },
	booksStartOn: '2025-04-01',
	financialYear: { from: '2025-04-01', to: '2026-03-31', label: '2025-26' },
	location: null,
	company: COMPANY,
	lines: [
		line({ key: 'income', kind: 'heading', label: 'Income', depth: 0, thisPaise: null }),
		line({ key: 'revenue', kind: 'line', label: 'Revenue from operations', note: 1, thisPaise: 41_836_470 }),
		line({
			key: 'income:total',
			kind: 'total',
			label: 'Income',
			words: 'totalOf',
			depth: 0,
			thisPaise: 41_836_470,
		}),
		line({ key: 'other', kind: 'line', label: 'Other expenses', depth: 3, thisPaise: 0 }),
		line({
			key: 'profit',
			kind: 'grand',
			label: 'Profit (loss) for the year',
			words: 'lossYearCapital',
			depth: 0,
			thisPaise: -593_607_674,
		}),
	],
	notes: [
		{
			number: 1,
			key: 'revenue',
			title: 'Revenue from operations',
			kind: 'ledgers',
			rows: [
				{ ledgerId: 'led_sales', label: 'Sales', words: null, paise: 41_675_060 },
				{ ledgerId: 'led_hdfc', label: 'HDFC CA', words: 'overdraft', paise: 161_410 },
			],
			paise: 41_836_470,
			openingOn: null,
		},
	],
	checks: [],
} as unknown as FinancialStatement;
const BALANCE_SHEET = {
	...PROFIT_LOSS,
	problems: [],
	kind: 'balanceSheet',
	from: '2026-03-31',
	to: '2026-03-31',
	compare: { from: '2025-03-31', to: '2025-03-31', blank: false },
	location: { id: 'l1', name: 'Barasat warehouse' },
	lines: [
		line({ key: 'owners', kind: 'line', label: "Owner's funds", note: 5, thisPaise: -10, lastPaise: 20 }),
		line({
			key: 'other',
			kind: 'line',
			label: 'Other current liabilities',
			thisPaise: 5,
			lastPaise: -5,
			warn: ['this', 'last'],
		}),
		line({
			key: 'funds:total',
			kind: 'grand',
			label: 'Funds',
			words: 'total',
			depth: 0,
			thisPaise: 175_236_927,
			lastPaise: 0,
		}),
	],
	notes: [
		{
			number: 5,
			key: 'owners',
			title: "Owner's funds",
			kind: 'capital',
			rows: [
				{ ledgerId: null, label: '', words: 'capitalOpening', paise: 137_849_307 },
				{ ledgerId: null, label: '', words: 'capitalDrawings', paise: -2_500_000 },
			],
			paise: -10,
			openingOn: '2025-04-01',
		},
	],
	checks: [
		{ kind: 'balanced', column: 'this', paise: 175_236_927, line: null, cleared: null },
		{ kind: 'unbalanced', column: 'this', paise: -100, line: null, cleared: null },
		{ kind: 'unbalanced', column: 'last', paise: 67_000_000, line: null, cleared: null },
		{ kind: 'openingDifference', column: 'this', paise: 50, line: 'Other current liabilities', cleared: null },
		{
			kind: 'openingDifference',
			column: 'last',
			paise: 67_000_000,
			line: 'Other current liabilities',
			cleared: true,
		},
		{ kind: 'openingDifference', column: 'last', paise: 67_000_000, line: null, cleared: false },
	],
} as unknown as FinancialStatement;

describe('a statement’s words and figures', () => {
	it('writes amounts in Indian grouping, losses in brackets, a dash for a blank or for nothing', () => {
		expect([
			statementAmount(593_607_674),
			statementAmount(-1),
			statementAmount(0),
			statementAmount(null),
			statementAmount(0, true),
			statementAmount(5, true),
		]).toEqual(['59,36,076.74', '(0.01)', '0.00', '—', '–', '0.05']);
	});

	it('reads days, financial years and whole years', () => {
		expect(longDate('2026-03-31')).toBe('31 March 2026');
		// Owner lock (12 Dec 2026): named as the company's own financial year, as the API sends it.
		const april = { from: '2025-04-01', to: '2026-03-31', label: '2025-26' };
		expect(periodText('2025-04-01', '2026-03-31', april)).toBe('FY 2025-26 · 1 Apr 2025 – 31 Mar 2026');
		expect(periodText('2026-04-01', '2026-05-02', april)).toBe('1 Apr – 2 May 2026');
		expect(periodText('2025-04-01', '2026-03-30', april)).toBe('1 Apr 2025 – 30 Mar 2026');
		expect(periodText('2025-04-01', '2026-03-31')).toBe('1 Apr 2025 – 31 Mar 2026');
		expect(periodText('2025-07-01', '2026-06-30', { from: '2025-07-01', to: '2026-06-30', label: '2025-26' })).toBe(
			'FY 2025-26 · 1 Jul 2025 – 30 Jun 2026',
		);
		expect(periodText('2026-01-01', '2026-12-31', { from: '2026-01-01', to: '2026-12-31', label: '2026' })).toBe(
			'FY 2026 · 1 Jan – 31 Dec 2026',
		);
		expect([
			wholeYear('2025-04-01', '2026-03-31'),
			wholeYear('2027-03-01', '2028-02-29'),
			wholeYear('2026-04-01', '2026-05-02'),
		]).toEqual([true, true, false]);
	});
});

describe('the profit and loss account (statements brief v2)', () => {
	const open = (statement: unknown = PROFIT_LOSS, extra: Record<string, unknown> = {}) => {
		const gateway = {
			statement: vi.fn(() => of(statement)),
			statementFile: vi.fn(() => of(new Blob(['%PDF']))),
			...extra,
		};
		return {
			...mount(StatementPage, [{ provide: ReportsGateway, useValue: gateway }], { kind: 'profitLoss' }),
			gateway,
		};
	};

	it('says what it is, for whom and for when; blank the year before the books; lines, totals and the loss', async () => {
		const { fixture, gateway } = open();
		await settle(fixture);
		const range = accountsRange({ period: 'this_fy' });
		expect(gateway.statement).toHaveBeenCalledWith('profitLoss', { ...range, compare: 'yearBefore' });
		expect(text(el(fixture, '#statement_title'))).toBe('stmt_title_pl');
		expect(text(el(fixture, '#statement_sub'))).toBe(
			'K.R. Marketing · for the year ended 31 March 2026 · amounts in ₹',
		);
		expect(text(el(fixture, '#statement_first_year'))).toBe(
			'The first year of these books (they start on 1 Apr 2025), so the year before is blank.',
		);
		expect(all(fixture, '.alert-warning').map(text)).toEqual([
			'Odd ledger is left out',
			'Petty is not listed',
			'Missing: report_source_unknown:role:x',
		]);
		expect(all(fixture, 'thead th').map(text)).toEqual([
			'statement_particulars',
			'stmt_note',
			'Year ended 31 Mar 2026',
			'Year ended 31 Mar 2025',
		]);
		const rows = all(fixture, 'tbody tr');
		expect(rows.map(text)).toEqual([
			'Income',
			'Revenue from operations 1 4,18,364.70 —',
			'Total income 4,18,364.70 —',
			'Other expenses 0.00 —',
			'Loss for the year, taken to the capital account (59,36,076.74) —',
		]);
		expect(rows[0]?.querySelector('td')?.getAttribute('colspan')).toBe('4');
		expect(rows[2]?.querySelector('td')?.classList.contains('border-top')).toBe(true);
		expect(rows[3]?.querySelector('td')?.classList.contains('ps-5')).toBe(true);
		expect(rows[4]?.classList.contains('statement-grand')).toBe(true);
		expect(rows[4]?.querySelectorAll('td')[2]?.classList.contains('text-danger')).toBe(true);
	});

	it('opens a note to its ledgers, each a link to its ledger statement, and closes it again', async () => {
		const { fixture } = open();
		await settle(fixture);
		const toggle = el(fixture, 'tbody a[role=button]') as HTMLElement;
		expect(toggle.querySelector('i')?.className).toContain('ri-arrow-right-s-line');
		toggle.click();
		await settle(fixture);
		expect(toggle.getAttribute('aria-expanded')).toBe('true');
		expect(all(fixture, 'tbody tr a.txt-primary').map((a) => [text(a), a.getAttribute('href')])).toEqual([
			['Sales', '/accounts/ledgers/led_sales'],
			['Bank overdraft: HDFC CA (overdrawn)', '/accounts/ledgers/led_hdfc'],
		]);
		toggle.click();
		await settle(fixture);
		expect(all(fixture, 'tbody tr a.txt-primary')).toHaveLength(0);
	});

	it('names a period that is the company’s financial year by the year the API sends (owner lock, 12 Dec 2026)', async () => {
		const { fixture, page } = open({
			...PROFIT_LOSS,
			financialYear: { from: '2025-07-01', to: '2026-06-30', label: '2025-26' },
		});
		await settle(fixture);
		expect(page.periodText('2025-07-01', '2026-06-30')).toBe('FY 2025-26 · 1 Jul 2025 – 30 Jun 2026');
		expect(page.periodText('2025-04-01', '2026-03-31')).toBe('1 Apr 2025 – 31 Mar 2026');
	});

	it('hides the Note column with Show notes off, and asks again for a comparison, a location or a period', async () => {
		const { fixture, page, gateway } = open({
			...PROFIT_LOSS,
			compare: null,
			location: { id: 'l1', name: 'Barasat warehouse' },
		});
		await settle(fixture);
		expect(all(fixture, '#statement_location option').map(text)).toEqual([
			'stmt_whole_business',
			'Barasat warehouse',
		]);
		expect(all(fixture, '#statement_compare option').map(text)).toEqual([
			'stmt_year_before',
			'stmt_compare_nothing',
		]);
		expect(text(el(fixture, '#statement_sub'))).toContain('Barasat warehouse only');
		(el(fixture, '#statement_notes') as HTMLInputElement).click();
		await settle(fixture);
		expect(page.showNotes()).toBe(false);
		expect(all(fixture, 'thead th')).toHaveLength(2);
		expect(el(fixture, 'tbody a[role=button]')).toBeNull();
		pick(el(fixture, '#statement_compare'), 'none');
		pick(el(fixture, '#statement_location'), 'l1');
		page.setPeriod({ period: 'custom', from: '2026-04-01', to: '2026-05-02' });
		await settle(fixture);
		expect(gateway.statement).toHaveBeenLastCalledWith('profitLoss', {
			from: '2026-04-01',
			to: '2026-05-02',
			compare: 'none',
			locationId: 'l1',
		});
		expect(text(el(fixture, '#statement_period a'))).toBe('1 Apr – 2 May 2026');
	});

	it('names a shorter period by its days, and a company’s statement of profit and loss', async () => {
		const { fixture, page } = open({
			...PROFIT_LOSS,
			from: '2026-04-01',
			to: '2026-05-02',
			compare: { from: '2025-04-01', to: '2025-05-02', blank: false },
			company: { ...COMPANY, kind: 'private_limited' },
		});
		await settle(fixture);
		expect(text(el(fixture, '#statement_title'))).toBe('stmt_title_pl_company');
		expect(text(el(fixture, '#statement_sub'))).toBe(
			'K.R. Marketing · for the period 1 April 2026 to 2 May 2026 · amounts in ₹',
		);
		expect(all(fixture, 'thead th').map(text).slice(2)).toEqual([
			'1 Apr 2026 – 2 May 2026',
			'1 Apr 2025 – 2 May 2025',
		]);
		expect(el(fixture, '#statement_first_year')).toBeNull();
		expect(page.title({ ...COMPANY, kind: 'partnership' } as never)).toBe('stmt_title_pl');
		expect(page.title(undefined)).toBe('stmt_title_pl');
	});

	it('opens the API’s PDF and saves its workbook, with the screen’s choices and notes', async () => {
		const { fixture, page, gateway } = open();
		await settle(fixture);
		(el(fixture, '#statement_pdf') as HTMLButtonElement).click();
		await settle(fixture);
		const range = accountsRange({ period: 'this_fy' });
		expect(gateway.statementFile).toHaveBeenCalledWith('profitLoss', 'pdf', {
			...range,
			compare: 'yearBefore',
			notes: 'yes',
		});
		expect(openPdf).toHaveBeenCalled();
		page.showNotes.set(false);
		await page.file('xlsx');
		expect(gateway.statementFile).toHaveBeenLastCalledWith(
			'profitLoss',
			'xlsx',
			expect.objectContaining({ notes: 'no' }),
		);
		expect(saveBlob).toHaveBeenLastCalledWith(
			`profit-and-loss-${range.from}-to-${range.to}.xlsx`,
			expect.any(Blob),
		);
		// A refusal is toasted by the admin; nothing opens and the buttons come back.
		vi.mocked(openPdf).mockClear();
		gateway.statementFile.mockReturnValue(throwError(() => new Error('down')) as never);
		await page.file('pdf');
		expect(openPdf).not.toHaveBeenCalled();
		expect(page.busy()).toBe(false);
	});

	it('says when the statement cannot be read, with the buttons off', async () => {
		const { fixture } = open(undefined, { statement: vi.fn(() => throwError(() => new Error('down'))) });
		await settle(fixture);
		expect(text(el(fixture, '.alert-warning'))).toBe('statement_problem');
		expect((el(fixture, '#statement_pdf') as HTMLButtonElement).disabled).toBe(true);
		expect(el(fixture, '#statement_sub')).toBeNull();
	});
});

describe('the balance sheet (statements brief v2)', () => {
	const open = (statement: unknown = BALANCE_SHEET) => {
		const gateway = { statement: vi.fn(() => of(statement)), statementFile: vi.fn(() => of(new Blob(['x']))) };
		return { ...mount(StatementPage, [{ provide: ReportsGateway, useValue: gateway }]), gateway };
	};

	it('opens as at today with last year-end to compare, its checks in words, and a capital account as a note', async () => {
		const { fixture, page, gateway } = open();
		await settle(fixture);
		expect(page.kind()).toBe('balanceSheet');
		expect(gateway.statement).toHaveBeenCalledWith('balanceSheet', { asAt: page.asAt(), compare: 'yearBefore' });
		expect(text(el(fixture, '#statement_title'))).toBe('stmt_title_bs');
		expect(text(el(fixture, '#statement_sub'))).toBe(
			'K.R. Marketing · Barasat warehouse only · as at 31 March 2026 · amounts in ₹',
		);
		// The company's last year-end, from the year the API sent (owner lock, 12 Dec 2026).
		expect(page.lastYearEnd()).toBe(page.dayText('2025-03-31'));
		expect(text(el(fixture, '#statement_compare option'))).toBe(page.dayText('2025-03-31'));
		expect(all(fixture, '#statement_checks .alert').map(text)).toEqual([
			'Balanced: 17,52,369.27 on both sides.',
			'Not balanced: the two sides are 1 apart.',
			'31 Mar 2025 column: the two sides are 6,70,000 apart.',
			'31 Mar 2026 column: the opening balances are 0.50 apart (in Other current liabilities).',
			'31 Mar 2025 column: were 6,70,000 apart (in Other current liabilities); cleared during the year.',
			'31 Mar 2025 column: were 6,70,000 apart (in ); still apart on 31 Mar 2026.',
		]);
		expect(
			all(fixture, '#statement_checks .alert').map(
				(a) => a.className.match(/alert-(success|danger|warning)/)?.[1],
			),
		).toEqual(['success', 'danger', 'danger', 'warning', 'warning', 'warning']);
		expect(all(fixture, 'thead th').map(text).slice(2)).toEqual(['As at 31 Mar 2026', 'As at 31 Mar 2025']);
		const other = all(fixture, 'tbody tr')[1]?.querySelectorAll('td');
		expect([
			other?.[2]?.classList.contains('text-warning'),
			other?.[3]?.classList.contains('text-warning'),
		]).toEqual([true, true]);
		(el(fixture, 'tbody a[role=button]') as HTMLElement).click();
		await settle(fixture);
		expect(all(fixture, 'tbody tr span.small').map(text)).toEqual(['As on 1 Apr 2025', 'cap_row_drawings']);
		page.setDay({ period: 'custom', from: '2026-03-31', to: '2026-03-31' });
		await settle(fixture);
		expect(gateway.statement).toHaveBeenLastCalledWith(
			'balanceSheet',
			expect.objectContaining({ asAt: '2026-03-31' }),
		);
		await page.file('xlsx');
		expect(saveBlob).toHaveBeenLastCalledWith('balance-sheet-2026-03-31.xlsx', expect.any(Blob));
	});

	it('says whether the open gift card lots agree with their ledger (brief "Gift cards", 7 Dec 2026)', async () => {
		const { fixture, page } = open();
		await settle(fixture);
		const sheet = BALANCE_SHEET as FinancialStatement;
		const check = { column: 'this', line: null, cleared: null } as const;
		expect(page.checkText({ ...check, kind: 'giftCardsAgree', paise: 48_250_000 }, sheet)).toBe(
			'stmt_gift_cards_agree',
		);
		expect(
			page.checkText({ ...check, kind: 'giftCardsApart', paise: 48_250_000, lotsPaise: 48_000_000 }, sheet),
		).toBe('stmt_gift_cards_apart');
		expect(page.checkText({ ...check, kind: 'giftCardsApart', paise: -100 }, sheet)).toBe('stmt_gift_cards_apart');
	});

	it('keeps a firm’s partners’ capital and current accounts below, a column each', async () => {
		const column = (name: string, otherPaise: number) => ({
			name,
			openingPaise: 100,
			broughtInPaise: 50,
			profitPaise: -20,
			drawingsPaise: 10,
			otherPaise,
			closingPaise: 120 + otherPaise,
		});
		const firm = {
			...BALANCE_SHEET,
			checks: [],
			capitalAccount: {
				style: 'columns',
				underKey: 'partners',
				replaces: [],
				openingOn: '2025-04-01',
				columns: [column('A Sen', 0), column('B Sen', 5)],
			},
		};
		const { fixture } = open(firm);
		await settle(fixture);
		const table = el(fixture, '#statement_capital_accounts') as HTMLElement;
		expect([...table.querySelectorAll('thead th')].map((th) => text(th as HTMLElement))).toEqual([
			'cap_partners_title',
			'A Sen',
			'B Sen',
		]);
		expect([...table.querySelectorAll('tbody tr')].map((tr) => cells(tr as HTMLElement))).toEqual([
			'cap_row_balance 1.00 1.00',
			'cap_row_brought_in 0.50 0.50',
			'cap_row_share (0.20) (0.20)',
			'cap_row_drawings (0.10) (0.10)',
			'cap_row_other 0.00 0.05',
			'cap_row_balance 1.20 1.25',
		]);
		const plain = open({ ...firm, capitalAccount: { ...firm.capitalAccount, columns: [column('A Sen', 0)] } });
		await settle(plain.fixture);
		expect(all(plain.fixture, '#statement_capital_accounts tbody tr')).toHaveLength(5);
	});

	it('says "the year before" until the API has sent the company’s year', async () => {
		const { fixture, page } = open({ ...BALANCE_SHEET, financialYear: undefined });
		await settle(fixture);
		expect(page.lastYearEnd()).toBeNull();
		expect(text(el(fixture, '#statement_compare option'))).toBe('stmt_year_before');
	});

	it('says when the day compared with lies before the books start', async () => {
		const { fixture } = open({
			...BALANCE_SHEET,
			compare: { from: '2024-03-31', to: '2024-03-31', blank: true },
			checks: [],
		});
		await settle(fixture);
		expect(text(el(fixture, '#statement_first_year'))).toBe(
			'The books start on 1 Apr 2025, so there are no figures as at 31 Mar 2024.',
		);
		expect(el(fixture, '#statement_checks')).toBeNull();
	});
});

const BY_LOCATION = {
	from: '2025-04-01',
	to: '2026-03-31',
	code: 'RP-NCE-PL',
	name: 'P&L',
	locations: [
		{ id: 'a', name: 'Barasat warehouse', shortCode: 'BAR' },
		{ id: 'b', name: 'Head office', shortCode: '' },
	],
	rows: [
		{
			key: 'income',
			label: 'Income',
			depth: 0,
			side: 'credit',
			byLocation: { a: 42_286_470 },
			totalPaise: 42_286_470,
		},
		{
			key: 'rent',
			label: 'Rent',
			depth: 1,
			side: 'debit',
			byLocation: { a: 0, b: 1_800_000 },
			totalPaise: 1_800_000,
		},
		{
			key: 'profit',
			label: 'Profit (loss) for the year',
			depth: 0,
			side: 'credit',
			byLocation: { a: -100, b: 0 },
			totalPaise: -100,
		},
	],
	problems: [],
	company: COMPANY,
	financialYear: { from: '2025-04-01', to: '2026-03-31', label: '2025-26' },
} as unknown as PlByLocation;

describe('profit and loss by location (statements brief v2)', () => {
	const open = (report: unknown = BY_LOCATION, extra: Record<string, unknown> = {}) => {
		const gateway = {
			plByLocation: vi.fn(() => of(report)),
			plByLocationFile: vi.fn(() => of(new Blob(['x']))),
			...extra,
		};
		return { ...mount(PlByLocationPage, [{ provide: ReportsGateway, useValue: gateway }]), gateway };
	};

	it('heads each column with the short code and the name, a dash for nothing, losses in brackets', async () => {
		const { fixture, page, gateway } = open();
		await settle(fixture);
		expect(gateway.plByLocation).toHaveBeenCalledWith(accountsRange({ period: 'this_fy' }));
		expect(text(el(fixture, '#plloc_sub'))).toBe(
			'K.R. Marketing · for the year ended 31 March 2026 · amounts in ₹ · how each location did',
		);
		expect(el(fixture, 'table')?.classList.contains('table-sticky-first')).toBe(true);
		expect(all(fixture, 'thead th').map(text)).toEqual([
			'statement_particulars',
			'BAR Barasat warehouse',
			'Head office Head office',
			'total',
		]);
		expect(all(fixture, 'tbody tr').map(cells)).toEqual([
			'Income 4,22,864.70 – 4,22,864.70',
			'Profit (loss) for the year (1.00) – (1.00)',
		]);
		expect(all(fixture, 'tbody tr')[1]?.classList.contains('statement-grand')).toBe(true);
		(el(fixture, '#plloc_notes') as HTMLInputElement).click();
		await settle(fixture);
		expect(all(fixture, 'tbody tr').map(cells)[1]).toBe('Rent – 18,000.00 18,000.00');
		page.setPeriod({ period: 'custom', from: '2026-04-01', to: '2026-05-02' });
		await settle(fixture);
		expect(gateway.plByLocation).toHaveBeenLastCalledWith({ from: '2026-04-01', to: '2026-05-02' });
		// The company's financial year, as the API sends it, is named as that year (owner lock, 12 Dec 2026).
		expect(page.periodText('2025-04-01', '2026-03-31')).toBe('FY 2025-26 · 1 Apr 2025 – 31 Mar 2026');
	});

	it('names a shorter period and makes the files with or without every line', async () => {
		const { fixture, page, gateway } = open({
			...BY_LOCATION,
			from: '2026-04-01',
			to: '2026-05-02',
			company: undefined,
			rows: BY_LOCATION.rows.slice(0, 1),
		});
		await settle(fixture);
		expect(text(el(fixture, '#plloc_sub'))).toBe(
			'for the period 1 April 2026 to 2 May 2026 · amounts in ₹ · how each location did',
		);
		expect(all(fixture, 'tbody tr')[0]?.classList.contains('statement-grand')).toBe(false);
		const range = accountsRange({ period: 'this_fy' });
		(el(fixture, '#plloc_pdf') as HTMLButtonElement).click();
		await settle(fixture);
		expect(gateway.plByLocationFile).toHaveBeenCalledWith('pdf', { ...range, notes: 'no' });
		expect(openPdf).toHaveBeenCalled();
		page.showNotes.set(true);
		await page.file('xlsx');
		expect(gateway.plByLocationFile).toHaveBeenLastCalledWith('xlsx', { ...range, notes: 'yes' });
		expect(saveBlob).toHaveBeenLastCalledWith(`pl-by-location-${range.from}-to-${range.to}.xlsx`, expect.any(Blob));
		gateway.plByLocationFile.mockReturnValue(throwError(() => new Error('down')) as never);
		vi.mocked(saveBlob).mockClear();
		await page.file('xlsx');
		expect(saveBlob).not.toHaveBeenCalled();
	});

	it('says when the report cannot be read', async () => {
		const { fixture } = open(undefined, { plByLocation: vi.fn(() => throwError(() => new Error('down'))) });
		await settle(fixture);
		expect(text(el(fixture, '.alert-warning'))).toBe('statement_problem');
		expect((el(fixture, '#plloc_pdf') as HTMLButtonElement).disabled).toBe(true);
	});
});
