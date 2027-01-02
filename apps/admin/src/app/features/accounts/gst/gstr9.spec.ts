import { ApplicationRef, TemplateRef, signal, type EmbeddedViewRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { CompanyGateway } from '@core/company/company.gateway';
import { downloadCsv } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { choose } from '@shared/ui/select/select.testing';

import { Gstr9Page, figure, monthAgrees, pastYears, yearOf } from './gstr9-page';
import { MarkFiledPopup } from './mark-filed-popup';

import type { GstYears } from '@saha-textile/contracts';

const filing = vi.hoisted(() => ({ takeBack: vi.fn() }));
vi.mock('./mark-filed-popup', async (original) => ({
	...(await original<typeof import('./mark-filed-popup')>()),
	askTakeBackFiling: filing.takeBack,
}));
vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	downloadCsv: vi.fn(),
}));

/** GSTR-9 against the books (accounts brief G9) and each month's returns against the books (G7). */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const refusal = (code: string) => ({ error: { message: code } });

const ROWS = [
	{ table: '4', returns: 12_500_000, books: 12_500_000, unit: 'paise', note: '' },
	{
		table: '5',
		returns: 300_000,
		books: 250_000,
		unit: 'paise',
		note: 'Export bill dated 31 March, posted in April',
	},
	{ table: '6', returns: 900_000, books: 950_000, unit: 'paise', note: '' },
	{ table: '7', returns: 40_000, books: 40_000, unit: 'paise', note: 'Reversed and reclaimed in the same year' },
	{ table: '17', returns: 14, books: 15, unit: 'count', note: '' },
];
const MONTHS = [
	{
		month: '2025-04',
		gstr1Tax: 1_000_000,
		gstr3bTax: 1_000_050,
		booksTax: 1_000_000,
		gstr3bCredit: 400_000,
		booksCredit: 400_100,
	},
	{ month: '2025-05', gstr1Tax: null, gstr3bTax: null, booksTax: 800_000, gstr3bCredit: null, booksCredit: 300_000 },
	{
		month: '2025-06',
		gstr1Tax: 700_000,
		gstr3bTax: 690_000,
		booksTax: 700_000,
		gstr3bCredit: 200_000,
		booksCredit: 200_000,
	},
];
const OPEN = { month: '2025-03', arn: null, filedOn: null, canMark: true, canTakeBack: false };
const ANNUAL = { gstin: '19ABCDE1234F1Z5', year: '2024-25', rows: ROWS, months: MONTHS, filing: OPEN, version: 6 };
const REGISTRATIONS = [
	{ id: 'r0', gstin: '27AAAAA0000A1Z5', active: false },
	{ id: 'r1', gstin: '19ABCDE1234F1Z5' },
];

interface Opened {
	close: ReturnType<typeof vi.fn>;
	dismiss: ReturnType<typeof vi.fn>;
	view: EmbeddedViewRef<unknown>;
}

function mount(
	gst: Record<string, unknown>,
	options: { year?: string; permissions?: string[]; registrations?: unknown[]; administrator?: boolean } = {},
) {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.gst-test-modal').forEach((node) => node.remove());
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	const opened: Opened[] = [];
	TestBed.configureTestingModule({
		imports: [
			Gstr9Page,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(queries),
			provideRouter([]),
			{ provide: GstReturnsGateway, useValue: { years: vi.fn(() => of(GST_YEARS)), ...gst } },
			{
				provide: CompanyGateway,
				useValue: { registrations: vi.fn(() => of(options.registrations ?? REGISTRATIONS)) },
			},
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: {
					permissions: signal(options.permissions ?? ['accounts.index', 'accounts.edit']),
					administrator: signal(!!options.administrator),
				},
			},
			{ provide: LedgerGateway, useValue: {} },
			{
				provide: ActivatedRoute,
				useValue: { queryParamMap: of(convertToParamMap(options.year ? { year: options.year } : {})) },
			},
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: TemplateRef<unknown>) => {
						const ref = { close: vi.fn(), dismiss: vi.fn() };
						const view = content.createEmbeddedView({ $implicit: ref });
						TestBed.inject(ApplicationRef).attachView(view);
						view.detectChanges();
						const holder = document.createElement('div');
						holder.className = 'gst-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						opened.push({ ...ref, view });
						return ref;
					}),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(Gstr9Page);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, notifier, invalidate, opened };
}

