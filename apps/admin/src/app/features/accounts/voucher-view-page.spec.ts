// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { documentLink } from '@core/accounts/document-pages';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { pickDay } from '@core/date-rules/day-limits.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { rupees } from './ledger-helpers';
import { VoucherViewPage, inSentence, postedWordsOf } from './voucher-view';

/** One voucher with its lines, and Reverse on a date with a reason (accounts brief Q3, Q5). */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
/** A refusal as the API sends it: the code in its issue. */
const refusal = (code: string) => ({
	error: { error: { issues: [{ path: ['refused'], code, message: code }] } },
});
const REFUSED = {
	accounts_reverse_super_admin: 'Only the super admin can reverse it.',
	accounts_refused_posted_by_document: 'A document posted this entry.',
};
const VOUCHER = {
	id: 'jv_1',
	number: 'JV/26-27/000041',
	kind: 'journal',
	date: '2026-11-20',
	narration: 'Rent for November',
	lines: [
		{ ledgerId: 'rent', locationId: 'loc_b', debitPaise: 25_000_00, creditPaise: 0, narration: 'Barasat shop' },
		{ ledgerId: 'gone', locationId: 'loc_x', debitPaise: 0, creditPaise: 25_000_00, narration: '' },
	],
	source: { type: 'purchase_bill', id: 'pb_1', number: 'PB/26-27/000012' },
	reversalOfId: null,
	reversedById: null,
	reverseOn: '2026-12-01',
	idempotencyKey: null,
	attachments: [],
	attachmentLinks: [
		{ assetId: 'a1', name: 'rent-receipt.pdf', url: 'https://cdn.example.test/a1' },
		{ assetId: 'a2', name: 'agreement.pdf', url: null },
	],
	totalPaise: 25_000_00,
	createdBy: 'adm_1',
	createdAt: '2026-11-20T06:00:00.000Z',
};

function mount(
	options: {
		id?: string | null;
		voucher?: unknown;
		permissions?: string[];
		administrator?: boolean;
		reverse?: ReturnType<typeof vi.fn>;
		history?: unknown;
	} = {},
) {
	TestBed.resetTestingModule();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	const calls = {
		voucher: vi.fn(() => of(options.voucher ?? VOUCHER)),
		chart: vi.fn(() => of({ groups: [], ledgers: [{ id: 'rent', name: 'Rent', groupId: 'g1' }] })),
		reverse: options.reverse ?? vi.fn(() => of({ id: 'jv_2', number: 'JV/26-27/000042' })),
		history: vi.fn(() => of(options.history ?? { versions: [], entries: [] })),
	};
	const id = options.id === undefined ? 'jv_1' : options.id;
	TestBed.configureTestingModule({
		imports: [
			VoucherViewPage,
			TranslocoTestingModule.forRoot({
				langs: { en: REFUSED },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideTanStackQuery(queries),
			provideRouter([]),
			{ provide: LedgerGateway, useValue: calls },
			{
				provide: LocationsGateway,
				useValue: { list: vi.fn(() => of([{ id: 'loc_b', name: 'Barasat', active: true }])) },
			},
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: {
					permissions: signal(options.permissions ?? ['accounts.index', 'accounts.post']),
					administrator: signal(options.administrator ?? true),
				},
			},
			{
				provide: ActivatedRoute,
				useValue: { paramMap: of(convertToParamMap(id === null ? {} : { id })) },
			},
		],
	});
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const fixture = TestBed.createComponent(VoucherViewPage);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, calls, notifier, invalidate, navigate };
}
async function opened(options: Parameters<typeof mount>[0] = {}) {
	const harness = mount(options);
	await settle(harness.fixture);
	return harness;
}

const el = <T extends HTMLElement = HTMLElement>(fixture: { nativeElement: HTMLElement }, selector: string) =>
	fixture.nativeElement.querySelector(selector) as T | null;
