// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { ApplicationRef, TemplateRef, signal, type EmbeddedViewRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, Subject, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { TDS_KEYS, TdsGateway } from '@core/accounts/tds.gateway';
import { pickDay } from '@core/date-rules/day-limits.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { menu } from '@shared/data/menu';

import routes from './edocs.routes';
import { TdsFiledPopup } from './tds-filed-popup';
import { TdsPayablePage, quarterDays, quarterOf } from './tds-payable-page';

import type { ReasonAsk } from '@features/purchasing/shared/reason-popup';
import type { TdsFiledChange, TdsFilingState, TdsPayableRow, TdsQuarter, TdsQuarterRow } from '@saha-textile/contracts';

/**
 * Accounts › TDS payable (brief 26 B3): each month and section's TDS with its due date, paid by a challan from the
 * bank, and a quarter's deductions as the 26Q working for the CA.
 */

const WORDS = {
	tds_challan_title: '{{code}} for {{month}}',
	tds_problem_tds_challan_over_due: 'No more than {{owed}} is owed.',
	tds_problem_tds_statement_unreadable: 'That file could not be read.',
	tds_unplaced: '{{left}} is on no line.',
	tds_problem_tds_due_dates_not_installed: 'The TDS due-date rules are not installed.',
	tds_challan_interest_rates: '{{paid}}% paid late, {{deducted}}% deducted late.',
	tds_filed_line: 'Filed {{day}} · receipt {{receipt}} · {{count}} deductions, {{amount}} · marked by {{name}}',
	tds_filed_line_one: 'Filed {{day}} · receipt {{receipt}} · {{count}} deduction, {{amount}} · marked by {{name}}',
	tds_after_note: '{{count}} deductions, {{amount}}, came after.',
	tds_after_note_one: '{{count}} deduction, {{amount}}, came after.',
	tds_after_note_changes: '{{count}} changes came after.',
	tds_after_note_changes_one: '{{count}} change came after.',
	tds_after_until: 'It can be given until {{until}}.',
	tds_after_until_over: 'It could be given until {{until}}.',
	tds_after_deduction: 'New deduction: payment {{number}} of {{day}}',
	tds_after_deduction_undone: 'Deduction undone: payment {{number}} of {{day}}',
	tds_after_challan_undone: 'Challan undone: {{number}} of {{day}}',
	tds_after_row: 'After the filing',
	tds_import_reason_unreadable: 'Line {{line}} can’t be read.',
};

/** A row of a section with no lines, for all its payees. */
const whole = { line: null, payee: null, unplaced: false };
const ROWS: TdsPayableRow[] = [
	// Unpaid and past its due date.
	{ ...whole, month: '2026-10', code: '194C', deductedINR: 1_500, dueOn: '2026-11-07', paidINR: 0, challans: [] },
	// Part paid, not yet due.
	{
		...whole,
		month: '2026-11',
		code: '194J',
		deductedINR: 2_000.4,
		dueOn: '2026-12-07',
		paidINR: 500,
		challans: [{ cin: '0510308 20112026 00042', paidOn: '2026-11-20', amountINR: 500 }],
	},
	// Paid in full, though its due date is past.
	{
		...whole,
		month: '2026-09',
		code: '194I',
		deductedINR: 900,
		dueOn: '2026-10-07',
		paidINR: 900,
		challans: [{ cin: '0510308 06102026 00011', paidOn: '2026-10-06', amountINR: 900 }],
	},
];
/** One month of one section: a contractor company, others, and an older challan recorded for the section as a whole. */
const rent = { code: '1009', name: 'Rent of land, a building or furniture' };
const contractor = { code: '1024', name: 'Contractor, others' };
const november = { month: '2026-11', code: '393', dueOn: '2026-12-07', unplaced: false };
const BY_LINE: TdsPayableRow[] = [
	{ ...november, line: rent, payee: 'others', deductedINR: 6_000, paidINR: 0, challans: [] },
	{
		...november,
		line: contractor,
		payee: 'company',
		deductedINR: 800,
		paidINR: 800,
		challans: [{ id: 'tdc_9', cin: '0510308 05122026 00042', paidOn: '2026-12-05', amountINR: 800 }],
	},
	{ ...november, line: contractor, payee: 'others', deductedINR: 500, paidINR: 0, challans: [] },
	{
		...november,
		line: null,
		payee: null,
		unplaced: true,
		deductedINR: 0,
		paidINR: 700,
		challans: [{ id: 'tdc_8', cin: '0510308 04122026 00041', paidOn: '2026-12-04', amountINR: 700 }],
	},
];
const deduction = (id: string, over: Partial<TdsQuarterRow> = {}) =>
	({
		id,
		date: '2026-10-12',
		supplierId: 'sup_1',
		partyName: 'Nila Tailors',
		partyPan: 'AAAPN1234K',
		key: 'contract',
		code: '194C',
		line: null,
		name: 'Contractors',
		baseINR: 50_000,
		ratePercent: 1,
		amountINR: 500,
		noPan: false,
		source: { type: 'supplierPayment', id: 'sp_1', number: 'PV/26-27/014' },
		challanId: null,
		reversed: false,
		createdAt: '2026-10-12T06:00:00.000Z',
		createdBy: null,
		challan: null,
		...over,
	}) as TdsQuarterRow;
