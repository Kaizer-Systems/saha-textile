import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { DocumentLocksGateway } from '@core/accounts/document-locks.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { VoucherFormPage } from './voucher-form';

/** E1: a posted voucher edited into its next version in the same form, with a reason, held by one person. */

const chart = {
	groups: [
		{ id: 'g_cash', systemKey: 'cash_in_hand', roles: [], parentId: null },
		{ id: 'g_exp', systemKey: 'expenses', roles: [], parentId: null },
	],
	ledgers: [
		{ id: 'cash', name: 'Cash', groupId: 'g_cash', handPosting: true, active: true },
		{ id: 'rent', name: 'Rent', groupId: 'g_exp', handPosting: true, active: true },
		{ id: 'repairs', name: 'Repairs', groupId: 'g_exp', handPosting: true, active: true },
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
const refusal = (message: string) => ({ error: { error: { message } } });

function setup(options: { voucher?: unknown; editFails?: unknown[]; holder?: string } = {}) {
	const fails = [...(options.editFails ?? [])];
	const gateway = {
		chart: vi.fn(() => of(chart)),
		periods: vi.fn(() => of({ locks: [] })),
		draft: vi.fn(),
		voucher: vi.fn(() => of(options.voucher ?? POSTED)),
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
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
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
			'accounts_voucher_changed',
			'accounts_cash_sheet_closed',
			'accounts_refused_posted_by_document',
			'accounts_voucher_not_editable',
			'accounts_location_out_of_scope',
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