const el = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	fixture.nativeElement.querySelector(selector) as HTMLElement | null;
const table = (fixture: { nativeElement: HTMLElement }, index: number) =>
	([...fixture.nativeElement.querySelectorAll('tbody')][index]?.querySelectorAll('tr') ??
		[]) as NodeListOf<HTMLElement>;
const tds = (row: HTMLElement | undefined) => [...(row?.querySelectorAll('td') ?? [])] as HTMLElement[];
const modal = (selector: string) => document.querySelector(`.gst-test-modal ${selector}`) as HTMLElement | null;

/** GST's financial years as the API reads them from RS-YEARS on 24 November 2026. */
const GST_YEARS: GstYears = {
	current: { label: '2026-27', from: '2026-04-01', to: '2027-03-31' },
	past: [
		{ label: '2025-26', from: '2025-04-01', to: '2026-03-31' },
		{ label: '2024-25', from: '2024-04-01', to: '2025-03-31' },
		{ label: '2023-24', from: '2023-04-01', to: '2024-03-31' },
	],
};

describe('the year and the figures', () => {
	it('names the year today falls in as the API read it, and none until it is known', () => {
		expect(yearOf(GST_YEARS)).toBe('2026-27');
		expect(yearOf(undefined)).toBe('');
	});

	it('offers the years gone by that the API read from the rule data, newest first', () => {
		expect(pastYears(GST_YEARS)).toEqual(['2025-26', '2024-25', '2023-24']);
		expect(pastYears(undefined)).toEqual([]);
	});

	it('shows a count as it is and an amount in rupees', () => {
		expect(figure({ unit: 'count' }, 14)).toBe('14');
		expect(figure({ unit: 'paise' }, 123_456)).toBe('₹1,234.56');
		expect(figure({ unit: 'paise' }, -100_000)).toBe('−₹1,000.00');
		expect(figure({ unit: 'count' }, -1)).toBe('-1');
	});

	it('takes a month as agreeing when every filed figure is within ₹1 of the books, ignoring returns not filed', () => {
		const month = {
			month: '2025-04',
			gstr1Tax: 1_000,
			gstr3bTax: 1_000,
			booksTax: 1_000,
			gstr3bCredit: 500,
			booksCredit: 500,
		};
		expect(monthAgrees(month)).toBe(true);
		expect(monthAgrees({ ...month, gstr1Tax: null, gstr3bTax: null, gstr3bCredit: null })).toBe(true);
		expect(monthAgrees({ ...month, gstr1Tax: 1_100 })).toBe(true);
		expect(monthAgrees({ ...month, gstr1Tax: 1_101 })).toBe(false);
		expect(monthAgrees({ ...month, gstr3bTax: 899 })).toBe(false);
		expect(monthAgrees({ ...month, gstr3bCredit: 700 })).toBe(false);
	});
});

