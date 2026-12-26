import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { refusedScreen, refusedStep, said } from '@core/accounts/refused-screen.testing';
import { SelfInvoicesGateway } from '@core/accounts/self-invoices.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { ErrorService } from '@data-access/services/error.service';

import { PaymentVoucherPage } from './payment-voucher-page';
import { PaymentVouchersListPage } from './payment-vouchers-list';
import { SelfInvoiceFormPage } from './self-invoice-form';
import { SelfInvoicePage } from './self-invoice-page';

/** A refused step on a self-invoice or a payment voucher says why, in the page's language. */
describe.each(['en', 'bn'] as const)('a refused step on a self-invoice, in %s', (lang) => {
	/** What the reason pop-up was opened with: its step is what is refused. */
	let ask: { act: (reason: string) => Promise<unknown> } | null = null;
	const modals = {
		open: () => ({ componentInstance: { start: (given: typeof ask) => (ask = given) }, result: Promise.reject() }),
	};
	const screen = <T>(type: Type<T>, code: string, params: Record<string, string | number> = {}, answers = {}) =>
		refusedScreen(type, lang, refusedStep(code, params), {
			gateways: [[SelfInvoicesGateway, answers], [LedgerGateway], [LocationsGateway]],
			providers: [{ provide: NgbModal, useValue: modals }],
		});
	const invoice = { id: 'si_1', number: 'SI/26-27/000004', version: 1 } as never;
	const reason = () => ask?.act('Entered twice');

	it.each([
		['overpayment', { leftINR: 1500 }, 'si_problem_overpayment', { left: '₹1,500' }],
		['self_invoice_not_found', {}, 'si_problem_self_invoice_not_found', {}],
		['self_invoice_cancelled', {}, 'si_problem_self_invoice_cancelled', {}],
		['tds_unavailable', {}, 'pur_problem_part_not_set_up', {}],
		['cash_limit_unavailable', {}, 'pur_problem_part_not_set_up', {}],
		['voucher_problem:period_locked', {}, 'accounts_problem_period_locked', {}],
		['voucher_problem:role_not_mapped:rent', {}, 'books_role_not_mapped', { role: 'rent' }],
	] as const)('the files kept with it, and its payment: %s', async (code, params, key, values) => {
		const { page, notices } = screen(SelfInvoicePage, code, params);
		await page.keepFiles(invoice, []);
		await page.pay(invoice);
		expect(notices).toEqual([said(lang, key, values), said(lang, key, values)]);
		expect(notices[0]).not.toBe(key);
	});

	it('cancelling one, and cancelling a payment voucher', async () => {
		await screen(SelfInvoicePage, 'only_super_admin').page.cancel(invoice);
		await expect(reason()).rejects.toMatchObject({
			error: { message: said(lang, 'si_problem_only_super_admin') },
		});
		for (const code of [
			'payment_voucher_advance_used',
			'payment_voucher_changed',
			'payment_voucher_not_found',
			'expense_bill_changed',
			'expense_bill_not_found',
		]) {
			await screen(PaymentVoucherPage, code).page.cancel(invoice);
			const key = `${code.startsWith('expense') ? 'eb' : 'si'}_problem_${code}`;
			await expect(reason()).rejects.toMatchObject({ error: { message: said(lang, key) } });
			expect(said(lang, key)).not.toBe(key);
		}
	});

	it('a voucher’s print, from its page and from the list', async () => {
		const page = screen(PaymentVoucherPage, 'payment_voucher_not_found');
		await page.page.print();
		const list = screen(PaymentVouchersListPage, 'payment_voucher_not_found');
		await list.page.print({ id: 'pv_1' } as never);
		expect([...page.notices, ...list.notices]).toEqual(
			Array(2).fill(said(lang, 'si_problem_payment_voucher_not_found')),
		);
	});

	it('a draft saved and issued', async () => {
		for (const [code, key] of [
			['location_needed', 'location_problem_location_needed'],
			['location_out_of_scope', 'location_problem_location_out_of_scope'],
			['supplier_not_found', 'pur_problem_supplier_not_found'],
			['not_on_reverse_charge_list', 'si_problem_not_on_reverse_charge_list'],
		] as const) {
			const { page, notices } = screen(SelfInvoiceFormPage, code);
			await page.save();
			expect(notices).toEqual([said(lang, key)]);
		}
		// Another of the same month was issued meanwhile: the reason pop-up opens, and says a refusal of its own step.
		const saved = { id: 'si_1', version: 1, forMonth: '2026-11', supplierName: 'Bose', rule: { name: 'Rent' } };
		const { page, notices } = screen(
			SelfInvoiceFormPage,
			'self_invoice_same_month',
			{ number: 'SI/26-27/000004', month: '2026-11' },
			{ save: () => of(saved) },
		);
		await page.issue();
		expect(notices).toEqual([]);
		await expect(reason()).rejects.toMatchObject({
			error: { message: said(lang, 'si_problem_self_invoice_same_month', { number: 'SI/26-27/000004' }) },
		});
	});

	it('is said by the general notice for the calls to these pages', () => {
		TestBed.resetTestingModule();
		const transloco = {
			translate: (key: string, params?: Record<string, unknown>) => said(lang, key, params),
			getActiveLang: () => lang,
		};
		TestBed.configureTestingModule({ providers: [{ provide: TranslocoService, useValue: transloco }] });
		const notice = (path: string, code: string) =>
			TestBed.inject(ErrorService).getClientErrorMessage({
				...refusedStep(code),
				url: `/api/v1/admin/accounts/${path}`,
			} as never);
		expect(notice('self-invoices/form?receivedOn=2026-11-01', 'self_invoice_needs_a_gstin')).toBe(
			said(lang, 'si_problem_self_invoice_needs_a_gstin'),
		);
		expect(notice('payment-vouchers/pv_9', 'payment_voucher_not_found')).toBe(
			said(lang, 'si_problem_payment_voucher_not_found'),
		);
	});
});