const DEDUCTIONS = [
	deduction('d1', { challanId: 'tdc_1', challan: { cin: '0510308 06112026 00021', paidOn: '2026-11-06' } }),
	deduction('d2', { partyName: 'Ghosh, Associates', partyPan: '', ratePercent: 20, amountINR: 2_000, noPan: true }),
];
const RECEIVABLES = [
	{
		id: 'tr_1',
		date: '2026-10-20',
		businessId: 'biz_1',
		partyName: 'Ganguly Stores',
		section: '194Q',
		amountINR: 120,
		receiptId: 'rc_1',
		receiptNumber: 'RC/26-27/000004',
		in26as: false,
		in26asOn: null,
		reversed: false,
		createdAt: '2026-10-20T06:00:00.000Z',
		createdBy: null,
	},
	{
		id: 'tr_2',
		date: '2026-11-02',
		businessId: 'biz_2',
		partyName: 'Roy Boutique',
		section: '194C',
		amountINR: 45,
		receiptId: 'rc_2',
		receiptNumber: 'RC/26-27/000009',
		in26as: true,
		in26asOn: '2026-11-20',
		reversed: false,
		createdAt: '2026-11-02T06:00:00.000Z',
		createdBy: null,
	},
];
const CHART = {
	groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
	ledgers: [
		{ id: 'led_hdfc', name: 'HDFC current', active: true, groupId: 'g_bank' },
		{ id: 'led_sbi', name: 'SBI current', active: true, groupId: 'g_bank' },
	],
};

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

interface Options {
	rows?: TdsPayableRow[];
	/** The list read instead of `rows`. */
	list?: () => unknown;
	/** The interest rates in force on a challan's day. */
	rates?: (day: string) => unknown;
	/** What the undo's reason pop-up closes with, given what it asks. */
	reason?: (ask: ReasonAsk) => Promise<unknown>;
	deductions?: (quarter: string) => unknown;
	chart?: unknown;
	challan?: () => unknown;
	permissions?: string[];
	mark?: () => unknown;
	importStatement?: () => unknown;
	/** Where the quarter's return stands. */
	filing?: (quarter: string) => unknown;
	today?: string;
	quarters?: TdsQuarter[];
}

/** A running quarter: nothing to mark filed yet. */
const RUNNING: TdsFilingState = { mayFile: false, count: 2, amountINR: 2_500, filed: 0, filing: null };

async function payable(options: Options = {}) {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.tds-test-modal').forEach((node) => node.remove());
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(`${options.today ?? '2026-11-28'}T06:00:00.000Z`));
	const views: EmbeddedViewRef<unknown>[] = [];
	const ref = { close: vi.fn(), dismiss: vi.fn() };
	/** What each pop-up that is a component of its own was opened with. */
	const started: unknown[] = [];
	const modals = {
		dismissAll: vi.fn(),
		open: vi.fn((content: unknown) => {
			// The undo's reason pop-up is a component of its own; the challan's is a template of this page.
			if (!(content instanceof TemplateRef)) {
				let close: (value: unknown) => void = () => undefined;
				const result = new Promise((resolve) => (close = resolve));
				const start = (ask: ReasonAsk) => {
					started.push(ask);
					void options.reason?.(ask).then(close);
				};
				return { componentInstance: { start }, result };
			}
			const view = content.createEmbeddedView({});
			TestBed.inject(ApplicationRef).attachView(view);
			view.detectChanges();
			const holder = document.createElement('div');
			holder.className = 'tds-test-modal';
			holder.append(...(view.rootNodes as Node[]));
			document.body.append(holder);
			views.push(view);
			return ref;
		}),
	};
	const gateway = {
		payable: vi.fn(options.list ?? (() => of(options.rows ?? ROWS))),
		quarters: vi.fn(() => of(options.quarters ?? QUARTERS)),
		quarter: vi.fn(options.deductions ?? ((_quarter: string) => of(DEDUCTIONS))),
		filing: vi.fn(options.filing ?? ((_quarter: string) => of(RUNNING))),
		challan: vi.fn(options.challan ?? (() => of({ id: 'ch_1' }))),
		undoChallan: vi.fn(() => of({ id: 'tdc_9' })),
		interestRates: vi.fn(
			options.rates ?? ((day: string) => of({ day, latePaymentPercent: null, lateDeductionPercent: null })),
		),
		// Revision 10, H7: TDS customers deducted from us.
		receivables: vi.fn((_from: string, _to: string) => of(RECEIVABLES)),
		markIn26as: vi.fn(options.mark ?? (() => of(RECEIVABLES[0]))),
		importStatement: vi.fn(
			options.importStatement ??
				(() =>
					of({
						format: '26as',
						rows: 3,
						ticked: [
							{
								receivableId: 'tr_1',
								partyName: 'Ganguly Stores',
								section: '194Q',
								date: '2026-10-20',
								amountINR: 120,
							},
						],
						missed: [
							{
								deductor: 'GANGULY STORES',
								tan: 'CALG12345C',
								section: '194Q',
								date: '2026-12-31',
								taxINR: 10,
								status: 'U',
								reason: 'not_final',
							},
							{
								deductor: 'ROY BOUTIQUE',
								tan: null,
								section: '194C',
								date: '2026-11-02',
								taxINR: 45,
								status: 'F',
								reason: 'already_ticked',
							},
							{
								deductor: 'STUDIO TANT',
								tan: null,
								section: '194C',
								date: null,
								taxINR: null,
								status: 'F',
								reason: 'unreadable',
								line: 12,
							},
						],
					})),
		),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	TestBed.configureTestingModule({
		imports: [
			TdsPayablePage,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideRouter([]),
			provideTanStackQuery(queries),
			{ provide: TdsGateway, useValue: gateway },
			{ provide: LedgerGateway, useValue: { chart: vi.fn(() => of(options.chart ?? CHART)) } },
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['accounts.index', 'accounts.edit']) },
			},
		],
	});
	const fixture = TestBed.createComponent(TdsPayablePage);
	const settle = async () => {
		for (let i = 0; i < 6; i++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			fixture.detectChanges();
			views.forEach((view) => view.detectChanges());
		}
	};
	fixture.detectChanges();
	await settle();
	const el = fixture.nativeElement as HTMLElement;
	const rows = (table: string) =>
		[...el.querySelectorAll(`#${table} tbody tr`)].map((row) =>
			[...row.querySelectorAll('td')].map((td) => td.textContent?.replace(/\s+/g, ' ').trim()),
		);
	const modal = <T extends HTMLElement = HTMLInputElement>(selector: string) =>
		document.querySelector(`.tds-test-modal ${selector}`) as T | null;
	const enter = async (selector: string, value: string) => {
		const box = modal(selector) as HTMLInputElement;
		box.value = value;
		box.dispatchEvent(new Event(box instanceof HTMLSelectElement ? 'change' : 'input'));
		await settle();
	};
	return {
		fixture,
		page: fixture.componentInstance,
		el,
		rows,
		modal,
		enter,
		settle,
		gateway,
		modals,
		started,
		ref,
		notifier,
		invalidate,
	};
}

