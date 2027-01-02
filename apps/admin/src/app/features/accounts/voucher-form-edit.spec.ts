// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { DocumentLocksGateway } from '@core/accounts/document-locks.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { pickDay } from '@core/date-rules/day-limits.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { isOff, optionsOf } from '@shared/ui/select/select.testing';

import { VoucherFormPage } from './voucher-form';

/** E1: a posted voucher edited into its next version in the same form, with a reason, held by one person. */

const chart = {
	groups: [
		{ id: 'g_cash', systemKey: 'cash_in_hand', roles: [], parentId: null },
		{ id: 'g_bank', systemKey: 'bank_accounts', roles: [], parentId: null },
		{ id: 'g_exp', systemKey: 'expenses', roles: [], parentId: null },
		{ id: 'g_tax', systemKey: 'duties_and_taxes', roles: [], parentId: null },
	],
	ledgers: [
		{ id: 'cash', name: 'Cash', groupId: 'g_cash', handPosting: true, active: true },
		{ id: 'rent', name: 'Rent', groupId: 'g_exp', handPosting: true, active: true },
		{ id: 'repairs', name: 'Repairs', groupId: 'g_exp', handPosting: true, active: true },
		{ id: 'hdfc', name: 'HDFC current', groupId: 'g_bank', handPosting: true, active: true },
		{ id: 'sms', name: 'SMS and alert charges', groupId: 'g_exp', handPosting: true, active: true },
		{
			id: 'in_cgst',
			name: 'Input CGST',
			systemKey: 'input_cgst',
			groupId: 'g_tax',
			handPosting: false,
			active: true,
		},
		{
			id: 'in_sgst',
			name: 'Input SGST',
			systemKey: 'input_sgst',
			groupId: 'g_tax',
			handPosting: false,
			active: true,
		},
		{
			id: 'out_cgst',
			name: 'Output CGST',
			systemKey: 'output_cgst',
			groupId: 'g_tax',
			handPosting: false,
			active: true,
		},
		{
			id: 'out_sgst',
			name: 'Output SGST',
			systemKey: 'output_sgst',
			groupId: 'g_tax',
			handPosting: false,
			active: true,
		},
	],
};
const POSTED = {
	id: 'jv_1',
	number: 'JV/26-27/000123',
	kind: 'payment',
	date: '2026-12-12',
	narration: 'December rent',
	reverseOn: null,
	attachments: [{ assetId: 'a1', name: 'receipt.pdf' }],
	lines: [
		{ ledgerId: 'repairs', locationId: 'loc_kol', debitPaise: 2_500_000, creditPaise: 0, narration: '' },
		{ ledgerId: 'cash', locationId: 'loc_kol', debitPaise: 0, creditPaise: 2_500_000, narration: 'Till' },
	],
	version: 1,
};
/** A refusal as the API sends it: the code in its issue, a general sentence in its message. */
const refusal = (code: string) => ({
	error: { error: { issues: [{ path: ['refused'], code, message: code }] } },
});
/** The words of the refusals below: a code with none is said in the general ones. */
const REFUSED = Object.fromEntries(
	[
		'accounts_voucher_changed',
		'accounts_cash_sheet_closed',
		'accounts_refused_posted_by_document',
		'accounts_voucher_not_editable',
		'accounts_location_out_of_scope',
	].map((key) => [key, `words of ${key}`]),
);

