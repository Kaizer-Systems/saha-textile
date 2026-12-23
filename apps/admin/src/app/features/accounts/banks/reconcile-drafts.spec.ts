import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { DraftEditPopup } from './draft-edit-popup';
import { ReconcilePage, hasDraft } from './reconcile-page';
import { reconcileProblem } from './reconcile-problem';

import type { ReconcileRow } from '@saha-textile/contracts';

/**
 * Draft entries on Reconcile (refunds brief section 3: D1–D4, L2; pictures c1, c2, c3) and a line whose entry was
 * reversed (copy-check fix 7).
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

const at = (ledgerId: string, ledgerName: string, debitPaise: number, creditPaise = 0) => ({
	ledgerId,
	ledgerName,
	locationId: 'loc_kol',
	locationName: 'Kolkata warehouse',
	debitPaise,
	creditPaise,
});
const CHARGE_LINES = [
	at('led_charges', 'Bank charges', 424),
	at('led_cgst', 'Input CGST', 38),
	at('led_sgst', 'Input SGST', 38),
	at('led_bank', 'HDFC current', 0, 500),
];
const REFUND = {
	voucherId: 'r14',
	number: 'RF/26-27/000014',
	date: '2026-12-18',
	narration: 'Refund to Shreya Ghosh',
	inPaise: 0,
	outPaise: 10_000,
};
const line = (id: string, over: Partial<ReconcileRow> = {}): ReconcileRow =>
	({
		id,
		bankAccountId: 'bank_1',
		date: '2026-12-18',
		description: 'IMPS CHG 18-12-2026',
		reference: '',
		outPaise: 500,
		inPaise: 0,
		balancePaise: null,
		key: `k_${id}`,
		importId: 'imp_1',
		status: 'suggested',
		match: {
			voucherIds: [],
			why: 'rule:CHG',
			sure: false,
			by: null,
			at: null,
			entry: 'bank_charge',
			gstPercent: 18,
			gateway: null,
			ruleId: 'rule_bank_charges',
		},
		rejectedKeys: [],
		createdAt: '2026-12-18T06:00:00.000Z',
		entries: [],
		draft: {
			kind: 'payment',
			date: '2026-12-18',
			narration: 'IMPS CHG 18-12-2026 (bank statement)',
			amountPaise: 500,
			lines: CHARGE_LINES,
		},
		...over,
	}) as ReconcileRow;
/** Picture c1: a ₹105 line = the ₹100 refund + a ₹5 bank-charges draft. */
const SPLIT = line('l_105', {
	description: 'IMPS/RFND/SHREYA GHOSH/CHG INCL',
	outPaise: 10_500,
	entries: [REFUND],
	match: { ...line('x').match!, voucherIds: ['r14'], why: 'split:amount_party:CHG' },
});
/** Picture c2: a sure ₹100 line beside a ₹5 CHG draft. */
const SURE = line('l_100', {
	description: 'IMPS/RFND/SHREYA GHOSH',
	outPaise: 10_000,
	entries: [REFUND],
	draft: null,
	match: { ...line('x').match!, voucherIds: ['r14'], why: 'amount_party', sure: true, entry: null, gstPercent: null },
});
const RELEASED = line('l_free', {
	status: 'unmatched',
	match: null,
	draft: null,
	note: { kind: 'entry_reversed', voucherId: 'jv_9', number: 'JV/26-27/000009', at: '2026-12-19T05:00:00.000Z' },
});

function mount<T>(component: Type<T>, providers: { banks: Record<string, unknown>; permissions?: string[] }) {
	TestBed.resetTestingModule();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const opened: { componentInstance: { start: ReturnType<typeof vi.fn> }; result: Promise<unknown> }[] = [];
	let result: Promise<unknown> = Promise.resolve(true);
	TestBed.configureTestingModule({
		imports: [
			component,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient()),
			provideRouter([]),
			{ provide: BanksGateway, useValue: providers.banks },
			{
				provide: LedgerGateway,
				useValue: {
					chart: () =>
						of({
							groups: [],
							ledgers: [
								{ id: 'led_rent', name: 'Rent', active: true, handPosting: true },
								{ id: 'led_cgst', name: 'Input CGST', active: true, handPosting: false },
								{ id: 'led_debtors', name: 'Customers', active: true, handPosting: false },
								{ id: 'led_bank', name: 'HDFC current', active: true, handPosting: true },
								{ id: 'led_old', name: 'Old', active: false, handPosting: true },
							],
						}),
				},
			},
			{
				provide: LocationsGateway,
				useValue: {
					list: () =>
						of([
							{ id: 'loc_kol', name: 'Kolkata warehouse', active: true },
							{ id: 'loc_gone', name: 'Closed', active: false },
						]),
				},
			},
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(providers.permissions ?? ['accounts.post']) } },
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn(() => {
						const ref = { componentInstance: { start: vi.fn() }, result };
						opened.push(ref);
						return ref;
					}),
				},
			},
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'bank_1' })) } },
		],
	});
	const fixture = TestBed.createComponent(component);
	fixture.detectChanges();
	return {
		fixture,
		page: fixture.componentInstance,
		notifier,
		opened,
		closeWith: (value: Promise<unknown>): void => {
			result = value;
		},
	};
}