/** The return periods as the API offers them on 28 November 2026: this income-tax year's and last year's, newest first. */
const QUARTERS: TdsQuarter[] = [
	{ quarter: '2026-Q4', from: '2027-01-01', to: '2027-03-31', current: false, form: '140' },
	{ quarter: '2026-Q3', from: '2026-10-01', to: '2026-12-31', current: true, form: '140' },
	{ quarter: '2026-Q2', from: '2026-07-01', to: '2026-09-30', current: false, form: '140' },
	{ quarter: '2026-Q1', from: '2026-04-01', to: '2026-06-30', current: false, form: '140' },
	{ quarter: '2025-Q4', from: '2026-01-01', to: '2026-03-31', current: false, form: '26Q' },
	{ quarter: '2025-Q3', from: '2025-10-01', to: '2025-12-31', current: false, form: '26Q' },
	{ quarter: '2025-Q2', from: '2025-07-01', to: '2025-09-30', current: false, form: '26Q' },
	{ quarter: '2025-Q1', from: '2025-04-01', to: '2025-06-30', current: false, form: '26Q' },
];

describe('the quarter the page opens on (B3)', () => {
	it('is the one the API marks as today’s, else the newest offered, and none while none is offered', () => {
		expect(quarterOf(QUARTERS)).toBe('2026-Q3');
		expect(quarterOf(QUARTERS.map((quarter) => ({ ...quarter, current: false })))).toBe('2026-Q4');
		expect(quarterOf([])).toBe('');
	});
});