describe('the GSTR-9 page (G9)', () => {
	it('opens last year for the first active GSTIN when no year is asked for', async () => {
		const annual = vi.fn(() => of(ANNUAL));
		const { fixture, page } = mount({ annual });
		await settle(fixture);
		expect(page.years()).toEqual(pastYears(GST_YEARS));
		expect(page.year()).toBe(page.years()[0]);
		expect(page.registrationId()).toBe('r1');
		expect(annual).toHaveBeenCalledWith({ gstRegistrationId: 'r1', year: page.years()[0] });
		const year = el(fixture, '#gstr9_year') as HTMLElement;
		choose(year, page.years()[2]);
		await settle(fixture);
		expect(annual).toHaveBeenLastCalledWith({ gstRegistrationId: 'r1', year: page.years()[2] });
	});

	it('opens the year the calendar asked for, and reads nothing without a GSTIN', async () => {
		const annual = vi.fn(() => of(ANNUAL));
		const asked = mount({ annual }, { year: '2024-25' });
		await settle(asked.fixture);
		expect(asked.page.year()).toBe('2024-25');
		expect(annual).toHaveBeenCalledWith({ gstRegistrationId: 'r1', year: '2024-25' });
		expect(el(asked.fixture, 'h5.mb-1')?.textContent).toContain('GSTR-9 · 2024-25');

		const none = vi.fn(() => of(ANNUAL));
		const empty = mount({ annual: none }, { registrations: [] });
		await settle(empty.fixture);
		expect(empty.page.registrationId()).toBe('');
		expect(none).not.toHaveBeenCalled();
		expect(el(empty.fixture, '#gstr9_export')).toBeNull();
	});

	it('shows each table beside the books, its difference and whether it is explained', async () => {
		const { fixture } = mount({ annual: vi.fn(() => of(ANNUAL)) }, { year: '2024-25' });
		await settle(fixture);
		expect(el(fixture, 'small')?.textContent).toContain('19ABCDE1234F1Z5');
		const rows = table(fixture, 0);
		expect(rows).toHaveLength(5);
		const explained = (i: number) => tds(rows[i])[4] as HTMLElement;
		expect(explained(0).textContent).toContain('✓');
		expect(explained(1).textContent).toContain('Export bill dated 31 March');
		expect(explained(1).querySelector('.text-danger')).toBeNull();
		expect(explained(2).textContent).toContain('gstr9_not_explained');
		expect(explained(2).querySelector('.text-danger')).not.toBeNull();
		expect(explained(3).textContent).toContain('Reversed and reclaimed');
		expect(explained(3).textContent).not.toContain('✓');
		expect(
			tds(rows[1])
				.slice(1, 4)
				.map((td) => td.textContent?.trim()),
		).toEqual(['₹3,000.00', '₹2,500.00', '₹500.00']);
		expect(
			tds(rows[4])
				.slice(1, 4)
				.map((td) => td.textContent?.trim()),
		).toEqual(['14', '15', '—']);
		// Books above the returns: the difference keeps its minus sign.
		expect(tds(rows[2])[3]?.textContent?.trim()).toBe('−₹500.00');
		expect(fixture.nativeElement.querySelectorAll('button[title="gstr9_explain"]')).toHaveLength(5);
	});

	it('checks each month’s returns against the books, with a dash for a return not filed', async () => {
		const { fixture } = mount({ annual: vi.fn(() => of(ANNUAL)) }, { year: '2024-25' });
		await settle(fixture);
		const months = table(fixture, 1);
		expect(months).toHaveLength(3);
		expect(tds(months[0])[6]?.textContent?.trim()).toBe('✓');
		expect(tds(months[0])[6]?.classList.contains('text-danger')).toBe(false);
		expect(tds(months[1]).map((td) => td.textContent?.trim())).toEqual([
			'2025-05',
			'—',
			'₹8,000.00',
			'—',
			'—',
			'₹3,000.00',
			'✓',
		]);
		expect(tds(months[2])[6]?.textContent?.trim()).toBe('gstr9_differs');
		expect(tds(months[2])[6]?.classList.contains('text-danger')).toBe(true);
	});

	it('says when the year cannot be read', async () => {
		const { fixture } = mount({ annual: vi.fn(() => throwError(() => new Error('down'))) }, { year: '2024-25' });
		await settle(fixture);
		expect(el(fixture, '.alert-warning')?.textContent).toContain('gstr9_problem');
		expect(fixture.nativeElement.querySelectorAll('tbody')).toHaveLength(0);
	});

	it('lets only someone who may edit explain a difference', async () => {
		const { fixture } = mount(
			{ annual: vi.fn(() => of(ANNUAL)) },
			{ year: '2024-25', permissions: ['accounts.index'] },
		);
		await settle(fixture);
		expect(fixture.nativeElement.querySelectorAll('button[title="gstr9_explain"]')).toHaveLength(0);
	});
});