const text = (fixture: { nativeElement: HTMLElement }) => fixture.nativeElement.textContent ?? '';
const cells = (row: Element | undefined) =>
	[...(row?.querySelectorAll('td') ?? [])].map((td) => td.textContent?.replace(/\s+/g, ' ').trim() ?? '');
const enter = async (
	fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void },
	box: Element | null,
	value: string,
) => {
	(box as HTMLInputElement).value = value;
	box?.dispatchEvent(new Event('input'));
	await settle(fixture);
};

describe('a voucher (Q3)', () => {
	it('shows its number, kind, day, reversal day, source, lines with ledger and location names, totals, narration and files', async () => {
		const { fixture, calls } = await opened();
		expect(calls.voucher).toHaveBeenCalledWith('jv_1');
		expect(el(fixture, 'h5.mb-1')?.textContent).toContain('JV/26-27/000041');
		expect(el(fixture, 'h5.mb-1 .badge')?.textContent?.trim()).toBe('accounts_kind_journal');
		expect(text(fixture)).toContain('accounts_reverse_on 2026-12-01');
		expect(text(fixture)).toContain('PB/26-27/000012');
		const lines = [...fixture.nativeElement.querySelectorAll('tbody tr')];
		expect(cells(lines[0])).toEqual(['Rent', 'Barasat', rupees(25_000_00), '', 'Barasat shop']);
		expect(cells(lines[1])).toEqual(['gone', 'loc_x', '', rupees(25_000_00), '']);
		expect(cells(lines[2])).toEqual(['accounts_total', rupees(25_000_00), rupees(25_000_00), '']);
		expect(el(fixture, 'a[href="/accounts/ledgers/rent"]')).not.toBeNull();
		expect(text(fixture)).toContain('accounts_narration: Rent for November');
		const files = [...fixture.nativeElement.querySelectorAll('a[target="_blank"]')] as HTMLAnchorElement[];
		// A file without a link shows its name only, so a click can't open this page again.
		expect(files.map((a) => a.textContent?.trim())).toEqual(['rent-receipt.pdf']);
		expect(text(fixture)).toContain('agreement.pdf');
		expect(files[0]?.getAttribute('href')).toBe('https://cdn.example.test/a1');
		expect(el(fixture, '#voucher_reverse_open')).not.toBeNull();
	});

	it('names a source by its type when it has no number, and leaves out the narration and files when there are none', async () => {
		const { fixture } = await opened({
			voucher: {
				...VOUCHER,
				source: { type: 'cash_sheet', id: 'cs_1', number: null },
				reverseOn: null,
				narration: '',
				attachmentLinks: [],
			},
		});
		expect(text(fixture)).toContain('cash_sheet');
		expect(text(fixture)).not.toContain('accounts_reverse_on');
		expect(text(fixture)).not.toContain('accounts_narration:');
		expect(text(fixture)).not.toContain('accounts_attachments');
	});

	it('links a reversed voucher to its reversal and a reversal to its original, with no Reverse on either', async () => {
		const reversed = await opened({ voucher: { ...VOUCHER, source: null, reversedById: 'jv_9' } });
		expect(el(reversed.fixture, 'a[href="/accounts/vouchers/jv_9"]')?.textContent).toContain(
			'accounts_open_reversal',
		);
		expect(el(reversed.fixture, '#voucher_reverse_open')).toBeNull();
		const reversal = await opened({ voucher: { ...VOUCHER, reversalOfId: 'jv_8' } });
		expect(el(reversal.fixture, 'a[href="/accounts/vouchers/jv_8"]')?.textContent).toContain(
			'accounts_open_original',
		);
		expect(el(reversal.fixture, '#voucher_reverse_open')).toBeNull();
	});

	it('offers no Reverse to someone who may not post or is no Administrator, and reads nothing without an id', async () => {
		const reader = await opened({ permissions: ['accounts.index'] });
		expect(el(reader.fixture, '#voucher_reverse_open')).toBeNull();
		// The API reverses for an Administrator only; who may post still edits an entry of its own.
		const accountant = await opened({ voucher: { ...VOUCHER, source: null }, administrator: false });
		expect(el(accountant.fixture, '#voucher_reverse_open')).toBeNull();
		expect(el(accountant.fixture, '#voucher_edit')).not.toBeNull();
		const none = await opened({ id: null });
		expect(none.page.id()).toBe('');
		expect(none.calls.voucher).not.toHaveBeenCalled();
	});
});

