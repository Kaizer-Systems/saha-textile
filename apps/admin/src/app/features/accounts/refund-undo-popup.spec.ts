// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { runtimeConfig } from '@core/config/runtime-config';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';

import { RefundUndoPopup } from './refund-undo-popup';

import type { CreditNoteView, DateBoundsQuery, DateBoundsView, Ledger } from '@saha-textile/contracts';

/** B7-ED5 (brief "Refunds, fees and draft entries", round 7): Reverse this refund, as drawn on CN/25-26/000002. */

const note = (patch: Record<string, unknown> = {}) =>
	({
		id: 'cn_2',
		number: 'CN/25-26/000002',
		status: 'issued',
		date: '2025-06-17',
		orderNumber: 'ST-2506-493414',
		buyer: { name: 'Anjali Sharma' },
		lines: [{ lineId: 'l1', quantity: 1 }],
		cgstINR: 59.53,
		sgstINR: 59.53,
		igstINR: 0,
		totalINR: 2_500,
		refundableINR: 0,
		refundedINR: 2_500,
		refund: {
			status: 'paid',
			paidAt: '2025-06-18T05:30:00.000Z',
			method: 'bank_transfer',
			reference: 'REF-CN2',
			voucherId: 'jv_62',
		},
		...patch,
	}) as unknown as CreditNoteView;
const checks = (patch: Record<string, unknown> = {}) => ({
	on: '2026-12-22',
	paid: true,
	debitNote: false,
	bankMatched: false,
	cashSheetClosed: false,
	ways: ['bank_transfer'],
	walletShortINR: 0,
	giftCard: false,
	setOff: false,
	booksOpen: true,
	offered: ['never_left', 'came_back'],
	entries: ['JV/25-26/000062'],
	amountINR: 2_500,
	...patch,
});
/** The money came back on or after the refund, up to today (22 December 2026 in India). */
const limits = ({ field }: DateBoundsQuery): DateBoundsView => ({
	field,
	meaning: 'event',
	grain: 'day',
	first: { on: '2026-12-01', why: 'before_event', event: 'refund' },
	last: { on: '2026-12-22', why: 'after_today' },
	shut: [],
	posts: [],
	asOf: '2026-12-22T05:00:00.000Z',
	today: '2026-12-22',
	horizonMonths: 12,
	staffBackDays: null,
	opensOn: '2026-12-22',
});
/** The API's own refusal of a day, however it was sent. */
const AFTER_TODAY = {
	error: {
		error: {
			code: 'BAD_REQUEST',
			message: 'Validation failed',
			issues: [
				{
					path: 'on',
					code: 'date_after_today',
					message: 'said in English by the API',
					params: {
						field: 'refundUndo.cameBackOn',
						sent: '2026-12-23',
						boundary: '2026-12-22',
						first: '2026-12-01',
						last: '2026-12-22',
					},
				},
			],
		},
	},
};
const HDFC = { id: 'led_hdfc', name: 'HDFC current' } as Ledger;
const CASH = { id: 'led_cash', name: 'Cash' } as Ledger;

function mount(gateway: Record<string, unknown>) {
	const active = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			RefundUndoPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: shippedWords('en', /^(cn_undo_problem|date)_/) },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: ReturnsGateway, useValue: gateway },
			{ provide: DateRulesGateway, useValue: { bounds: (query: DateBoundsQuery) => of(limits(query)) } },
			{ provide: NgbActiveModal, useValue: active },
		],
	});
	const fixture = TestBed.createComponent(RefundUndoPopup);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, active };
}