const banks = (items: ReconcileRow[], over: Record<string, unknown> = {}) => ({
	one: vi.fn(() => of({ id: 'bank_1', shortName: 'HDFC current', ledgerId: 'led_bank', locationId: 'loc_kol' })),
	reconcile: vi.fn(() =>
		of({ items, counts: { suggested: items.length, unmatched: 0, accepted: 12 }, sure: 1, showLocation: false }),
	),
	confirmDraft: vi.fn(() => of({})),
	confirmDrafts: vi.fn(() => of({ confirmed: 2 })),
	...over,
});

describe('a draft entry under its line (refunds brief D1, pictures c1 and c2)', () => {
	it('names the entries a split line pays and the entry it makes, and says why and what happens on Confirm', async () => {
		const { fixture, page } = mount(ReconcilePage, { banks: banks([SPLIT, SURE, line('l_5')]) });
		await settle(fixture);
		const text = fixture.nativeElement.textContent as string;
		expect(text).toContain('RF/26-27/000014');
		expect(text).toContain('bank_new_entry');
		expect(text).toContain('bank_draft_title');
		expect([hasDraft(SPLIT), hasDraft(SURE), hasDraft({ ...SPLIT, status: 'accepted' })]).toEqual([
			true,
			false,
			false,
		]);
		expect([page.newText(SPLIT), page.newText(line('l_5'))]).toEqual([
			'bank_new_bank_charge_plain',
			'bank_new_bank_charge',
		]);
		expect(page.newText(line('l_0', { match: { ...line('x').match!, gstPercent: null } }))).toBe(
			'bank_new_bank_charge_plain',
		);
		expect([
			page.whyText(SPLIT),
			page.whyText({ ...SPLIT, match: { ...SPLIT.match!, why: 'split:upi_ref:CHG' } }),
		]).toEqual(['bank_why_split_party', 'bank_why_split_ref']);
		// Once confirmed, the line names the entry made first, then the entries it pays; its pill says sure.
		const made = { ...REFUND, voucherId: 'jv_new', number: 'JV/26-27/000016', outPaise: 500 };
		const confirmed = { ...SPLIT, status: 'accepted' as const, draft: null, entries: [made, REFUND] };
		const words = vi.spyOn(TestBed.inject(TranslocoService), 'translate');
		expect(page.whyText(confirmed)).toBe('bank_why_split_party');
		expect(words).toHaveBeenLastCalledWith('bank_why_split_party', {
			entry: '₹100.00',
			rest: '₹5.00',
			words: 'CHG',
		});
		expect(page.whyText({ ...confirmed, entries: [] })).toBe('bank_why_split_party');
		expect(words).toHaveBeenLastCalledWith('bank_why_split_party', { entry: '₹0.00', rest: '₹0.00', words: 'CHG' });
		expect([page.sure(confirmed), page.sure(SPLIT)]).toEqual(['sure', 'draft']);
		// L2: one location, so the draft's table has no Location column.
		expect(page.showLocation()).toBe(false);
		expect(fixture.nativeElement.querySelector('tbody table thead')?.textContent).not.toContain(
			'accounts_location',
		);
		expect([page.draftNote(SPLIT), page.draftNote(line('l_5'))]).toEqual([
			'bank_draft_then_split bank_draft_gst_rate',
			'bank_draft_then bank_draft_gst_rate',
		]);
		const interest = line('l_int', {
			inPaise: 41_200,
			outPaise: 0,
			match: { ...line('x').match!, entry: 'interest', gstPercent: null },
			draft: { ...line('x').draft!, kind: 'receipt', amountPaise: 41_200, lines: [at('led_int', '', 0, 41_200)] },
		});
		expect(page.draftNote(interest)).toBe('bank_draft_then');
		expect([page.total(line('l_5')), page.money(0), page.money(42_400)]).toEqual(['5.00', '', '424.00']);
		// With accounts.post a draft row offers Edit, Confirm (and, without accounts.edit, no Turn down).
		const titles = [...fixture.nativeElement.querySelectorAll('tbody tr td:last-child > ul button')].map(
			(b) => (b as HTMLElement).title,
		);
		expect(titles).toEqual(['bank_draft_edit', 'bank_draft_confirm', 'bank_draft_edit', 'bank_draft_confirm']);
		expect(fixture.nativeElement.querySelector('#bank_accept_sure')).toBeNull();
	});

	it('shows each line’s location when the company has several, and a line freed by a reversal with its note', async () => {
		const g = banks([line('l_5'), RELEASED], {
			reconcile: vi.fn(() =>
				of({
					items: [line('l_5'), RELEASED],
					counts: { suggested: 1, unmatched: 1, accepted: 0 },
					sure: 0,
					showLocation: true,
				}),
			),
		});
		const { fixture, page } = mount(ReconcilePage, { banks: g, permissions: ['accounts.edit', 'accounts.post'] });
		expect(page.showLocation()).toBe(true);
		await settle(fixture);
		expect(fixture.nativeElement.textContent).toContain('Kolkata warehouse');
		expect([page.noteText(RELEASED), page.noteText(line('l_5'))]).toEqual(['bank_note_entry_reversed', null]);
		expect(fixture.nativeElement.textContent).toContain('bank_note_entry_reversed');
	});

	it('confirms a draft as drafted, and opens Edit before confirming with the draft and the period', async () => {
		const g = banks([line('l_5')]);
		const { fixture, page, notifier, opened, closeWith } = mount(ReconcilePage, { banks: g });
		await settle(fixture);
		expect(await page.confirm(line('l_5'))).toBe(true);
		expect(g.confirmDraft).toHaveBeenCalledWith('bank_1', 'l_5', { ...page.range(), lines: null, narration: null });
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('bank_draft_confirmed');
		notifier.showSuccess.mockClear();
		await page.editDraft(line('l_5'));
		expect(opened[0]?.componentInstance.start).toHaveBeenCalledWith({
			bankAccountId: 'bank_1',
			line: line('l_5'),
			period: page.range(),
			showLocation: false,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('bank_draft_confirmed');
		notifier.showSuccess.mockClear();
		const dismissed = Promise.reject(new Error('dismissed'));
		void dismissed.catch(() => undefined);
		closeWith(dismissed);
		await page.editDraft(line('l_5'));
		expect(notifier.showSuccess).not.toHaveBeenCalled();
	});

	it('ticks drafts and confirms them together, never the sure matches (D2)', async () => {
		const g = banks([SPLIT, SURE, line('l_5')], {
			confirmDrafts: vi
				.fn()
				.mockReturnValueOnce(of({ confirmed: 2 }))
				.mockReturnValueOnce(throwError(() => ({ error: { message: 'bank_line_no_draft' } }))),
		});
		const { fixture, page, notifier } = mount(ReconcilePage, { banks: g });
		await settle(fixture);
		expect([page.ticks(), page.allTicked()]).toEqual([true, false]);
		await page.confirmTicked();
		expect(g.confirmDrafts).not.toHaveBeenCalled();
		(fixture.nativeElement.querySelector('#bank_tick_all') as HTMLInputElement).click();
		expect(page.tickedHere().map((r) => r.id)).toEqual(['l_105', 'l_5']);
		expect(page.allTicked()).toBe(true);
		page.tickAll();
		expect(page.ticked().size).toBe(0);
		page.tick(SPLIT);
		page.tick(line('l_5'));
		page.tick(line('l_5'));
		page.tick(line('l_5'));
		await page.confirmTicked();
		expect(g.confirmDrafts).toHaveBeenCalledWith('bank_1', { ...page.range(), lineIds: ['l_105', 'l_5'] });
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('bank_drafts_confirmed_n');
		expect(page.ticked().size).toBe(0);
		page.tick(SPLIT);
		await page.confirmTicked();
		expect(notifier.showError).toHaveBeenLastCalledWith('bank_problem_bank_line_no_draft');
		expect(page.ticked().size).toBe(1);
	});

	it('shows no ticks to someone who may not post vouchers, nor with no drafts', async () => {
		const none = mount(ReconcilePage, { banks: banks([SPLIT]), permissions: ['accounts.edit'] });
		await settle(none.fixture);
		expect([none.page.mayPost(), none.page.ticks(), none.page.allTicked()]).toEqual([false, false, false]);
		const plain = mount(ReconcilePage, { banks: banks([SURE]) });
		await settle(plain.fixture);
		expect(plain.page.ticks()).toBe(false);
	});
});

describe('refusals on Reconcile in words', () => {
	it('names an entry already posted, the books’ own refusals, and the bank screens’ words', () => {
		expect(reconcileProblem('bank_draft_already_posted:JV/26-27/000007')).toEqual({
			key: 'bank_problem_bank_draft_already_posted',
			params: { number: 'JV/26-27/000007' },
		});
		expect(reconcileProblem('voucher_problem:ledger_not_by_hand')).toEqual({
			key: 'accounts_problem_ledger_not_by_hand',
			params: {},
		});
		expect(reconcileProblem('bank_draft_bank_amount_differs').key).toBe(
			'bank_problem_bank_draft_bank_amount_differs',
		);
		expect(reconcileProblem('location_out_of_scope').key).toBe('bank_problem_location_out_of_scope');
		expect(reconcileProblem('something_else').key).toBe('bank_problem_failed');
	});
});

describe('Edit before confirming (refunds brief D1, picture c3)', () => {
	const start = (over: Partial<Parameters<DraftEditPopup['start']>[0]> = {}) => ({
		bankAccountId: 'bank_1',
		line: line('l_5'),
		period: { from: '2026-12-01', to: '2026-12-31' },
		showLocation: true,
		...over,
	});

	it('fills the New voucher lines from the draft, offers hand ledgers and the draft’s own, and confirms as left', async () => {
		const confirmDraft = vi
			.fn()
			.mockReturnValueOnce(throwError(() => ({ error: { message: 'bank_draft_bank_amount_differs' } })))
			.mockReturnValueOnce(of({}));
		const { fixture, page } = mount(DraftEditPopup, { banks: { confirmDraft } });
		expect([page.ledgers().length, page.activeLocations().length]).toEqual([0, 0]);
		page.addRow();
		expect(page.rows()[0]?.locationId).toBe('');
		await page.confirm();
		expect(confirmDraft).not.toHaveBeenCalled();
		page.start(start());
		await settle(fixture);
		expect(page.rows().map((r) => [r.ledgerId, r.debit, r.credit])).toEqual([
			['led_charges', '4.24', ''],
			['led_cgst', '0.38', ''],
			['led_sgst', '0.38', ''],
			['led_bank', '', '5.00'],
		]);
		expect(page.narration()).toBe('IMPS CHG 18-12-2026 (bank statement)');
		expect(page.ledgers().map((l) => l.id)).toEqual(['led_bank', 'led_cgst', 'led_rent']);
		expect(page.activeLocations().map((l) => l.id)).toEqual(['loc_kol']);
		expect(page.lineMoney(line('l_5'))).toEqual({ key: 'bank_draft_out', amount: '₹5.00' });
		expect(page.lineMoney(line('l_in', { inPaise: 100, outPaise: 0 }))).toEqual({
			key: 'bank_draft_in',
			amount: '₹1.00',
		});
		expect(page.day('2026-12-18')).toBe('18 Dec 2026');
		expect(fixture.nativeElement.textContent).toContain('bank_draft_edit_help');
		// Any split: rent takes the charge, the GST lines go, a line added and taken out again.
		page.setRow(0, { ledgerId: 'led_rent', debit: '5' });
		page.removeRow(1);
		page.removeRow(1);
		page.addRow();
		expect(page.rows().at(-1)).toEqual({
			ledgerId: '',
			locationId: 'loc_kol',
			debit: '',
			credit: '',
			narration: '',
		});
		page.removeRow(2);
		page.narration.set('  ');
		expect(page.ready()).toBe(true);
		await page.confirm();
		expect(page.problem()).toEqual({ key: 'bank_problem_bank_draft_bank_amount_differs', params: {} });
		page.narration.set('Locker rent');
		await page.confirm();
		expect(confirmDraft).toHaveBeenLastCalledWith('bank_1', 'l_5', {
			from: '2026-12-01',
			to: '2026-12-31',
			lines: [
				{ ledgerId: 'led_rent', locationId: 'loc_kol', debitPaise: 500, creditPaise: 0 },
				{ ledgerId: 'led_bank', locationId: 'loc_kol', debitPaise: 0, creditPaise: 500 },
			],
			narration: 'Locker rent',
		});
		expect(confirmDraft.mock.calls[0]?.[2]).toMatchObject({ narration: null });
		expect(TestBed.inject(NgbActiveModal).close).toHaveBeenCalledWith(true);
	});

	it('waits for lines that balance, and hides Location with one location (L2)', async () => {
		const confirmDraft = vi.fn(() => of({}));
		const { fixture, page } = mount(DraftEditPopup, { banks: { confirmDraft } });
		page.start(start({ showLocation: false }));
		await settle(fixture);
		expect(fixture.nativeElement.querySelector('thead')?.textContent).not.toContain('accounts_location');
		page.setRow(0, { debit: '4' });
		expect(page.ready()).toBe(false);
		await page.confirm();
		expect(confirmDraft).not.toHaveBeenCalled();
	});
});