describe('editing and the history beneath (E1, D5)', () => {
	it('offers Edit beside Reverse on an entry of its own, and hides it where Reverse is hidden', async () => {
		const { fixture } = await opened({ voucher: { ...VOUCHER, source: null } });
		expect(el(fixture, 'a#voucher_edit')?.getAttribute('href')).toBe('/accounts/vouchers/jv_1/edit');
		const reader = await opened({ permissions: ['accounts.index'] });
		expect(el(reader.fixture, '#voucher_edit')).toBeNull();
		const document = await opened({ voucher: { ...VOUCHER, postedByDocument: true } });
		expect(el(document.fixture, '#voucher_edit')).toBeNull();
	});

	it('says which version it is, sends an earlier version to the latest, and names a bank line’s entry by its words', async () => {
		const { fixture } = await opened({
			voucher: {
				...VOUCHER,
				source: { type: 'bankLine', id: 'bl_1', number: 'IMPS/RFND/ST2612000044/CHG INCL' },
				version: 1,
				versionCount: 2,
				latestId: 'jv_7',
				reversedById: 'jv_6',
			},
		});
		expect(el(fixture, '#voucher_version')?.textContent).toContain('accounts_version_of');
		expect(el(fixture, '#voucher_replaced a')?.getAttribute('href')).toBe('/accounts/vouchers/jv_7');
		expect(text(fixture)).not.toContain('accounts_reversed_by');
		expect(text(fixture)).toContain('accounts_from_bank_line');
		expect(text(fixture)).not.toContain('bankLine');
		expect(el(fixture, '#voucher_edit')).toBeNull();
		const plain = await opened({ voucher: { ...VOUCHER, source: { type: 'bankLine', id: 'bl_1', number: null } } });
		expect(el(plain.fixture, '#voucher_version')).toBeNull();
		expect(el(plain.fixture, '#voucher_replaced')).toBeNull();
	});

	it('shows the lines as cards on a phone, with the totals', async () => {
		const { fixture } = await opened();
		const cards = [
			...fixture.nativeElement.querySelectorAll('#voucher_line_cards .rounded.border'),
		] as HTMLElement[];
		const parts = (card: HTMLElement | undefined) =>
			[...(card?.children ?? [])].map((part) => part.textContent?.replace(/\s+/g, ' ').trim());
		expect(parts(cards[0])).toEqual(['Rent', 'Barasat', `accounts_debit ${rupees(25_000_00)}`, 'Barasat shop']);
		expect(parts(cards[1])).toEqual(['gone', 'loc_x', `accounts_credit ${rupees(25_000_00)}`]);
		expect(el(fixture, '#voucher_line_cards .fw-bold')?.textContent).toContain('accounts_total');
	});

	it('lists every step beneath the voucher, and nothing before the history is read', async () => {
		const { fixture, page } = await opened({
			history: {
				versions: [VOUCHER],
				entries: [
					{
						at: '2026-11-20T06:00:00.000Z',
						who: 'Accountant',
						role: null,
						action: 'accounts.voucher.post',
						diffs: [],
						metadata: { number: 'JV/26-27/000041' },
					},
					{
						at: '2026-11-21T06:00:00.000Z',
						who: null,
						role: null,
						action: 'voucher.reversed',
						diffs: [],
						metadata: { automatic: true, date: '2026-12-01', number: 'JV/26-27/000050' },
					},
				],
			},
		});
		const steps = [...fixture.nativeElement.querySelectorAll('#voucher_history li')] as HTMLElement[];
		expect(steps).toHaveLength(2);
		expect(steps[0]?.querySelector('b')?.textContent).toBe('vh_posted');
		expect(steps[0]?.classList.contains('border-bottom')).toBe(true);
		expect(steps[1]?.classList.contains('border-bottom')).toBe(false);
		expect(steps[1]?.textContent).toContain('vh_the_app');
		expect(page.steps()).toHaveLength(2);
		const none = await opened({ id: null });
		expect(none.page.steps()).toEqual([]);
		expect(el(none.fixture, '#voucher_history')).toBeNull();
	});
});

