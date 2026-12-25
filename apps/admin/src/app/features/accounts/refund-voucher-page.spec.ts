import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CASH_SHORT, CASH_SHORT_SAID, refused, speak } from '@core/accounts/cash-short.testing';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { RefundByHandPopup } from './refund-by-hand-popup';
import { RefundVoucherPage } from './refund-voucher-page';

const voucher = (patch: Record<string, unknown> = {}) => ({
	id: 'rf_1',
	number: 'RF/26-27/000003',
	date: '2026-11-22',
	orderId: 'ord_1',
	orderNumber: 'ST-2611-688796',
	paymentId: 'pay_1',
	receiptNumber: 'RC/26-27/000013',
	receiptDate: '2026-11-22',
	payee: 'Priya Sharma',
	amountINR: 2_600,
	how: 'gateway',
	reference: 'RFpay1',
	reason: 'order_cancelled',
	status: 'failed',
	// What may be done now, as the server sends it with the voucher.
	actions: ['ask_gateway', 'pay_by_bank'],
	...patch,
});

function setup(
	options: {
		current?: Record<string, unknown>;
		/** B10-PROMO screens: the order's promotional gift card money given back. */
		promoBacks?: unknown[];
		fail?: string | null;
		/** The amounts a refusal names with it. */
		failParams?: object;
		permissions?: string[];
		id?: string | null;
	} = {},
) {
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const opened: unknown[] = [];
	// The promoted Pay by bank transfer popup: it reads the ledgers when given none, and closes with the voucher.
	const byHandResult = { value: Promise.resolve(voucher({ status: 'refunded' })) as Promise<unknown> };
	const starts: unknown[][] = [];
	const ledgers = [{ id: 'led_hdfc', name: 'HDFC' }];
	const issues = options.failParams && [{ code: options.fail, message: options.fail, params: options.failParams }];
	const fail = () => throwError(() => ({ error: { error: { message: options.fail, issues } } }));
	const gateway = {
		get: () => of(voucher(options.current)),
		log: () =>
			of([
				{
					at: '2026-11-22T08:35:00.000Z',
					who: null,
					role: null,
					action: 'refundVoucher.outcome',
					diffs: [],
					metadata: { how: 'gateway', status: 'failed' },
				},
			]),
		pdf: vi.fn(() => of(new Blob(['%PDF']))),
		retry: vi.fn(() => (options.fail ? fail() : of(voucher({ status: 'refunded' })))),
		byHand: vi.fn(() => of(voucher({ status: 'refunded', how: 'bank_transfer' }))),
	};
	const chart = vi.fn(() =>
		of({
			groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
			ledgers: [{ id: 'led_hdfc', name: 'HDFC', groupId: 'g_bank', active: true }],
		}),
	);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			RefundVoucherPage,
			TranslocoTestingModule.forRoot({ langs: { en: { rf_problem_refund_not_allowed: 'Refunds are off' } } }),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			{
				provide: ActivatedRoute,
				useValue: { paramMap: of(convertToParamMap(options.id === null ? {} : { id: options.id ?? 'rf_1' })) },
			},
			{ provide: RefundVouchersGateway, useValue: gateway },
			{
				provide: OrdersGateway,
				useValue: {
					detail: () =>
						of({
							order: {
								status: 'cancelled',
								lines: [{ quantity: 1 }, { quantity: 2 }],
								promoBacks: options.promoBacks,
							},
						}),
				},
			},
			{ provide: LedgerGateway, useValue: { chart } },
			{
				provide: NgbModal,
				useValue: {
					open: (t: unknown) => (
						opened.push(t),
						{
							componentInstance: {
								start: async (...args: unknown[]) => (starts.push(args), ledgers),
							},
							result: byHandResult.value,
						}
					),
				},
			},
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? ['refund.action']) } },
		],
	});
	const fixture = TestBed.createComponent(RefundVoucherPage);
	return { fixture, page: fixture.componentInstance, gateway, chart, notifier, opened, starts, byHandResult };
}