describe('marking the annual return filed (SB-16)', () => {
	const mark = '#gstr9_mark_filed';
	const LOCKS = { year: '2024-25', permissions: ['accounts.index', 'accounts.lock'] };
	const ABOUT = {
		gstRegistrationId: 'r1',
		gstin: '19ABCDE1234F1Z5',
		returnType: 'GSTR-9',
		month: '2025-03',
		monthName: '2024-25',
	};
	const of9 = (over: Record<string, unknown>) => ({
		annual: vi.fn(() => of({ ...ANNUAL, filing: { ...OPEN, ...over } })),
	});

	it('opens the shared pop-up for the GSTIN and the year’s last month', async () => {
		const { fixture } = mount(of9({}), LOCKS);
		await settle(fixture);
		const start = vi.fn();
		const open = vi.spyOn(TestBed.inject(NgbModal), 'open').mockReturnValue({
			componentInstance: { start },
		} as never);
		(el(fixture, mark) as HTMLButtonElement).click();
		expect(open).toHaveBeenCalledWith(MarkFiledPopup, { centered: true });
		expect(start).toHaveBeenCalledExactlyOnceWith(ABOUT);
		expect(el(fixture, '#gstr9_filed')).toBeNull();
	});

	it('is offered only to who may lock, and only while the server allows it', async () => {
		const may = mount(of9({}), { year: '2024-25' });
		await settle(may.fixture);
		expect(el(may.fixture, mark)).toBeNull();
		const early = mount(of9({ canMark: false }), LOCKS);
		await settle(early.fixture);
		expect(el(early.fixture, mark)).toBeNull();
	});

	it('shows the ARN and day once filed; only an Administrator takes it back, and hears that it went through', async () => {
		const done = { arn: 'AA161226GSTR901', filedOn: '2026-10-16', canMark: false, canTakeBack: true };
		const staff = mount(of9(done), LOCKS);
		await settle(staff.fixture);
		expect(el(staff.fixture, '#gstr9_filed')?.textContent?.trim()).toBe('gstr9_filed_with');
		expect([el(staff.fixture, mark), el(staff.fixture, '#gst_filing_take_back')]).toEqual([null, null]);

		const { fixture, notifier } = mount(of9(done), { ...LOCKS, administrator: true });
		await settle(fixture);
		filing.takeBack.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
		const back = el(fixture, '#gst_filing_take_back') as HTMLButtonElement;
		back.click();
		await settle(fixture);
		expect(notifier.showSuccess).not.toHaveBeenCalled();
		back.click();
		await settle(fixture);
		expect(filing.takeBack).toHaveBeenLastCalledWith(expect.anything(), ABOUT);
		expect(notifier.showSuccess).toHaveBeenCalledExactlyOnceWith('gst_filing_taken_back');
	});
});