describe('an entry a document posted (E3)', () => {
	it('hides Reverse, says it changes through its document and links to the document’s page', async () => {
		const { fixture } = await opened({
			voucher: {
				...VOUCHER,
				source: { type: 'refundVoucher', id: 'rf_1', number: 'RF/26-27/000014' },
				postedByDocument: true,
			},
		});
		expect(el(fixture, '#voucher_reverse_open')).toBeNull();
		const note = el(fixture, '#voucher_through_document');
		expect(note?.textContent).toContain('accounts_change_through_document');
		expect(note?.textContent).toContain('accounts_posted_by_document');
		expect(el(fixture, 'a[href="/accounts/refund-vouchers/rf_1"]')?.textContent).toContain(
			'accounts_open_document',
		);
	});

	it('says so without a link when the admin has no page for that document, or it has no number', async () => {
		const { fixture } = await opened({
			voucher: {
				...VOUCHER,
				source: { type: 'supplierPayment', id: 'sp_1', number: null },
				postedByDocument: true,
			},
		});
		expect(el(fixture, '#voucher_through_document a')).toBeNull();
		expect(el(fixture, '#voucher_through_document')?.textContent).toContain('accounts_posted_by_kind');
		expect(documentLink(null)).toBeNull();
		expect(documentLink({ type: 'creditNote', id: 'cn_1' })).toEqual(['/accounts/credit-notes', 'cn_1']);
		expect(documentLink({ type: 'yearClose', id: '2025-26' })).toEqual(['/accounts/year-close']);
		// B7-ED5: each landed with its own undo.
		expect(documentLink({ type: 'stockTransfer', id: 'tr_1' })).toEqual(['/transfers', 'tr_1']);
		expect(documentLink({ type: 'purchaseReturn', id: 'pr_1' })).toEqual(['/purchase-returns', 'pr_1']);
		expect(documentLink({ type: 'creditNoteRefund', id: 'cn_1' })).toEqual(['/accounts/credit-notes', 'cn_1']);
		// An opening balance and an advance set against a bill carry the business's id, its supplier page's too.
		expect(documentLink({ type: 'partyOpening', id: 'biz_1' })).toEqual(['/businesses', 'biz_1']);
		expect(documentLink({ type: 'advanceUse', id: 'biz_1' })).toEqual(['/suppliers', 'biz_1']);
		// A supplier payment opens from its purchase entry, whose id the voucher doesn't carry.
		expect(documentLink({ type: 'supplierPayment', id: 'sp_1' })).toBeNull();
		expect(documentLink({ type: 'depreciation', id: '2026-10' })).toEqual([
			'/accounts/assets/depreciation',
			'2026-10',
		]);
		expect(documentLink({ type: 'fixedAsset', id: 'fa_1' })).toEqual(['/accounts/assets', 'fa_1']);
		expect(documentLink({ type: 'businessSetOff', id: 'jv_setoff_1' })).toEqual(['/businesses']);
		// An advance's undo is on the person's page; the entry carries the advance's id, so the link opens the list.
		expect(documentLink({ type: 'payrollAdvance', id: 'adv_1' })).toEqual(['/payroll/advances']);
	});

	it('links a document with a page of its own but no number by its kind, and names kinds inside a sentence', async () => {
		const { fixture, page } = await opened({
			voucher: { ...VOUCHER, source: { type: 'yearClose', id: '2025-26', number: null }, postedByDocument: true },
		});
		expect(el(fixture, 'a#voucher_open_document')?.getAttribute('href')).toBe('/accounts/year-close');
		expect(page.sourceDocument()).toMatchObject({ kind: 'accounts_doc_yearClose', number: null });
		expect([
			inSentence('Refund voucher'),
			inSentence('GST challan'),
			inSentence('X'),
			inSentence('রিফান্ড ভাউচার'),
		]).toEqual(['refund voucher', 'GST challan', 'X', 'রিফান্ড ভাউচার']);
		const plain = await opened({ voucher: { ...VOUCHER, source: null } });
		expect(plain.page.sourceDocument()).toBeNull();
	});

	it('names a purchase return’s write-off by the return, and a transfer’s later entries by the general words', async () => {
		const { page } = await opened({
			voucher: {
				...VOUCHER,
				source: { type: 'purchaseReturn', id: 'pr_1', number: null },
				postedByDocument: true,
			},
		});
		expect(page.sourceDocument()).toMatchObject({ kind: 'accounts_doc_purchaseReturn', number: null });
		const words = (type: string | null, idempotencyKey: string | null, number: string | null = 'X/1') =>
			postedWordsOf({ source: type ? { type, id: 'd', number } : null, idempotencyKey } as never);
		expect([
			words('purchaseReturn', null, null),
			words('stockTransfer', 'transfer:1:dispatch'),
			words('stockTransfer', 'transfer:1:receive'),
			words('stockTransfer', null),
			words(null, null),
		]).toEqual(['purchaseReturnWrittenOff', 'stockTransfer', '', '', '']);
	});

	it('names the refusal when the server says a document posted it', async () => {
		const reverse = vi.fn(() => throwError(() => refusal('voucher_posted_by_document')));
		const { page, notifier } = await opened({ reverse });
		await page.reverse();
		expect(notifier.showError).toHaveBeenLastCalledWith(REFUSED.accounts_refused_posted_by_document);
	});
});