describe('a refund voucher’s page (C2)', () => {
	it('loads the voucher, its order’s pieces and its log, and offers Try again only while it hasn’t gone back', async () => {
		const { fixture, page } = setup();
		expect([page.actions().length > 0, page.pieces(), page.history()]).toEqual([false, 0, []]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.voucher.data()).toBeTruthy());
		await vi.waitFor(() => expect(page.pieces()).toBe(3));
		await vi.waitFor(() => expect(page.history()).toHaveLength(1));
		expect(page.actions().length > 0).toBe(true);
		expect([page.day('2026-11-22'), page.inr(2600)]).toEqual(['22 Nov 2026', '₹2,600.00']);
		for (const options of [{ current: { status: 'refunded', actions: [] } }, { permissions: [] }]) {
			const other = setup(options);
			other.fixture.detectChanges();
			await vi.waitFor(() => expect(other.page.voucher.data()).toBeTruthy());
			expect(other.page.actions().length > 0).toBe(false);
		}
		expect(setup({ id: null }).page.id()).toBe('');
	});

	it('names the resume button by what it does: send it, try again after a refusal, or ask the gateway', async () => {
		for (const [current, words] of [
			[{ status: 'requested', actions: ['send'] }, 'rf_send_now'],
			[{ status: 'failed' }, 'rf_try_again'],
			[{ status: 'requested' }, 'rf_ask_gateway_again'],
		] as const) {
			const { fixture, page } = setup({ current });
			fixture.detectChanges();
			await vi.waitFor(() => expect(page.voucher.data()).toBeTruthy());
			expect(page.resumeWords()).toBe(words);
		}
	});

	it('says why a send stopped in words it has, else the code as the server gave it', () => {
		const { page } = setup();
		const words = {
			translate: (key: string) => (key === 'rf_problem_refund_not_allowed' ? 'Refunds are off' : key),
		};
		Object.assign(page, { transloco: words });
		expect(page.stoppedWords('refund_not_allowed')).toBe('Refunds are off');
		expect(page.stoppedWords('refund_unheard_of')).toBe('refund_unheard_of');
		expect(page.stoppedWords('gateway_timeout')).toBe('gateway_timeout');
	});

	it('prints, tries the gateway again, and pays by bank transfer from a cash or bank ledger', async () => {
		Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
		vi.spyOn(window, 'open').mockReturnValue(null);
		const { page, gateway, notifier, opened, starts, byHandResult } = setup();
		await page.print();
		expect(gateway.pdf).toHaveBeenCalledWith('rf_1');
		await page.retry();
		expect(notifier.showSuccess).toHaveBeenCalledWith(expect.stringContaining('rf_retried'));
		await page.openByHand();
		expect(notifier.showSuccess).toHaveBeenLastCalledWith(expect.stringContaining('rf_paid_by_hand'));
		// The second time the ledgers read the first time go with it; closed without paying, nothing is said.
		byHandResult.value = Promise.reject(new Error('dismissed'));
		await page.openByHand();
		expect(opened).toEqual([RefundByHandPopup, RefundByHandPopup]);
		expect(starts).toEqual([
			['rf_1', []],
			['rf_1', [{ id: 'led_hdfc', name: 'HDFC' }]],
		]);
		expect(notifier.showSuccess).toHaveBeenCalledTimes(2);
	});

	it('shows the gateway’s answer and what is still due while it is refused (B7-RF3)', async () => {
		const { fixture, page } = setup({ current: { refusal: 'Invalid reference number', amountINR: 3_250 } });
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.voucher.data()).toBeTruthy());
		fixture.detectChanges();
		const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
		expect(text).toContain('rf_gateway_answer');
		expect(text).toContain('rf_gateway_refused');
		expect(page.receiptChange({ status: 'failed', amountINR: 3_250, markupINR: 0 })).toContain(
			'rf_changed_still_due',
		);
		expect(page.receiptChange({ status: 'refunded', amountINR: 3_250, markupINR: 0 })).toContain(
			'rf_changed_refunded',
		);
		expect(page.receiptChange({ status: 'kept', amountINR: 3_250, markupINR: 0 })).toContain('rf_changed_not_yet');
	});

	it('says why a retry was refused, in words when it knows the refusal', async () => {
		for (const [fail, shown] of [
			['refund_voucher_already_refunded', 'rf_problem_refund_voucher_already_refunded'],
			['Gateway down', 'Gateway down'],
		]) {
			const { page, notifier } = setup({ fail });
			await page.retry();
			expect(notifier.showError).toHaveBeenCalledWith(expect.stringContaining(shown));
			expect(page.busy()).toBe(false);
		}
	});
});