describe('explaining a difference (G9 “Explained”)', () => {
	it('opens the note for the row, saves it with the year’s version and closes', async () => {
		const annualNote = vi.fn(() => of(ANNUAL));
		const { fixture, page, opened, notifier, invalidate } = mount(
			{ annual: vi.fn(() => of(ANNUAL)), annualNote },
			{ year: '2024-25' },
		);
		await settle(fixture);
		(fixture.nativeElement.querySelectorAll('button[title="gstr9_explain"]')[1] as HTMLButtonElement).click();
		expect([page.noteTable(), page.noteText()]).toEqual(['5', 'Export bill dated 31 March, posted in April']);
		const popup = opened[0] as Opened;
		expect(modal('.modal-title')?.textContent).toContain('gstr9_table_5');
		(fixture.nativeElement.querySelectorAll('button[title="gstr9_explain"]')[2] as HTMLButtonElement).click();
		const note = opened[1] as Opened;
		expect([page.noteTable(), page.noteText()]).toEqual(['6', '']);
		const box = document
			.querySelectorAll('.gst-test-modal')[1]
			?.querySelector('#gstr9_note') as HTMLTextAreaElement;
		box.value = 'Credit note from Nadia Weavers came in May';
		box.dispatchEvent(new Event('input'));
		(
			document.querySelectorAll('.gst-test-modal')[1]?.querySelector('#gstr9_note_save') as HTMLButtonElement
		).click();
		await settle(fixture);
		expect(annualNote).toHaveBeenCalledWith({
			gstRegistrationId: 'r1',
			year: '2024-25',
			table: '6',
			note: 'Credit note from Nadia Weavers came in May',
			version: 6,
		});
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['gst-returns'] });
		expect(notifier.showSuccess).toHaveBeenCalledWith('gstr9_note_saved');
		expect(note.close).toHaveBeenCalled();
		expect(popup.close).not.toHaveBeenCalled();
		(modal('.btn-close') as HTMLButtonElement).click();
		expect(popup.dismiss).toHaveBeenCalled();
		expect(page.busy()).toBe(false);
	});

	it('keeps the note open with the reason when refused, and saves with none open', async () => {
		const annualNote = vi
			.fn()
			.mockReturnValueOnce(throwError(() => refusal('gst_annual_changed')))
			.mockReturnValueOnce(of(ANNUAL));
		const { fixture, page, opened, notifier } = mount(
			{ annual: vi.fn(() => of(ANNUAL)), annualNote },
			{ year: '2024-25' },
		);
		await settle(fixture);
		(fixture.nativeElement.querySelector('button[title="gstr9_explain"]') as HTMLButtonElement).click();
		await page.saveNote(ANNUAL as never);
		expect(notifier.showError).toHaveBeenCalledWith('gst_problem_annual_changed');
		expect(opened[0]?.close).not.toHaveBeenCalled();

		const fresh = mount(
			{ annual: vi.fn(() => of(ANNUAL)), annualNote: vi.fn(() => of(ANNUAL)) },
			{ year: '2024-25' },
		);
		await settle(fresh.fixture);
		await fresh.page.saveNote(ANNUAL as never);
		expect(fresh.notifier.showSuccess).toHaveBeenCalledWith('gstr9_note_saved');
	});
});

describe('the year as a spreadsheet', () => {
	it('downloads the tables in rupees, counts as they are, and each month with returns not filed left empty', async () => {
		const { fixture } = mount({ annual: vi.fn(() => of(ANNUAL)) }, { year: '2024-25' });
		await settle(fixture);
		// EX1: the Export menu takes what the CSV would have saved.
		expect(el(fixture, '#gstr9_export')).not.toBeNull();
		const page = fixture.componentInstance;
		expect(page.exportSource(ANNUAL as never)()).toMatchObject({
			fileName: 'GSTR9_19ABCDE1234F1Z5_2024-25.csv',
			whole: true,
		});
		page.download(ANNUAL as never);
		const [name, header, rows] = vi.mocked(downloadCsv).mock.lastCall as [string, string[], unknown[][]];
		expect(name).toBe('GSTR9_19ABCDE1234F1Z5_2024-25.csv');
		expect(header).toEqual([
			'gst_col_table',
			'gstr9_col_returns',
			'gstr9_col_books',
			'gstr9_col_difference',
			'gstr9_col_explained',
		]);
		expect(rows[1]).toEqual(['gstr9_table_5', 3_000, 2_500, 500, 'Export bill dated 31 March, posted in April']);
		expect(rows[4]).toEqual(['gstr9_table_17', 14, 15, -1, '']);
		expect(rows[5]).toEqual([]);
		expect(rows[6]).toEqual([
			'gstr9_col_month',
			'gstr9_col_gstr1',
			'gstr9_col_books_tax',
			'gstr9_col_gstr3b',
			'gstr9_col_3b_credit',
			'gstr9_col_books_credit',
		]);
		expect(rows[7]).toEqual(['2025-04', 10_000, 10_000, 10_000.5, 4_000, 4_001]);
		expect(rows[8]).toEqual(['2025-05', null, 8_000, null, null, 3_000]);
		expect(rows).toHaveLength(10);
	});
});