describe('an entry of the asset register, or older than the books (V-14)', () => {
	const run = {
		...VOUCHER,
		source: { type: 'depreciation', id: '2026-02', number: null },
		postedByDocument: true,
		undoWay: 'undo',
	};

	it('names the asset register’s own undo, and offers no Reverse', async () => {
		const { fixture } = await opened({ voucher: { ...run, booksEve: null } });
		expect(el(fixture, '#voucher_undo_named')?.textContent?.trim()).toBe('accounts_doc_how_depreciation');
		expect(el(fixture, 'a#voucher_open_document')?.getAttribute('href')).toBe(
			'/accounts/assets/depreciation/2026-02',
		);
		expect(el(fixture, '#voucher_reverse_open')).toBeNull();
		expect(text(fixture)).toContain('accounts_doc_depreciation');
	});

	it('reverses one dated before the books start on their eve, its assets read again', async () => {
		const { fixture, page, calls, invalidate } = await opened({ voucher: { ...run, booksEve: '2026-03-31' } });
		expect(el(fixture, '#voucher_older_than_books')).not.toBeNull();
		expect(el(fixture, '#voucher_through_document')).toBeNull();
		expect(el(fixture, '#voucher_edit')).toBeNull();
		el<HTMLButtonElement>(fixture, '#voucher_reverse_open')?.click();
		expect(page.reverseDate()).toBe('2026-03-31');
		page.reason.set('The opening balances hold it');
		await page.reverse();
		expect(calls.reverse).toHaveBeenCalledWith('jv_1', expect.objectContaining({ date: '2026-03-31' }));
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['assets'] });
	});

	it('takes the first open day when the books’ eve is shut, and says when there is none', async () => {
		const shut = (params: Record<string, string>) => ({
			error: { error: { message: 'books_eve_shut', issues: [{ code: 'books_eve_shut', params }] } },
		});
		const reverse = vi
			.fn()
			.mockReturnValueOnce(throwError(() => shut({ eve: '2026-03-31', bookOn: '2026-11-01' })))
			.mockReturnValueOnce(throwError(() => shut({ eve: '2026-03-31' })));
		const { page, notifier } = await opened({ voucher: { ...run, booksEve: '2026-03-31' }, reverse });
		page.startReversal();
		await page.reverse();
		expect(notifier.showError).toHaveBeenLastCalledWith('accounts_refused_books_eve_shut');
		expect(page.reverseDate()).toBe('2026-11-01');
		await page.reverse();
		expect(notifier.showError).toHaveBeenLastCalledWith('accounts_refused_books_eve_shut_all');
	});
});

