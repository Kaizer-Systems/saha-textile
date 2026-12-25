import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { SupplierPage, statementLink } from './supplier-page';

const actions = vi.hoisted(() => ({
	exportSupplierStatement: vi.fn(),
	recordSupplierPayment: vi.fn(async () => undefined),
}));
vi.mock('../shared/supplier-actions', () => actions);

/** The supplier page (s03), with self-invoices and their vouchers on the statement (accounts brief D). */

const row = (kind: string) => ({ kind, documentId: 'doc_1' }) as never;
const summary = (taxType: string) => ({
	supplier: { id: 'sup_1', paymentTermsDays: taxType === 'none' ? 0 : 30, taxType },
	statement: [
		{ kind: 'bill', documentId: 'pe_1' },
		{ kind: 'payment', documentId: 'pe_1' },
		{ kind: 'payment_reversed', documentId: 'pe_1' },
		{ kind: 'self_invoice', documentId: 'si_1' },
	],
});

function setup(options: { id?: string | null; taxType?: string; permissions?: string[] } = {}) {
	const router = { navigate: vi.fn() };
	const gateway = {
		supplierSummary: vi.fn(() => of(summary(options.taxType ?? 'intra_state'))),
		entries: vi.fn(() => of({ items: [], total: 0 })),
		returns: vi.fn(() => of({ items: [], total: 0 })),
		supplierActivity: vi.fn(() => of([])),
	};
	// Revision 10, H3: the supplier's advances held and prepaid recharges.
	const bills = {
		list: vi.fn(() => of({ items: [], total: 0 })),
		prepayments: vi.fn(() =>
			of({ advanceHeldINR: 0, prepaidINR: 3_250, used: ['u1', 'u2', 'u3', 'u4'].map((id) => ({ id })) }),
		),
		undoUse: vi.fn((_supplier: string, _use: string, _write: unknown) => of({})),
	};
	const modals = { open: vi.fn((): unknown => undefined) };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [SupplierPage, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			provideTanStackQuery(new QueryClient()),
			{
				provide: ActivatedRoute,
				useValue: { snapshot: { paramMap: convertToParamMap(options.id === null ? {} : { id: 'sup_1' }) } },
			},
			{ provide: Router, useValue: router },
			{ provide: PurchasingGateway, useValue: gateway },
			{ provide: ExpenseBillsGateway, useValue: bills },
			{ provide: StockGateway, useValue: { settings: () => of({ unpaidAlertDays: 120 }) } },
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['setting.index', 'purchase_return.index']) },
			},
		],
	});
	TestBed.overrideComponent(SupplierPage, { set: { template: '' } });
	const fixture = TestBed.createComponent(SupplierPage);
	return { fixture, page: fixture.componentInstance, router, gateway, bills, modals, notifier };
}