describe('Reverse this refund (B7-ED5)', () => {
	it('checks it for the day, says what it changes as drawn, and reverses it with the reason', async () => {
		const gateway = {
			refundUndoChecks: vi.fn(() => of(checks())),
			undoRefund: vi.fn(() => of(note({ refund: { status: 'due' } }))),
		};
		const { fixture, page, active } = mount(gateway);
		await page.start(note(), 'HDFC current', [HDFC]);
		fixture.detectChanges();
		// The refund's own ledger not known: Into waits to be picked, never quietly on the first ledger.
		expect(page.into()).toBeNull();
		const text = fixture.nativeElement.textContent as string;
		for (const word of [
			'cn_undo_title',
			'cn_undo_info_from',
			'cn_undo_check_bank',
			'tr_undo_check_books',
			'cn_undo_check_debit',
			'cn_undo_never_left',
			'cn_undo_came_back',
			'cn_why_logged',
			'cn_undo_refund',
			'cn_undo_books',
			'cn_effect_order_due',
			'cn_effect_customer_due',
			'cn_undo_stock_tax_one',
			'cn_undo_log',
			'cn_undo_keep',
			'cn_undo_reverse',
		])
			expect(text).toContain(word);
		expect([page.way(), page.entries(), page.taxShown(), page.onePiece()]).toEqual([
			'cn_way_bank_transfer',
			'JV/25-26/000062',
			'₹119.06',
			true,
		]);
		expect(page.monthShown()).toMatch(/2025$/);
		const confirm = () => fixture.nativeElement.querySelector('#cn_reverse_confirm') as HTMLButtonElement;
		expect(confirm().disabled).toBe(true);
		page.reason.set('REF-CN2 was typed here by mistake; that transfer was for another refund.');
		fixture.detectChanges();
		confirm().click();
		await fixture.whenStable();
		expect(gateway.undoRefund).toHaveBeenCalledWith('cn_2', {
			how: 'never_left',
			on: null,
			ledgerId: null,
			reference: '',
			reason: 'REF-CN2 was typed here by mistake; that transfer was for another refund.',
		});
		expect(active.close).toHaveBeenCalled();
	});

	it('counts what the note gave back until the checks have their own figure, and nothing before a note', async () => {
		const down = { refundUndoChecks: vi.fn(() => throwError(() => new Error('down'))), undoRefund: vi.fn() };
		const { page } = mount(down);
		expect(page.movedINR()).toBe(0);
		await page.start(note({ refundedINR: 2_100 }), '', [CASH]).catch(() => undefined);
		expect(page.movedINR()).toBe(2_100);
		const read = mount({ refundUndoChecks: vi.fn(() => of(checks({ amountINR: 1_900 }))), undoRefund: vi.fn() });
		await read.page.start(note({ refundedINR: 2_100 }), '', [CASH]);
		expect(read.page.movedINR()).toBe(1_900);
	});

	it('"The buyer returned the money" asks the day on the calendar, the ledger and the UTR', async () => {
		const gateway = { refundUndoChecks: vi.fn(() => of(checks())), undoRefund: vi.fn(() => of(note())) };
		const { fixture, page } = mount(gateway);
		// Round 10: Into opens on the ledger the refund was paid from (HDFC current), not the first in the list (Cash).
		await page.start(note({ lines: [{ quantity: 2 }] }), '', [CASH, HDFC], 'led_hdfc');
		expect(page.into()).toBe('led_hdfc');
		fixture.detectChanges();
		(fixture.nativeElement.querySelector('#cn_undo_came_back') as HTMLInputElement).dispatchEvent(
			new Event('change'),
		);
		await fixture.whenStable();
		fixture.detectChanges();
		expect(page.how()).toBe('came_back');
		// The box starts on today by the API's clock, and the checks are read for that day; then the day it came is picked.
		expect([page.cameOn(), gateway.refundUndoChecks.mock.lastCall]).toEqual(['2026-12-22', ['cn_2', '2026-12-22']]);
		fixture.nativeElement.querySelector('#cn_undo_on').click();
		fixture.detectChanges();
		// The calendar opens over the whole page, outside the pop-up.
		const day = [...document.querySelectorAll('.ngb-dp-day')].find((cell) =>
			cell.getAttribute('aria-label')?.startsWith('Sun, 20 Dec 2026'),
		) as HTMLElement;
		(day.querySelector('.custom-day') as HTMLElement).click();
		await fixture.whenStable();
		expect(gateway.refundUndoChecks).toHaveBeenLastCalledWith('cn_2', '2026-12-20');
		page.reference.set(' N352261234567890 ');
		page.reason.set('The buyer’s bank sent the transfer back: account closed.');
		fixture.detectChanges();
		const text = fixture.nativeElement.textContent as string;
		for (const word of [
			'cn_undo_info',
			'cn_undo_came_on',
			'cn_undo_into',
			'cn_undo_reference',
			'cn_undo_books_back',
			'cn_undo_stock_tax',
			'cn_undo_log_back',
			'cn_undo_record_back',
		])
			expect(text).toContain(word);
		expect(page.intoName()).toBe('HDFC current');
		await page.confirm();
		expect(gateway.undoRefund).toHaveBeenCalledWith('cn_2', {
			how: 'came_back',
			on: '2026-12-20',
			ledgerId: 'led_hdfc',
			reference: 'N352261234567890',
			reason: 'The buyer’s bank sent the transfer back: account closed.',
		});
		page.into.set(null);
		expect(page.ready()).toBe(false);
		(fixture.nativeElement.querySelector('#cn_undo_never_left') as HTMLInputElement).dispatchEvent(
			new Event('change'),
		);
		await fixture.whenStable();
		expect(page.how()).toBe('never_left');
	});

	it('greys what isn’t offered, picks what is, shows each refusal red and words what the server refused', async () => {
		const gateway = {
			refundUndoChecks: vi.fn(() =>
				of(
					checks({
						bankMatched: true,
						cashSheetClosed: true,
						walletShortINR: 420,
						giftCard: true,
						giftCardSpent: true,
						booksOpen: false,
						debitNote: true,
						offered: ['came_back'],
						entries: [],
					}),
				),
			),
			undoRefund: vi
				.fn()
				.mockReturnValueOnce(
					throwError(() => ({ error: { message: 'credit_note_refund_undo_refused:bank_matched' } })),
				)
				.mockReturnValueOnce(throwError(() => AFTER_TODAY))
				.mockReturnValueOnce(throwError(() => new Error('down'))),
		};
		const { fixture, page } = mount(gateway);
		await page.start(note({ refund: { status: 'paid', method: null, reference: null, paidAt: null } }), '', []);
		fixture.detectChanges();
		expect([page.how(), page.into(), page.entries(), page.way()]).toEqual([
			'came_back',
			null,
			'—',
			'cn_way_bank_transfer',
		]);
		expect((fixture.nativeElement.querySelector('#cn_undo_never_left') as HTMLInputElement).disabled).toBe(true);
		const text = fixture.nativeElement.textContent as string;
		for (const word of [
			'cn_undo_check_cash',
			'cn_undo_check_wallet',
			'cn_undo_wallet_short',
			'cn_undo_check_gift',
			'cn_undo_gift_spent',
		])
			expect(text).toContain(word);
		expect(fixture.nativeElement.querySelectorAll('.status-danger').length).toBe(6);
		page.into.set('led_hdfc');
		page.reason.set('A good reason');
		await page.confirm();
		expect(page.problem()).toBe(
			'A bank statement line shows it left, so it did go out: record the money coming back instead.',
		);
		await page.confirm();
		expect(page.problem()).toBe(
			'Date it came back 23 Dec 2026 is after today. Choose a day from 1 Dec 2026 to 22 Dec 2026.',
		);
		await page.confirm();
		expect(page.problem()).toBe('cn_undo_failed');
		// A set-off row in place of the gift card's; nothing offered keeps the answer picked.
		gateway.refundUndoChecks.mockReturnValue(of(checks({ setOff: true, offered: [] })));
		await page.check();
		fixture.detectChanges();
		expect(fixture.nativeElement.textContent).toContain('cn_undo_check_set_off');
		expect(fixture.nativeElement.textContent).toContain('cn_undo_not_here');
		expect(page.how()).toBe('came_back');
	});

	it('leaves the box of another location out, and says who records money that went back into it (R4-18)', async () => {
		const gateway = { refundUndoChecks: vi.fn(() => of(checks())), undoRefund: vi.fn() };
		const { fixture, page } = mount(gateway);
		const shown = () => fixture.nativeElement.querySelector('#cn_undo_box_elsewhere') as HTMLElement | null;
		await page.start(note({}), 'Till at Baranagar', [HDFC], 'led_till', null, true);
		page.how.set('came_back');
		fixture.detectChanges();
		// Into is picked, never filled in with another ledger than the refund's own.
		expect([page.into(), page.fromElsewhere()]).toEqual([null, true]);
		expect(shown()?.textContent).toContain('cn_undo_box_elsewhere');
		page.how.set('never_left');
		fixture.detectChanges();
		expect(shown()).toBeNull();
		// No ledger left at all: the sentence for a person with no cash box of their own, or none in the books.
		for (const [why, words] of [
			['none_here', 'cash_problem_cash_box_none_here'],
			['none', 'rf_ledgers_none'],
		] as const) {
			await page.start(note({}), 'HDFC', [], null, why);
			page.how.set('came_back');
			fixture.detectChanges();
			expect(fixture.nativeElement.textContent).toContain(words);
			expect(shown()).toBeNull();
		}
	});

	it('says "piece" for a one-piece note with a delivery charge share line: that line is not a piece (round 10)', async () => {
		const gateway = { refundUndoChecks: vi.fn(() => of(checks())), undoRefund: vi.fn() };
		const { fixture, page } = mount(gateway);
		await page.start(
			note({
				lines: [
					{ lineId: 'l1', quantity: 1 },
					{ lineId: 'l2', quantity: 1, delivery: true },
				],
			}),
			'Cash',
			[CASH, HDFC],
			'led_cash',
		);
		fixture.detectChanges();
		expect([page.onePiece(), page.into()]).toEqual([true, 'led_cash']);
		expect(fixture.nativeElement.textContent).toContain('cn_undo_stock_tax_one');
		await page.start(
			note({
				lines: [
					{ lineId: 'l1', quantity: 2 },
					{ lineId: 'l2', quantity: 1, delivery: true },
				],
			}),
			'',
			[CASH],
		);
		expect(page.onePiece()).toBe(false);
	});

	it('says of a commercial credit note that it lowered no GST (date rules, QG)', async () => {
		const gateway = { refundUndoChecks: vi.fn(() => of(checks())), undoRefund: vi.fn() };
		const { page } = mount(gateway);
		expect(page.stockTaxKey()).toBe('cn_undo_stock_tax');
		await page.start(note({ commercial: true }), '', [CASH]);
		expect(page.stockTaxKey()).toBe('cn_undo_stock_tax_one_commercial');
	});

	it('does nothing before it knows the note', async () => {
		const gateway = { refundUndoChecks: vi.fn(), undoRefund: vi.fn() };
		const { page } = mount(gateway);
		await page.check();
		await page.confirm();
		expect([page.taxShown(), page.monthShown(), page.onePiece(), page.way()]).toEqual([
			'',
			'',
			false,
			'cn_way_bank_transfer',
		]);
		expect(gateway.refundUndoChecks).not.toHaveBeenCalled();
	});
});

describe('the returns gateway for B7-ED5', () => {
	it('reads the checks for a day and reverses a refund', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(ReturnsGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/accounts/credit-notes`;
		gateway.refundUndoChecks('cn_2', '2026-12-22').subscribe();
		http.expectOne(
			(req) => req.method === 'GET' && req.urlWithParams === `${api}/cn_2/refund-undo?on=2026-12-22`,
		).flush({});
		gateway.undoRefund('cn_2', {} as never).subscribe();
		http.expectOne((req) => req.method === 'POST' && req.url === `${api}/cn_2/refund-undo`).flush({});
		http.verify();
	});
});