describe('reversing a voucher (Q5)', () => {
	it('asks for a date and a reason of five letters or more, posts the opposite entry and opens it', async () => {
		const { fixture, page, calls, notifier, invalidate, navigate } = await opened();
		el<HTMLButtonElement>(fixture, '#voucher_reverse_open')?.click();
		await settle(fixture);
		const confirm = () => el<HTMLButtonElement>(fixture, '#voucher_reverse_confirm') as HTMLButtonElement;
		expect(confirm().disabled).toBe(true);
		pickDay(el(fixture, '#voucher_reverse_date'), '2026-11-30');
		await enter(fixture, el(fixture, '#voucher_reverse_reason'), 'Typo');
		expect(confirm().disabled).toBe(true);
		await enter(fixture, el(fixture, '#voucher_reverse_reason'), 'Posted to the wrong ledger');
		expect(confirm().disabled).toBe(false);
		confirm().click();
		await settle(fixture);
		const [id, write] = calls.reverse.mock.lastCall as unknown as [string, { idempotencyKey: string }];
		expect([id, write]).toEqual([
			'jv_1',
			{
				date: '2026-11-30',
				reason: 'Posted to the wrong ledger',
				idempotencyKey: expect.stringMatching(/^rev-/),
			},
		]);
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['accounts'] });
		expect(notifier.showSuccess).toHaveBeenCalledWith('accounts_reversed_as');
		expect(navigate).toHaveBeenCalledWith(['/accounts/vouchers', 'jv_2']);
		expect([page.reversing(), page.busy()]).toEqual([false, false]);
	});

	it('names the super-admin rule and a voucher problem, says when it simply failed, and closes on Cancel', async () => {
		const reverse = vi
			.fn()
			.mockReturnValueOnce(throwError(() => refusal('reverse_super_admin_only')))
			.mockReturnValueOnce(throwError(() => refusal('voucher_problem:period_locked')))
			.mockReturnValueOnce(throwError(() => refusal('quota')))
			.mockReturnValueOnce(throwError(() => new Error('down')));
		const { fixture, page, notifier } = await opened({ reverse });
		page.reversing.set(true);
		await page.reverse();
		expect(notifier.showError).toHaveBeenLastCalledWith(REFUSED.accounts_reverse_super_admin);
		await page.reverse();
		expect(notifier.showError).toHaveBeenLastCalledWith('accounts_problem_period_locked');
		await page.reverse();
		expect(notifier.showError).toHaveBeenLastCalledWith('accounts_post_failed');
		await page.reverse();
		expect(notifier.showError).toHaveBeenLastCalledWith('accounts_post_failed');
		expect([page.reversing(), page.busy()]).toEqual([true, false]);
		await settle(fixture);
		(
			[...fixture.nativeElement.querySelectorAll('button')].find((b) =>
				(b as HTMLElement).textContent?.includes('cancel'),
			) as HTMLButtonElement
		).click();
		expect(page.reversing()).toBe(false);
	});
});