function setup(
	options: {
		voucher?: unknown;
		editFails?: unknown[];
		holder?: string;
		rate?: { rated: boolean; ratePercent: number | null };
		/** The rate of 1 June, sent when the test says. */
		june?: Subject<unknown>;
	} = {},
) {
	const fails = [...(options.editFails ?? [])];
	const gateway = {
		chart: vi.fn(() => of(chart)),
		periods: vi.fn(() => of({ locks: [] })),
		draft: vi.fn(),
		voucher: vi.fn(() => of(options.voucher ?? POSTED)),
		taxRate: vi.fn((_id: string, date: string) =>
			date === '2026-06-01' && options.june
				? options.june
				: of({ date, ...(options.rate ?? { rated: true, ratePercent: 18 }) }),
		),
		edit: vi.fn(() => {
			const failure = fails.shift();
			return failure ? throwError(() => failure) : of({ id: 'jv_2', number: 'JV/26-27/000123', version: 2 });
		}),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const holder = options.holder ?? 'adm_1';
	const lock = { documentType: 'journalVoucher', documentId: 'jv_1', holderId: holder, holderName: 'Someone' };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			VoucherFormPage,
			TranslocoTestingModule.forRoot({
				langs: { en: REFUSED },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'jv_1' })) } },
			{ provide: LedgerGateway, useValue: gateway },
			{
				provide: LocationsGateway,
				useValue: { list: vi.fn(() => of([{ id: 'loc_kol', name: 'Kolkata', active: true }])) },
			},
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{
				provide: DocumentLocksGateway,
				useValue: {
					claim: vi.fn(() => of(lock)),
					current: vi.fn(() => of({ lock, role: null })),
					heartbeat: vi.fn(() => of({ held: true })),
					release: vi.fn(() => of(undefined)),
				},
			},
			{ provide: AuthStore, useValue: { user: signal({ id: 'adm_1' }), permissions: signal([]) } },
		],
	});
	const fixture = TestBed.createComponent(VoucherFormPage);
	const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	return { fixture, page: fixture.componentInstance, gateway, notifier, go };
}

async function opened(options: Parameters<typeof setup>[0] = {}) {
	const made = setup(options);
	made.fixture.detectChanges();
	await vi.waitFor(() => expect(made.page.editing.data()).toBeTruthy());
	await vi.waitFor(() => expect(made.page.periods.data()).toBeTruthy());
	await vi.waitFor(() => expect(made.page.chart.data()).toBeTruthy());
	made.fixture.detectChanges();
	await made.fixture.whenStable();
	made.fixture.detectChanges();
	return made;
}
const el = <T extends HTMLElement>(fixture: { nativeElement: HTMLElement }, selector: string) =>
	fixture.nativeElement.querySelector(selector) as T | null;