describe('TDS payable (B3)', () => {
	it('lists each month and section with what was deducted, when it is due and the challans that paid it', async () => {
		const { el, rows } = await payable();
		expect(rows('tds_payable').map((row) => row.slice(0, 5))).toEqual([
			['October 2026', '194C', '₹1,500.00', '7 Nov 2026', '—'],
			['November 2026', '194J', '₹2,000.40', '7 Dec 2026', '₹500.00 · CIN 0510308 20112026 00042 · 20 Nov 2026'],
			['September 2026', '194I', '₹900.00', '7 Oct 2026', '₹900.00 · CIN 0510308 06102026 00011 · 6 Oct 2026'],
		]);
		// Only an unpaid month past its due date is in red.
		const due = [...el.querySelectorAll('#tds_payable tbody tr')].map((row) =>
			row.querySelectorAll('td')[3]?.classList.contains('text-danger'),
		);
		expect(due).toEqual([true, false, false]);
		expect([...el.querySelectorAll('[id^="tds_challan_"]')].map((b) => b.id)).toEqual([
			'tds_challan_2026-10_194C',
			'tds_challan_2026-11_194J',
		]);
		expect(el.textContent).toContain('tds_payable_help');
	});

	it('lists each line of a section and each class of payee on its own, and says which challan is on none', async () => {
		const { el, rows } = await payable({ rows: BY_LINE });
		expect(rows('tds_payable').map((row) => row.slice(1, 3))).toEqual([
			['393 · 1009 Rent of land, a building or furniture · tds_payee_others', '₹6,000.00'],
			['393 · 1024 Contractor, others · tds_payee_company', '₹800.00'],
			['393 · 1024 Contractor, others · tds_payee_others', '₹500.00'],
			['393 ₹700.00 is on no line.', '₹0.00'],
		]);
		const ids = [...el.querySelectorAll('[id^="tds_challan_"]')].map((button) => button.id);
		expect(ids).toEqual([
			'tds_challan_2026-11_393_1009_others',
			'tds_challan_undo_2026-11_393_1024_company_tdc_9',
			'tds_challan_2026-11_393_1024_others',
			'tds_challan_undo_2026-11_393_unplaced_tdc_8',
		]);
	});

	it('records a challan for the row it was opened on: its line and its payees', async () => {
		const { el, modal, enter, settle, gateway } = await payable({ rows: BY_LINE });
		(el.querySelector('#tds_challan_2026-11_393_1009_others') as HTMLButtonElement).click();
		await settle();
		expect(modal('h5')?.textContent?.trim()).toBe('393 · 1009 for 2026-11');
		expect(modal('#tds_challan_line')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
			'Rent of land, a building or furniture · tds_payee_others',
		);
		await enter('#tds_challan_cin', '0510308 28112026 00007');
		modal<HTMLButtonElement>('#tds_challan_save')?.click();
		await settle();
		expect(gateway.challan.mock.calls[0]).toMatchObject([
			{ month: '2026-11', code: '393', line: '1009', payee: 'others', amountINR: 6_000 },
		]);
	});

	it('says when nothing is payable, and offers no challan to someone who may only read', async () => {
		const empty = await payable({ rows: [] });
		expect(empty.rows('tds_payable')).toEqual([['tds_none']]);
		const reader = await payable({ permissions: ['accounts.index'] });
		expect(reader.el.querySelectorAll('[id^="tds_challan_"]')).toHaveLength(0);
	});

	it('opens a challan for what is still due, today, from the first bank, ready once its CIN is typed', async () => {
		const { page, el, modal, enter, settle } = await payable();
		(el.querySelector('#tds_challan_2026-11_194J') as HTMLButtonElement).click();
		await settle();
		expect(page.challan()).toEqual({
			row: ROWS[1],
			amount: '1500.4',
			interest: '',
			paidOn: '2026-11-28',
			cin: '',
			bank: 'led_hdfc',
		});
		expect(modal('h5')?.textContent?.trim()).toBe('194J for 2026-11');
		expect(
			[...(modal<HTMLSelectElement>('#tds_challan_bank')?.options ?? [])].map((o) => o.textContent?.trim()),
		).toEqual(['HDFC current', 'SBI current']);
		const save = () => (modal<HTMLButtonElement>('#tds_challan_save') as HTMLButtonElement).disabled;
		expect([page.ready(), save()]).toEqual([false, true]);
		await enter('#tds_challan_cin', '0510');
		expect(page.ready()).toBe(false);
		await enter('#tds_challan_cin', ' 0510308 28112026 00007 ');
		expect([page.ready(), save()]).toEqual([true, false]);
		await enter('#tds_challan_bank', 'led_sbi');
		pickDay(modal('#tds_challan_on'), '2026-11-27');
		await settle();
		await enter('#tds_challan_amount', '1500');
		expect(page.challan()).toMatchObject({ amount: 1500, paidOn: '2026-11-27', bank: 'led_sbi' });
		for (const fields of [{ amount: '0' }, { amount: 'lots' }, { paidOn: '' }, { bank: '' }]) {
			page.setChallan({ amount: '1500', paidOn: '2026-11-27', bank: 'led_sbi', ...fields });
			expect(page.ready()).toBe(false);
		}
		page.setChallan({ amount: '1500', paidOn: '2026-11-27', bank: 'led_sbi' });
		page.busy.set(true);
		expect(page.ready()).toBe(false);
	});

	it('records the challan from the bank, says so and reads TDS again', async () => {
		const done = new Subject<{ id: string }>();
		const { page, el, modal, enter, settle, gateway, ref, notifier, invalidate } = await payable({
			challan: () => done,
		});
		(el.querySelector('#tds_challan_2026-10_194C') as HTMLButtonElement).click();
		await settle();
		await enter('#tds_challan_cin', ' 0510308 28112026 00007 ');
		invalidate.mockClear();
		modal<HTMLButtonElement>('#tds_challan_save')?.click();
		expect(gateway.challan.mock.calls).toEqual([
			[
				{
					month: '2026-10',
					code: '194C',
					line: null,
					payee: null,
					amountINR: 1_500,
					paidOn: '2026-11-28',
					cin: '0510308 28112026 00007',
					paidFromLedgerId: 'led_hdfc',
				},
			],
		]);
		expect(page.busy()).toBe(true);
		done.next({ id: 'ch_1' });
		done.complete();
		await settle();
		expect([ref.close.mock.calls.length, notifier.showSuccess.mock.calls, page.busy()]).toEqual([
			1,
			[['tds_challan_recorded']],
			false,
		]);
		expect(invalidate).toHaveBeenCalledWith({ queryKey: TDS_KEYS.all });
	});

	it('says why a challan was refused, keeping the pop-up open, and records nothing before it is ready', async () => {
		const answers = [
			throwError(() => ({
				error: {
					error: {
						issues: [
							{
								code: 'tds_challan_over_due',
								message: 'tds_challan_over_due',
								params: { owedINR: 1500 },
							},
						],
					},
				},
			})),
			throwError(() => new Error('offline')),
		];
		const { page, el, settle, gateway, ref, notifier } = await payable({ challan: () => answers.shift() });
		await page.record();
		page.setChallan({ cin: '0510308 28112026 00007' });
		expect(page.challan()).toBeNull();
		(el.querySelector('#tds_challan_2026-10_194C') as HTMLButtonElement).click();
		await settle();
		await page.record();
		expect(gateway.challan).not.toHaveBeenCalled();
		page.setChallan({ cin: '0510308 28112026 00007' });
		await page.record();
		await page.record();
		expect([notifier.showError.mock.calls, ref.close.mock.calls, page.busy()]).toEqual([
			[['No more than ₹1,500 is owed.'], ['tds_problem_failed']],
			[],
			false,
		]);
	});

	it('pays the interest of a late challan with it, beside the rates in force on the day it is paid', async () => {
		const rates = (day: string) => of({ day, latePaymentPercent: 1.5, lateDeductionPercent: 1 });
		const { el, modal, enter, settle, gateway } = await payable({ rates });
		expect(gateway.interestRates).not.toHaveBeenCalled();
		(el.querySelector('#tds_challan_2026-10_194C') as HTMLButtonElement).click();
		await settle();
		expect(gateway.interestRates).toHaveBeenLastCalledWith('2026-11-28');
		expect(modal('#tds_challan_interest_rates')?.textContent?.trim()).toBe('1.5% paid late, 1% deducted late.');
		await enter('#tds_challan_cin', '0510308 27112026 00007');
		pickDay(modal('#tds_challan_on'), '2026-11-27');
		await settle();
		expect(gateway.interestRates).toHaveBeenLastCalledWith('2026-11-27');
		await enter('#tds_challan_interest', '45');
		modal<HTMLButtonElement>('#tds_challan_save')?.click();
		await settle();
		expect(gateway.challan.mock.calls[0]).toMatchObject([
			{ month: '2026-10', amountINR: 1_500, interestINR: 45, paidOn: '2026-11-27' },
		]);
	});

	it('names no interest rate when the rule data has none for the day', async () => {
		const { el, modal, settle } = await payable();
		(el.querySelector('#tds_challan_2026-10_194C') as HTMLButtonElement).click();
		await settle();
		expect(modal('#tds_challan_interest')).not.toBeNull();
		expect(modal('#tds_challan_interest_rates')).toBeNull();
	});

	it('undoes a challan recorded wrongly with a reason, and reads TDS again only once it is undone (NB-01)', async () => {
		const asked: ReasonAsk[] = [];
		let given: string | null = null;
		const { el, page, settle, gateway, invalidate, notifier, modals } = await payable({
			rows: BY_LINE,
			reason: async (ask) => {
				asked.push(ask);
				return given ? ask.act(given) : null;
			},
		});
		invalidate.mockClear();
		const undo = el.querySelector('#tds_challan_undo_2026-11_393_1024_company_tdc_9') as HTMLButtonElement;
		undo.click();
		await settle();
		expect(asked[0]).toMatchObject({
			title: 'undo_tds_challan_title',
			body: 'undo_tds_challan_body',
			params: { cin: '0510308 05122026 00042' },
		});
		expect([gateway.undoChallan.mock.calls, invalidate.mock.calls, notifier.showSuccess.mock.calls]).toEqual([
			[],
			[],
			[],
		]);
		given = 'Paid for October';
		undo.click();
		await settle();
		expect(gateway.undoChallan.mock.calls).toEqual([['tdc_9', 'Paid for October']]);
		expect(invalidate).toHaveBeenCalledWith({ queryKey: TDS_KEYS.all });
		expect(notifier.showSuccess).toHaveBeenCalledWith('undo_done');
		// A challan the list gives without an id can't be named to the API: nothing is asked.
		await page.undoChallan({ cin: '0510308 20112026 00042' });
		expect(modals.open).toHaveBeenCalledTimes(2);
	});

	it('says why the list can’t be shown, with the way to install the rules only when that puts it right', async () => {
		const refusal = (code: string) =>
			throwError(() => ({ status: 409, error: { error: { issues: [{ code, message: code }] } } }));
		const waiting = await payable({ list: () => refusal('tds_due_dates_not_installed') });
		expect(waiting.el.querySelector('#tds_payable_refused')?.textContent?.trim()).toBe(
			'The TDS due-date rules are not installed.',
		);
		expect(waiting.el.querySelector('#tds_open_templates')?.getAttribute('href')).toBe(
			'/setting/accounts-templates',
		);
		const down = await payable({ list: () => throwError(() => new Error('offline')) });
		expect(down.el.querySelector('#tds_payable_refused')?.textContent?.trim()).toBe('tds_problem_failed');
		expect(down.el.querySelector('#tds_open_templates')).toBeNull();
	});

	it('offers no bank before one is in the books, and closes from the cross or Cancel', async () => {
		const { page, el, modal, settle, modals } = await payable({ chart: { groups: [], ledgers: [] } });
		(el.querySelector('#tds_challan_2026-10_194C') as HTMLButtonElement).click();
		await settle();
		expect([page.challan()?.bank, modal<HTMLSelectElement>('#tds_challan_bank')?.options.length]).toEqual(['', 0]);
		modal<HTMLButtonElement>('.btn-close')?.click();
		const cancel = [...document.querySelectorAll('.tds-test-modal .modal-footer button')].find(
			(b) => b.textContent?.trim() === 'cancel',
		) as HTMLButtonElement;
		cancel.click();
		expect(modals.dismissAll).toHaveBeenCalledTimes(2);
	});
});

