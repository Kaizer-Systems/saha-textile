import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DocumentLocksGateway } from '@core/accounts/document-locks.gateway';
import { InvoicesGateway } from '@core/accounts/invoices.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { ORDER_REFUSALS, refusedOrder } from '@core/orders/order-refusals.testing';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CreditNotePage } from './credit-note-page';
import { InvoiceViewPage } from './invoice-view';
import { RefundByHandPopup } from './refund-by-hand-popup';
import { RefundUndoPopup } from './refund-undo-popup';
import { RefundVoucherPage } from './refund-voucher-page';
import { ReturnPage } from './return-page';

import type { CreditNote, CreditNoteView } from '@saha-textile/contracts';

/** A refused step on an order's return, credit note, refund or tax invoice says why in the page's language. */

const notifier = { showSuccess: vi.fn(), showError: vi.fn() };

/** The page in one of the admin's languages, its words read from the shipped files; every step it asks for is refused. */
function screen<T>(type: Type<T>, lang: 'en' | 'bn', refusal: unknown): T {
	const step = () => throwError(() => refusal);
	const translate = (key: string, params: Record<string, unknown> = {}) =>
		(ORDER_REFUSALS[lang][key] ?? key).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) => String(params[name]));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient()),
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'one' })) } },
			{ provide: Router, useValue: {} },
			{ provide: NgbModal, useValue: {} },
			{ provide: NgbActiveModal, useValue: {} },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal<string[]>([]) } },
			{ provide: DocumentLocksGateway, useValue: {} },
			{ provide: LedgerGateway, useValue: {} },
			{ provide: LocationsGateway, useValue: {} },
			{ provide: OrdersGateway, useValue: {} },
			{ provide: InvoicesGateway, useValue: { pdf: step } },
			{ provide: RefundVouchersGateway, useValue: { retry: step, byHand: step, setOff: step } },
			{ provide: ReturnsGateway, useValue: { step, saveDraft: step, undoRefund: step, refundSplit: step } },
			{ provide: TranslocoService, useValue: { translate, getActiveLang: () => lang, langChanges$: of(lang) } },
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '', providers: [] } });
	return TestBed.createComponent(type).componentInstance;
}

const note = { id: 'cn_1', orderId: 'ord_1', version: 0 } as CreditNote;

beforeEach(() => vi.clearAllMocks());

describe.each(['en', 'bn'] as const)('a refused step on an order’s papers, in %s', (lang) => {
	const its = ORDER_REFUSALS[lang];
	const naming = (key: string, sku: string) => its[key]?.replace('{{sku}}', sku);

	it.each([
		['return_not_found', 'ret_problem_return_not_found'],
		['return_changed', 'ret_problem_return_changed'],
		['return_withdraw_after_receipt', 'ret_problem_return_withdraw_after_receipt'],
	])('the return page: %s', async (code, key) => {
		await screen(ReturnPage, lang, refusedOrder(code)).step('received');
		expect(notifier.showError.mock.calls).toEqual([[its[key]]]);
	});

	it.each([
		['credit_note_not_found', {}, its['ret_problem_credit_note_not_found']],
		['refund_customer_account_business_only', {}, its['ret_problem_refund_customer_account_business_only']],
		['variant_missing:COT-1', { sku: 'COT-1' }, naming('ord_problem_variant_missing', 'COT-1')],
		['order_line_missing:BAN-3', { sku: 'BAN-3' }, naming('ord_problem_order_line_missing', 'BAN-3')],
		['credit_note_pieces_gone:BAN-3', {}, naming('ret_problem_credit_note_pieces_gone', 'BAN-3')],
		['credit_note_refund_undo_refused:gift_card_spent', {}, its['cn_undo_problem_gift_card_spent']],
		['credit_note_refund_gateway_unavailable', {}, its['ret_problem_credit_note_refund_gateway_unavailable']],
	])('the credit note page: %s', async (code, params, said) => {
		const refusal = refusedOrder(code, params as Record<string, string>, code);
		await screen(CreditNotePage, lang, refusal).save(note);
		// What its Refund pop-up reads before it opens is refused the same way.
		await screen(CreditNotePage, lang, refusal).openRefund({} as never, note);
		expect(notifier.showError.mock.calls).toEqual([[said], [said]]);
	});

	it.each([
		['payment_not_found', 'undo_problem_payment_not_found'],
		['refund_voucher_not_found', 'rf_problem_refund_voucher_not_found'],
		['refund_voucher_changed', 'rf_problem_refund_voucher_changed'],
	])('a refund voucher, tried again or paid by hand: %s', async (code, key) => {
		await screen(RefundVoucherPage, lang, refusedOrder(code)).retry();
		await screen(RefundByHandPopup, lang, refusedOrder(code)).confirm();
		expect(notifier.showError.mock.calls).toEqual([[its[key]], [its[key]]]);
	});

	it.each([
		['credit_note_refund_undo_refused:wallet_short', its['cn_undo_problem_wallet_short']],
		['credit_note_refund_needs_cash_or_bank', its['cn_undo_problem_credit_note_refund_needs_cash_or_bank']],
		['credit_note_changed', its['ret_problem_credit_note_changed']],
		['voucher_problem:period_locked', its['accounts_problem_period_locked']],
	])('Reverse this refund: %s', async (code, said) => {
		const popup = screen(RefundUndoPopup, lang, refusedOrder(code, {}, code));
		popup.note.set({ id: 'cn_1' } as CreditNoteView);
		popup.how.set('never_left');
		popup.checks.set({ offered: ['never_left'] } as never);
		popup.reason.set('Sent to the wrong account');
		await popup.confirm();
		expect(popup.problem()).toBe(said);
	});

	it('a tax invoice’s page: the invoice isn’t on the order it was asked for', async () => {
		const page = screen(InvoiceViewPage, lang, refusedOrder('invoice_not_found'));
		Object.assign(page, { invoice: { data: () => ({ id: 'ti_1', orderId: 'ord_1', number: 'TI/1' }) } });
		await page.print('original', false);
		expect(notifier.showError.mock.calls).toEqual([[its['ord_problem_invoice_not_found']]]);
	});
});