describe('editing a posted voucher (E1)', () => {
	it('fills the lines from the voucher, asks for a reason, and saves the next version under the same number', async () => {
		const { fixture, page, gateway, notifier, go } = await opened();
		expect(gateway.voucher).toHaveBeenCalledWith('jv_1');
		expect(page.rows().map((r) => [r.ledgerId, r.debit, r.credit, r.narration])).toEqual([
			['repairs', '25000', '', ''],
			['cash', '', '25000', 'Till'],
		]);
		expect([page.kind(), page.date(), page.narration(), page.attachments().length]).toEqual([
			'payment',
			'2026-12-12',
			'December rent',
			1,
		]);
		expect(el(fixture, '#voucher_edit_version')?.textContent).toContain('accounts_edit_makes_version');
		expect(el(fixture, '#voucher_save_draft')).toBeNull();
		expect(el(fixture, '#voucher_post')).toBeNull();
		const save = () => el<HTMLButtonElement>(fixture, '#voucher_save_version') as HTMLButtonElement;
		expect(save().disabled).toBe(true);
		page.setRow(0, { ledgerId: 'rent' });
		page.reason.set('Typo');
		fixture.detectChanges();
		expect(save().disabled).toBe(true);
		const reason = el<HTMLInputElement>(fixture, '#voucher_edit_reason') as HTMLInputElement;
		reason.value = 'Booked to Repairs by mistake';
		reason.dispatchEvent(new Event('input'));
		fixture.detectChanges();
		expect(save().disabled).toBe(false);
		save().click();
		await vi.waitFor(() => expect(go).toHaveBeenCalledWith(['/accounts/vouchers', 'jv_2']));
		const [id, write] = gateway.edit.mock.lastCall as unknown as [string, Record<string, unknown>];
		expect(id).toBe('jv_1');
		expect(write).toMatchObject({
			kind: 'payment',
			date: '2026-12-12',
			reason: 'Booked to Repairs by mistake',
			expectedVersion: 1,
			idempotencyKey: expect.stringMatching(/^jv-/),
			lines: [
				{ ledgerId: 'rent', locationId: 'loc_kol', debitPaise: 2_500_000, creditPaise: 0, narration: '' },
				{ ledgerId: 'cash', locationId: 'loc_kol', debitPaise: 0, creditPaise: 2_500_000, narration: 'Till' },
			],
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('accounts_voucher_edited');
	});

	it('names each refusal: changed by someone else, a closed cash sheet, a document’s entry and the rest', async () => {
		const editFails = [
			refusal('voucher_changed'),
			refusal('cash_sheet_closed'),
			refusal('voucher_posted_by_document'),
			refusal('voucher_not_editable'),
			refusal('location_out_of_scope'),
			refusal('voucher_problem:period_locked'),
			refusal('quota'),
			new Error('down'),
		];
		const { page, notifier } = await opened({ editFails });
		page.reason.set('Booked to Repairs by mistake');
		for (let i = 0; i < editFails.length; i += 1) await page.save();
		expect(notifier.showError.mock.calls.map((c) => c[0])).toEqual([
			'words of accounts_voucher_changed',
			'words of accounts_cash_sheet_closed',
			'words of accounts_refused_posted_by_document',
			'words of accounts_voucher_not_editable',
			'words of accounts_location_out_of_scope',
			'accounts_problem_period_locked',
			'accounts_post_failed',
			'accounts_post_failed',
		]);
		expect(page.posting()).toBe(false);
	});

	it('edits a document’s posting (a bank transfer) on the Journal tab', async () => {
		const { page } = await opened({ voucher: { ...POSTED, kind: 'document', source: { type: 'bankTransfer' } } });
		expect(page.kind()).toBe('journal');
	});

	it('holds nothing while someone else edits it, and fills a contra’s own fields', async () => {
		const contra = {
			...POSTED,
			kind: 'contra',
			lines: [
				{ ledgerId: 'cash', locationId: 'loc_kol', debitPaise: 50_000, creditPaise: 0, narration: '' },
				{ ledgerId: 'rent', locationId: 'loc_kol', debitPaise: 0, creditPaise: 50_000, narration: '' },
			],
		};
		const { page, gateway } = await opened({ voucher: contra, holder: 'adm_other' });
		await vi.waitFor(() => expect(page.lockHeld()).toBe(false));
		expect(page.contra()).toMatchObject({ from: 'rent', to: 'cash', amount: '500' });
		page.reason.set('Moved to the right till');
		expect(page.canSave()).toBe(false);
		await page.save();
		expect(gateway.edit).not.toHaveBeenCalled();
	});
});

/** B6-ED3: the bank's SMS alert fee as Reconcile drafted it: ₹5 out = ₹4.24 + CGST ₹0.38 + SGST ₹0.38. */
const FEE = {
	...POSTED,
	id: 'jv_1',
	number: 'JV/26-27/000231',
	kind: 'payment',
	date: '2026-05-14',
	narration: 'SMS ALERT CHG (bank statement)',
	attachments: [],
	source: { type: 'bankLine', id: 'bl_1', number: null },
	lines: [
		{ ledgerId: 'sms', locationId: 'loc_kol', debitPaise: 424, creditPaise: 0, narration: '' },
		{ ledgerId: 'in_cgst', locationId: 'loc_kol', debitPaise: 38, creditPaise: 0, narration: '' },
		{ ledgerId: 'in_sgst', locationId: 'loc_kol', debitPaise: 38, creditPaise: 0, narration: '' },
		{ ledgerId: 'hdfc', locationId: 'loc_kol', debitPaise: 0, creditPaise: 500, narration: '' },
	],
};

describe('an entry with tax lines, edited (B6-ED3)', () => {
	it('keeps the tax lines by name, works them out from the charge line at the day’s rate, and saves them', async () => {
		const june = new Subject<unknown>();
		const { fixture, page, gateway } = await opened({ voucher: FEE, june });
		await vi.waitFor(() => expect(page.taxWork()?.plan).toBeTruthy());
		fixture.detectChanges();
		expect(gateway.taxRate).toHaveBeenCalledWith('jv_1', '2026-05-14');
		expect([...page.taxRows()]).toEqual([1, 2]);
		expect(page.shownRows().map((r) => [r.ledgerId, r.debit, r.credit])).toEqual([
			['sms', '4.24', ''],
			['in_cgst', '0.38', ''],
			['in_sgst', '0.38', ''],
			['hdfc', '', '5'],
		]);
		// The tax lines pass the system-ledger check, and show their ledgers by name, not to be picked.
		expect(page.checks()).toMatchObject({ noSystemLedger: true, balanced: true });
		const off = [...(fixture.nativeElement as HTMLElement).querySelectorAll('select2')].filter(isOff);
		expect(off.map((list) => optionsOf(list)[0]?.textContent)).toContain('Input CGST');
		expect(el(fixture, '#voucher_tax_worked_out')?.textContent).toContain('vf_tax_worked_out');
		expect(el(fixture, '#voucher_tax_refusal')).toBeNull();
		// The bank in fact took ₹11.80: the charge is ₹10, its tax worked out again at 18%, and the bank line typed.
		page.setRow(0, { debit: '10' });
		// B7-ED3T: the bank line follows the charge typed, the charge and its tax.
		expect(page.shownRows()[3]?.credit).toBe('11.8');
		page.setRow(3, { credit: '11.8' });
		page.reason.set('The bank took ₹11.80');
		expect(page.shownRows().map((r) => r.debit)).toEqual(['10', '0.9', '0.9', '']);
		expect(page.canSave()).toBe(true);
		await page.save();
		const [, write] = gateway.edit.mock.lastCall as unknown as [string, { lines: unknown[] }];
		expect(write.lines).toEqual([
			{ ledgerId: 'sms', locationId: 'loc_kol', debitPaise: 1000, creditPaise: 0, narration: '' },
			{ ledgerId: 'in_cgst', locationId: 'loc_kol', debitPaise: 90, creditPaise: 0, narration: '' },
			{ ledgerId: 'in_sgst', locationId: 'loc_kol', debitPaise: 90, creditPaise: 0, narration: '' },
			{ ledgerId: 'hdfc', locationId: 'loc_kol', debitPaise: 0, creditPaise: 1180, narration: '' },
		]);
		// Another day reads that day's rate: the figures stay shown meanwhile, and Save waits for it.
		page.date.set('2026-06-01');
		await vi.waitFor(() => expect(gateway.taxRate).toHaveBeenCalledWith('jv_1', '2026-06-01'));
		await vi.waitFor(() => expect(page.taxRate.isPlaceholderData()).toBe(true));
		expect([page.checks().noSystemLedger, page.canSave()]).toEqual([true, false]);
		june.next({ date: '2026-06-01', rated: true, ratePercent: 18 });
		june.complete();
		await vi.waitFor(() => expect(page.canSave()).toBe(true));
	});

	/**
	 * B7-ED3T (owner, 22 Dec 2026): "Yes: typing the bank line's total works the charge and the tax back from it, the
	 * way Reconcile drafted it".
	 */
	it('works the charge and the tax back from the bank line’s total typed, as Reconcile drafts it', async () => {
		const { fixture, page, gateway } = await opened({ voucher: FEE });
		await vi.waitFor(() => expect(page.taxWork()?.plan).toBeTruthy());
		// A note typed on the bank line changes nothing: the charge still drives.
		page.setRow(3, { narration: 'HDFC' });
		expect(page.taxFrom()).toBe('charge');
		// The bank in fact took ₹10.00, a total the charge can't reach (₹8.47 makes ₹9.99): typed, it splits back.
		page.setRow(3, { credit: '10' });
		expect(page.taxFrom()).toBe('total');
		expect(page.shownRows().map((r) => [r.ledgerId, r.debit, r.credit])).toEqual([
			['sms', '8.47', ''],
			['in_cgst', '0.76', ''],
			['in_sgst', '0.77', ''],
			['hdfc', '', '10'],
		]);
		expect(page.checks().balanced).toBe(true);
		fixture.detectChanges();
		expect(el(fixture, '#voucher_tax_worked_out')?.textContent).toContain('vf_tax_worked_back');
		page.reason.set('The bank took ₹10');
		expect(page.canSave()).toBe(true);
		await page.save();
		const [, write] = gateway.edit.mock.lastCall as unknown as [string, { lines: { debitPaise: number }[] }];
		expect(write.lines.map((l) => l.debitPaise)).toEqual([847, 76, 77, 0]);
		// Typing the charge again makes it drive: the tax and the bank line follow it.
		page.setRow(0, { debit: '8.48' });
		expect(page.taxFrom()).toBe('charge');
		expect(page.shownRows().map((r) => [r.debit, r.credit])).toEqual([
			['8.48', ''],
			['0.76', ''],
			['0.77', ''],
			['', '10.01'],
		]);
		fixture.detectChanges();
		expect(el(fixture, '#voucher_tax_worked_out')?.textContent).toContain('vf_tax_worked_out');
	});

	it('works output tax back from the money received, on the other side', async () => {
		const sale = {
			...FEE,
			kind: 'receipt',
			lines: [
				{ ledgerId: 'hdfc', locationId: 'loc_kol', debitPaise: 1180, creditPaise: 0, narration: '' },
				{ ledgerId: 'rent', locationId: 'loc_kol', debitPaise: 0, creditPaise: 1000, narration: '' },
				{ ledgerId: 'out_cgst', locationId: 'loc_kol', debitPaise: 0, creditPaise: 90, narration: '' },
				{ ledgerId: 'out_sgst', locationId: 'loc_kol', debitPaise: 0, creditPaise: 90, narration: '' },
			],
		};
		const { page } = await opened({ voucher: sale });
		await vi.waitFor(() => expect(page.taxWork()?.plan).toBeTruthy());
		page.setRow(1, { credit: '20' });
		expect(page.shownRows().map((r) => [r.debit, r.credit])).toEqual([
			['23.6', ''],
			['', '20'],
			['', '1.8'],
			['', '1.8'],
		]);
		page.setRow(0, { debit: '20' });
		expect(page.shownRows().map((r) => [r.debit, r.credit])).toEqual([
			['20', ''],
			['', '16.95'],
			['', '1.52'],
			['', '1.53'],
		]);
	});

	it('says why an entry’s tax lines can’t be worked out again, and never saves it', async () => {
		const { fixture, page } = await opened({ voucher: FEE, rate: { rated: false, ratePercent: null } });
		await vi.waitFor(() => expect(page.taxRefusal()).toBe('tax_not_worked_out'));
		fixture.detectChanges();
		expect(el(fixture, '#voucher_tax_refusal')?.textContent).toContain('accounts_problem_tax_not_worked_out');
		expect(page.shownRows()).toEqual(page.rows());
		page.reason.set('Narration made clearer');
		expect(page.canSave()).toBe(false);
	});
});

describe('the two days of a voucher, picked in the calendar', () => {
	it('keeps the day it holds, plans the reversal for a later day, and clears it', async () => {
		const { fixture, page } = await opened();
		page.reason.set('Rent of December');
		expect([page.date(), page.canSave()]).toEqual(['2026-12-12', true]);
		pickDay(el(fixture, '#voucher_reverse_on'), '2027-01-01');
		fixture.detectChanges();
		expect([page.reverseOn(), page.ownDay()]).toEqual([
			'2027-01-01',
			[{ event: 'after_voucher', on: '2026-12-13' }],
		]);
		expect(page.dayShown('2027-01-01')).toContain('2027');
		el(fixture, 'app-date-box button[title="date_clear"]')?.click();
		fixture.detectChanges();
		expect(page.reverseOn()).toBe('');
		expect(el(fixture, 'button#voucher_attach')).not.toBeNull();
	});

	it('is not saved without a day, or with one that no longer stands', async () => {
		const { fixture, page } = await opened();
		page.reason.set('Rent of December');
		page.date.set('');
		expect([page.canSave(), page.ownDay()]).toEqual([false, [{ event: 'after_voucher', on: null }]]);
		page.date.set('2027-12-12');
		fixture.detectChanges();
		expect([page.checks().balanced, page.canSave()]).toEqual([true, false]);
	});
});