describe('the supplier page', () => {
	it('links every statement row to its document, self-invoices and their vouchers included', () => {
		expect(statementLink(row('self_invoice'), 'sup_1')).toEqual(['/accounts/self-invoices', 'doc_1']);
		expect(statementLink(row('self_invoice_cancelled'), 'sup_1')).toEqual(['/accounts/self-invoices', 'doc_1']);
		expect(statementLink(row('self_invoice_payment'), 'sup_1')).toEqual(['/accounts/payment-vouchers', 'doc_1']);
		expect(statementLink(row('self_invoice_payment_cancelled'), 'sup_1')).toEqual([
			'/accounts/payment-vouchers',
			'doc_1',
		]);
		for (const kind of ['bill', 'payment', 'payment_reversed'])
			expect(statementLink(row(kind), 'sup_1')).toEqual(['/purchase-entries', 'doc_1']);
		for (const kind of [
			'debit_note',
			'debit_note_cancelled',
			'credit_note',
			'refund_received',
			'claim_written_off',
		])
			expect(statementLink(row(kind), 'sup_1')).toEqual(['/purchase-returns', 'doc_1']);
		expect(statementLink(row('something_else'), 'sup_1')).toBeNull();
	});

	it('reads the supplier, its terms and tax, payments, each tab, and the alert days', async () => {
		const { fixture, page, gateway, router } = setup();
		expect([page.supplier(), page.terms(), page.taxKey(), page.payments(), page.alertDays()]).toEqual([
			null,
			'',
			'tax_none',
			[],
			150,
		]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.supplier()).toBeTruthy());
		await vi.waitFor(() => expect(page.alertDays()).toBe(120));
		expect(page.terms()).toBeTruthy();
		expect(page.taxKey()).toBe('tax_cgst_sgst');
		expect(page.payments().map((r) => r.kind)).toEqual(['payment', 'payment_reversed']);
		// A set-off between the business's two accounts opens on the business's page, this supplier's own.
		expect([page.link(row('business_set_off')), page.link(row('business_set_off_undone'))]).toEqual([
			['/businesses', 'sup_1'],
			['/businesses', 'sup_1'],
		]);
		for (const tab of ['purchases', 'returns', 'activity'] as const) {
			page.tab.set(tab);
			fixture.detectChanges();
		}
		await vi.waitFor(() => expect(gateway.supplierActivity).toHaveBeenCalledWith('sup_1'));
		expect(gateway.entries).toHaveBeenCalled();
		expect(gateway.returns).toHaveBeenCalled();
		page.edit();
		expect(router.navigate).toHaveBeenCalledWith(['/suppliers', 'sup_1', 'edit']);
		page.exportStatement();
		expect(actions.exportSupplierStatement).toHaveBeenCalledTimes(1);
		await page.recordPayment();
		expect(actions.recordSupplierPayment).toHaveBeenCalledWith(
			'sup_1',
			expect.objectContaining({ t: expect.any(Function) }),
		);
		const t = (actions.recordSupplierPayment.mock.calls[0] as unknown as [string, { t: (k: string) => string }])[1]
			.t;
		expect(t('x')).toContain('x');
		const exported = actions.exportSupplierStatement.mock.calls[0] as unknown as [unknown, (k: string) => string];
		expect(exported[1]('y')).toContain('y');
	});

	it('reads the other tax kinds, and does nothing to export before the summary arrives', async () => {
		for (const [taxType, key] of [
			['inter_state', 'tax_igst'],
			['none', 'tax_none'],
		]) {
			const { fixture, page } = setup({ taxType });
			fixture.detectChanges();
			await vi.waitFor(() => expect(page.supplier()).toBeTruthy());
			expect(page.taxKey()).toBe(key);
			expect(page.terms()).toBeTruthy();
		}
		const empty = setup({ id: null, permissions: [] });
		expect(empty.page.id()).toBe('');
		empty.page.exportStatement();
		expect(actions.exportSupplierStatement).not.toHaveBeenCalled();
	});

	it('shows the last three uses of its recharges, or all, and undoes one with its reason', async () => {
		const { fixture, page, bills, notifier, modals } = setup({ permissions: ['accounts.index'] });
		expect(page.usesShown()).toEqual([]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.usesShown()).toHaveLength(3));
		page.everyUse.set(true);
		expect(page.usesShown()).toHaveLength(4);
		const popup = { start: vi.fn() };
		modals.open.mockReturnValue({ componentInstance: popup, result: Promise.resolve(true) });
		await page.undoUse({ id: 'u4', date: '2026-11-30', amountINR: 400 });
		await (popup.start.mock.calls[0]?.[0] as { act: (reason: string) => Promise<unknown> }).act('Typed twice');
		expect(bills.undoUse).toHaveBeenCalledWith('sup_1', 'u4', { reason: 'Typed twice' });
		expect(notifier.showSuccess).toHaveBeenCalledTimes(1);
		modals.open.mockReturnValue({ componentInstance: popup, result: Promise.reject(new Error('closed')) });
		await page.undoUse({ id: 'u4', date: '2026-11-30', amountINR: 400 });
		expect(notifier.showSuccess).toHaveBeenCalledTimes(1);
	});

	it('reads the supplier’s advances and recharges for someone who may read the accounts (revision 10, H3)', async () => {
		const { fixture, page, bills } = setup({ permissions: ['accounts.index'] });
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.prepayments.data()).toMatchObject({ prepaidINR: 3_250 }));
		expect(bills.prepayments).toHaveBeenCalledWith('sup_1');
		const clerk = setup();
		clerk.fixture.detectChanges();
		expect(clerk.bills.prepayments).not.toHaveBeenCalled();
	});
});