describe('the TDS return’s working (B3)', () => {
	it('is named as the law calls the return for the quarter’s days, and has no name where the rules give none', async () => {
		const names: string[] = [];
		URL.createObjectURL = vi.fn(() => 'blob:tds');
		URL.revokeObjectURL = vi.fn();
		vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
			names.push(this.download);
		});
		const { page, el, settle } = await payable({
			quarters: QUARTERS.map((each) => (each.quarter === '2026-Q1' ? { ...each, form: null } : each)),
		});
		const shown = [];
		for (const quarter of ['2026-Q3', '2025-Q4', '2026-Q1']) {
			page.quarter.set(quarter);
			await settle();
			shown.push([page.form(), !!el.querySelector('#tds_form')]);
			page.exportQuarter();
		}
		expect(shown).toEqual([
			['140', true],
			['26Q', true],
			['', false],
		]);
		expect(names).toEqual(['Form-140-2026-Q3.csv', 'Form-26Q-2025-Q4.csv', 'TDS-2026-Q1.csv']);
	});

	it('shows this quarter’s deductions, a missing PAN in red, and offers this year’s and last year’s quarters', async () => {
		const { page, el, rows, gateway } = await payable();
		expect([page.quarter(), gateway.quarter.mock.calls]).toEqual(['2026-Q3', [['2026-Q3']]]);
		expect(page.quarters()).toEqual([
			'2026-Q4',
			'2026-Q3',
			'2026-Q2',
			'2026-Q1',
			'2025-Q4',
			'2025-Q3',
			'2025-Q2',
			'2025-Q1',
		]);
		expect(rows('tds_26q')).toEqual([
			[
				'12 Oct 2026',
				'Nila Tailors',
				'AAAPN1234K',
				'194C · Contractors',
				'₹50,000.00',
				'1%',
				'₹500.00',
				'PV/26-27/014',
				'CIN 0510308 06112026 00021 6 Nov 2026',
			],
			[
				'12 Oct 2026',
				'Ghosh, Associates',
				'tds_no_pan',
				'194C · Contractors',
				'₹50,000.00',
				'20%',
				'₹2,000.00',
				'PV/26-27/014',
				'tds_26q_no_challan',
			],
		]);
		const pan = [...el.querySelectorAll('#tds_26q tbody tr')].map((row) =>
			row.querySelectorAll('td')[2]?.classList.contains('text-danger'),
		);
		expect(pan).toEqual([false, true]);
		expect([
			(el.querySelector('#tds_26q_export') as HTMLButtonElement).disabled,
			el.textContent?.includes('tds_26q_help'),
		]).toEqual([false, true]);
	});

	it('reads another quarter when picked, and says when it has no deductions', async () => {
		const { el, rows, settle, gateway } = await payable({
			deductions: (quarter: string) => of(quarter === '2026-Q3' ? DEDUCTIONS : []),
		});
		const pick = el.querySelector('#tds_quarter') as HTMLSelectElement;
		expect(pick.getAttribute('aria-label')).toBe('tds_quarter');
		pick.value = '2025-Q4';
		pick.dispatchEvent(new Event('change'));
		await settle();
		expect([gateway.quarter.mock.lastCall, rows('tds_26q')]).toEqual([['2025-Q4'], [['tds_26q_none']]]);
		expect((el.querySelector('#tds_26q_export') as HTMLButtonElement).disabled).toBe(true);
	});

	it('shows the amount the rate was applied to, on the page and in the spreadsheet, when it is not the payment', async () => {
		const goods = deduction('d3', {
			code: '194Q',
			name: 'Goods',
			baseINR: 5_100_000,
			taxedINR: 100_000,
			ratePercent: 0.1,
			amountINR: 100,
		});
		const { el, rows } = await payable({ deductions: () => of([goods]) });
		expect(rows('tds_26q')[0]?.slice(3, 7)).toEqual(['194Q · Goods', '₹1,00,000.00', '0.1%', '₹100.00']);
		const files: Blob[] = [];
		URL.createObjectURL = vi.fn((blob: Blob) => {
			files.push(blob);
			return 'blob:26q';
		});
		URL.revokeObjectURL = vi.fn();
		vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
		(el.querySelector('#tds_26q_export') as HTMLButtonElement).click();
		expect(await (files[0] as Blob).text()).toContain(',194Q · Goods,100000,0.1,100,');
	});

	it('exports the quarter as a spreadsheet for the CA, naming a missing PAN', async () => {
		const { el } = await payable();
		const files: Blob[] = [];
		URL.createObjectURL = vi.fn((blob: Blob) => {
			files.push(blob);
			return 'blob:26q';
		});
		URL.revokeObjectURL = vi.fn();
		const names: string[] = [];
		vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
			names.push(this.download);
		});
		(el.querySelector('#tds_26q_export') as HTMLButtonElement).click();
		expect(names).toEqual(['Form-140-2026-Q3.csv']);
		expect((await (files[0] as Blob).text()).replace(/^﻿/, '').split('\r\n')).toEqual([
			'date,tds_deductee,PAN,tds_section,tds_base,tds_rate,tds_deducted,tds_payment,tds_26q_challan,tds_paid',
			'2026-10-12,Nila Tailors,AAAPN1234K,194C · Contractors,50000,1,500,PV/26-27/014,0510308 06112026 00021,2026-11-06',
			'2026-10-12,"Ghosh, Associates",tds_no_pan,194C · Contractors,50000,20,2000,PV/26-27/014,,',
		]);
	});

	it('exports only the headings before the quarter is read', async () => {
		const { page } = await payable({ deductions: () => NEVER });
		const files: Blob[] = [];
		URL.createObjectURL = vi.fn((blob: Blob) => {
			files.push(blob);
			return 'blob:26q';
		});
		URL.revokeObjectURL = vi.fn();
		vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
		page.exportQuarter();
		expect((await (files[0] as Blob).text()).replace(/^﻿/, '').split('\r\n')).toHaveLength(1);
	});
});