describe("a refund voucher's promotional gift card money (B10-PROMO screens)", () => {
	const back = (over: Record<string, unknown> = {}) => ({
		last4: 'PHMQ',
		amountINR: 1_000,
		until: '2027-03-31',
		ended: false,
		undoneAt: null,
		reason: 'order_cancelled',
		on: '2026-11-22',
		...over,
	});

	it("names what went back to the card in the same cancel, or was not given back, and a gift card refund's promotional balance", async () => {
		const { fixture, page } = setup({
			current: {
				status: 'refunded',
				how: 'gift_card',
				giftCardLots: [
					{
						cardId: 'gc_1',
						last4: 'AB12',
						paidINR: 500,
						backINR: 500,
						until: '2027-06-30',
						why: { rule: 'once' },
					},
					{
						cardId: 'gc_2',
						last4: 'CZQP',
						paidINR: 250,
						backINR: 250,
						until: '2027-01-10',
						why: { rule: 'promotional' },
					},
				],
			},
			promoBacks: [
				back(),
				back({ last4: 'OLDX', amountINR: 300, ended: true }),
				back({ undoneAt: '2026-11-23T00:00:00.000Z' }),
				back({ reason: 'credit_note' }),
				back({ on: '2026-11-21' }),
			],
		});
		expect(page.promoLines()).toEqual({ how: [], changed: [] });
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.promoLines().changed).toHaveLength(2));
		expect(page.promoLines()).toEqual({
			how: ['en.rf_res_gift_card_promo'],
			changed: [
				{ ended: false, text: 'en.rf_res_gift_card_promo' },
				{ ended: true, text: 'en.rf_res_gift_card_kept' },
			],
		});
		fixture.detectChanges();
		expect((fixture.nativeElement as HTMLElement).textContent).toContain('rf_res_gift_card_kept');
	});

	it('names none for a voucher of another kind of refund', async () => {
		const { fixture, page } = setup({ current: { reason: 'paid_after_cancel' }, promoBacks: [back()] });
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.voucher.data()).toBeTruthy());
		await vi.waitFor(() => expect(page.order.data()).toBeTruthy());
		expect(page.promoLines()).toEqual({ how: [], changed: [] });
	});
});

describe('a refund refused because the cash box is short', () => {
	afterEach(() => setDateLanguage('en'));

	it.each(CASH_SHORT_SAID)('names the box, the day and the amount (%s)', async (lang, said) => {
		const { page, gateway, notifier } = setup();
		const words = speak(lang);
		gateway.retry.mockReturnValueOnce(throwError(() => CASH_SHORT));
		await page.retry();
		expect(notifier.showError).toHaveBeenLastCalledWith(expect.stringContaining(said));
		// Another refusal reads as before.
		gateway.retry.mockReturnValueOnce(throwError(() => refused('refund_needs_cash_or_bank')));
		await page.retry();
		expect(notifier.showError).toHaveBeenLastCalledWith(words['rf_problem_refund_needs_cash_or_bank']);
		// Why an earlier send stopped keeps its code alone, so it is said without the three; never as a bare code.
		expect(page.stoppedWords('cash_box_below_zero')).toBe(words['rf_problem_cash_box_below_zero']);
	});
});