describe('the quarter’s return, marked filed', () => {
	const change = (id: string, over: Partial<TdsFiledChange> = {}): TdsFiledChange => ({
		id,
		kind: 'deduction',
		at: '2027-02-03T06:00:00.000Z',
		number: 'PV/26-27/0212',
		day: '2026-12-20',
		partyName: 'Bengal Carriers',
		amountINR: 1_000,
		by: 'Mou Ghosh',
		...over,
	});
	const filed = (
		after: TdsFiledChange[],
		over: Partial<NonNullable<TdsFilingState['filing']>> = {},
	): TdsFilingState => ({
		mayFile: true,
		count: 4,
		amountINR: 9_000,
		filed: 1,
		filing: {
			filedOn: '2027-01-25',
			receipt: '123456789012345',
			count: 3,
			amountINR: 8_000,
			by: 'Anil Dey',
			correctUntil: '2029-03-31',
			after,
			...over,
		},
	});
	const text = (el: HTMLElement, selector: string) =>
		el.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
	const FEB_3 = '2027-02-03';

	it('is offered once the quarter is over, to someone who may enter in the accounts, and opens the window', async () => {
		const over = () => of({ ...RUNNING, mayFile: true });
		const running = await payable();
		expect(running.el.querySelector('#tds_mark_filed')).toBeNull();
		const reader = await payable({ filing: over, permissions: ['accounts.index'] });
		expect(reader.el.querySelector('#tds_mark_filed')).toBeNull();
		const { el, gateway, modals, started } = await payable({ filing: over });
		expect(gateway.filing).toHaveBeenCalledWith('2026-Q3');
		expect(el.querySelector('#tds_filed')).toBeNull();
		el.querySelector<HTMLButtonElement>('#tds_mark_filed')?.click();
		expect(modals.open).toHaveBeenCalledExactlyOnceWith(TdsFiledPopup, { centered: true });
		expect(started).toEqual([{ quarter: '2026-Q3', to: '2026-12-31', filed: 0, lastFiledOn: null }]);
	});

	it('then says when, with which receipt and what it held, and offers nothing while nothing came after', async () => {
		const { el, rows } = await payable({ filing: () => of(filed([])), today: FEB_3 });
		expect(text(el, '#tds_filed')).toBe(
			'Filed 25 Jan 2027 · receipt 123456789012345 · 3 deductions, ₹8,000.00 · marked by Anil Dey',
		);
		expect(el.querySelector('#tds_mark_filed, #tds_correction, #tds_after')).toBeNull();
		expect(rows('tds_26q').flat()).not.toContain('After the filing');
		const one = await payable({ filing: () => of(filed([], { count: 1, amountINR: 500 })) });
		expect(text(one.el, '#tds_filed')).toContain('1 deduction, ₹500.00');
	});

	it('lists what came after for the correction, marks its row in the quarter, and opens the window for it', async () => {
		const { el, rows, started } = await payable({
			filing: () => of(filed([change('d2')])),
			today: FEB_3,
		});
		expect(text(el, '#tds_correction span')).toBe(
			'1 deduction, ₹1,000.00, came after. It can be given until 31 Mar 2029.',
		);
		expect(rows('tds_after')).toEqual([
			[
				'3 Feb 2027',
				'New deduction: payment PV/26-27/0212 of 20 Dec 2026',
				'Bengal Carriers',
				'₹1,000.00',
				'Mou Ghosh',
			],
		]);
		const marked = [...el.querySelectorAll('#tds_26q tbody tr')].map((row) =>
			row.textContent?.includes('After the filing'),
		);
		expect(marked).toEqual([false, true]);
		el.querySelector<HTMLButtonElement>('#tds_mark_corrected')?.click();
		expect(started).toEqual([{ quarter: '2026-Q3', to: '2026-12-31', filed: 1, lastFiledOn: '2027-01-25' }]);
	});

	it('counts several, names what was undone, and says when the last day for a correction has gone by', async () => {
		const undone = change('d1', { kind: 'deduction_undone', number: 'PV/26-27/0101', by: '' });
		const challan = change('tdc_1', { kind: 'challan_undone', number: '0510308', partyName: null });
		const note = async (after: TdsFiledChange[], today = FEB_3, correctUntil: string | null = '2029-03-31') => {
			const shown = await payable({ filing: () => of(filed(after, { correctUntil })), today });
			return { said: text(shown.el, '#tds_correction span'), rows: shown.rows('tds_after') };
		};
		expect((await note([change('d2'), change('d3', { amountINR: 250.5 })])).said).toBe(
			'2 deductions, ₹1,250.50, came after. It can be given until 31 Mar 2029.',
		);
		const both = await note([undone, challan]);
		expect(both.said).toBe('2 changes came after. It can be given until 31 Mar 2029.');
		expect(both.rows.map((row) => [row[1], row[2], row[4]])).toEqual([
			['Deduction undone: payment PV/26-27/0101 of 20 Dec 2026', 'Bengal Carriers', '—'],
			['Challan undone: 0510308 of 20 Dec 2026', '—', 'Mou Ghosh'],
		]);
		// On the last day it is still taken; the day after, it could have been. With no limit in the rules, none is named.
		expect((await note([undone], '2029-03-31')).said).toBe(
			'1 change came after. It can be given until 31 Mar 2029.',
		);
		expect((await note([undone], '2029-04-01')).said).toBe(
			'1 change came after. It could be given until 31 Mar 2029.',
		);
		expect((await note([undone], FEB_3, null)).said).toBe('1 change came after.');
	});

	it('shows the list without its button to someone who may only read, and opens nothing before it is read', async () => {
		const reader = await payable({
			filing: () => of(filed([change('d2')])),
			today: FEB_3,
			permissions: ['accounts.index'],
		});
		expect(reader.rows('tds_after')).toHaveLength(1);
		expect(reader.el.querySelector('#tds_mark_corrected')).toBeNull();
		const unread = await payable({ filing: () => NEVER });
		unread.page.openFiled();
		expect(unread.modals.open).not.toHaveBeenCalled();
		// A quarter the API does not offer has no days to file it by.
		const { page, settle, modals } = await payable({ filing: () => of(filed([])) });
		page.quarter.set('2019-Q1');
		await settle();
		page.openFiled();
		expect(modals.open).not.toHaveBeenCalled();
	});
});

describe('TDS customers deducted from us (brief 26 revision 10, H7)', () => {
	it('reads a quarter’s first and last days from what the API offered, and none for one it did not', () => {
		expect(['2026-Q1', '2026-Q2', '2026-Q3', '2026-Q4'].map((quarter) => quarterDays(quarter, QUARTERS))).toEqual([
			['2026-04-01', '2026-06-30'],
			['2026-07-01', '2026-09-30'],
			['2026-10-01', '2026-12-31'],
			['2027-01-01', '2027-03-31'],
		]);
		expect(quarterDays('2024-Q1', QUARTERS)).toBeNull();
	});

	it('lists the quarter’s deductions, ticks one in 26AS today and unticks it', async () => {
		const { el, rows, gateway, invalidate, settle } = await payable();
		expect(gateway.receivables).toHaveBeenCalledWith('2026-10-01', '2026-12-31');
		expect(rows('tds_receivable').map((row) => row.slice(1, 3))).toEqual([
			['Ganguly Stores', '194Q'],
			['Roy Boutique', '194C'],
		]);
		expect(el.querySelector('[for="tds_26as_tr_1"]')?.classList.contains('text-danger')).toBe(true);
		const box = el.querySelector('#tds_26as_tr_1') as HTMLInputElement;
		box.checked = true;
		box.dispatchEvent(new Event('change'));
		await settle();
		expect(gateway.markIn26as).toHaveBeenCalledWith('tr_1', { in26as: true, on: '2026-11-28' });
		expect(invalidate).toHaveBeenCalledWith({ queryKey: TDS_KEYS.receivable('2026-Q3') });
		const page = (await payable()).page;
		await page.markIn26as('tr_2', false);
		expect(TestBed.inject(TdsGateway).markIn26as).toHaveBeenCalledWith('tr_2', { in26as: false, on: null });
	});

	it('imports a 26AS or AIS file: ticks what it shows and lists what ticked nothing, with why (H7)', async () => {
		const { el, page, gateway, invalidate, settle } = await payable();
		expect(el.querySelector('#tds_import_statement')).not.toBeNull();
		const input = { files: [{ name: '26AS-2027.txt', text: async () => '^PART-I^' }], value: 'C:/26AS-2027.txt' };
		await page.importStatement(input as never);
		await settle();
		expect(gateway.importStatement).toHaveBeenCalledWith({ fileName: '26AS-2027.txt', content: '^PART-I^' });
		expect(input.value).toBe('');
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['tds', 'receivable'] });
		expect(el.querySelector('#tds_import_done')).not.toBeNull();
		const missed = el.querySelectorAll('#tds_import_missed tbody tr');
		expect(missed).toHaveLength(3);
		expect(missed[0]?.textContent).toContain('CALG12345C');
		expect(missed[0]?.querySelector('.text-danger')).not.toBeNull();
		expect(missed[1]?.querySelector('.text-danger')).toBeNull();
		const cells = [...(missed[2]?.querySelectorAll('td') ?? [])].map((cell) => cell.textContent?.trim());
		expect([cells[0], cells[3], cells[4]]).toEqual(['—', '—', 'Line 12 can’t be read.']);
		expect(page.busy()).toBe(false);
	});

	it('lists nothing when every row ticked, and does nothing without a file', async () => {
		const { el, page, gateway, settle } = await payable({
			importStatement: () => of({ format: 'ais', rows: 1, ticked: [], missed: [] }),
		});
		await page.importStatement({ files: [], value: '' } as never);
		expect(gateway.importStatement).not.toHaveBeenCalled();
		await page.importStatement({ files: [{ name: 'ais.csv', text: async () => 'x' }], value: '' } as never);
		await settle();
		expect(el.querySelector('#tds_import_done')).not.toBeNull();
		expect(el.querySelector('#tds_import_missed')).toBeNull();
	});

	it('says in words when the file can’t be read, and that it failed for anything without words', async () => {
		const unreadable = await payable({
			importStatement: () =>
				throwError(() => ({
					error: {
						error: { issues: [{ code: 'tds_statement_unreadable', message: 'tds_statement_unreadable' }] },
					},
				})),
		});
		await unreadable.page.importStatement({
			files: [{ name: 'notes.txt', text: async () => 'x' }],
			value: '',
		} as never);
		expect(unreadable.notifier.showError).toHaveBeenCalledWith('That file could not be read.');
		expect(unreadable.page.busy()).toBe(false);
		const other = await payable({
			importStatement: () => throwError(() => ({ error: { error: { message: 'Too big', issues: [] } } })),
		});
		await other.page.importStatement({ files: [{ name: 'big.txt', text: async () => 'x' }], value: '' } as never);
		expect(other.notifier.showError).toHaveBeenCalledWith('tds_problem_failed');
	});

	it('says why a tick was refused, and frees the page', async () => {
		const { page, notifier } = await payable({ mark: () => throwError(() => new Error('down')) });
		await page.markIn26as('tr_1', true);
		expect(notifier.showError).toHaveBeenCalled();
		expect(page.busy()).toBe(false);
	});
});

describe('where TDS payable is found (B3)', () => {
	it('is Accounts › TDS payable in the menu, for someone who may read the accounts, at /accounts/tds', async () => {
		const entry = menu.flatMap((m) => m.children ?? []).find((m) => m.title === 'accounts_tds_payable');
		expect(entry).toMatchObject({ path: '/accounts/tds', type: 'link', level: 2, permission: ['accounts.index'] });
		const route = routes.find((r) => r.path === 'tds');
		expect(await route?.loadComponent?.()).toBe(TdsPayablePage);
	});
});
