import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { InvoicesGateway } from '@core/accounts/invoices.gateway';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderDocuments } from './order-documents';

import type { OrderDocumentRow } from '@saha-textile/contracts';

const doc = (kind: OrderDocumentRow['kind'], patch: Partial<OrderDocumentRow> = {}): OrderDocumentRow => ({
	kind,
	id: `${kind}_1`,
	number: 'N/1',
	date: '2026-11-18',
	amountINR: 9_360,
	status: null,
	creditNoteId: null,
	commercial: false,
	...patch,
});

function setup(fail = false) {
	const pdf = () => (fail ? throwError(() => new Error('down')) : of(new Blob(['%PDF'])));
	const invoices = { pdf: vi.fn(pdf) };
	const orders = {
		receiptPdf: vi.fn(pdf),
		packingSlip: vi.fn(pdf),
		deliveryChallanPdf: vi.fn(pdf),
		stockOutNotePdf: vi.fn(pdf),
	};
	const returns = { returnNotePdf: vi.fn(pdf), creditNotePdf: vi.fn(pdf), debitNotePdf: vi.fn(pdf) };
	const refunds = { pdf: vi.fn(pdf) };
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [OrderDocuments, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			provideRouter([]),
			{ provide: InvoicesGateway, useValue: invoices },
			{ provide: OrdersGateway, useValue: orders },
			{ provide: ReturnsGateway, useValue: returns },
			{ provide: RefundVouchersGateway, useValue: refunds },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(OrderDocuments);
	fixture.componentRef.setInput('orderId', 'ord_1');
	fixture.componentRef.setInput('documents', [
		doc('taxInvoice'),
		doc('packingSlip', { amountINR: null, date: null }),
	]);
	fixture.detectChanges();
	return { fixture, card: fixture.componentInstance, invoices, orders, returns, refunds, notifier };
}

describe('the order’s Documents card (B1)', () => {
	it('opens each document on its own page where it has one', () => {
		const { card, fixture } = setup();
		expect(fixture.nativeElement.querySelectorAll('tbody tr')).toHaveLength(2);
		expect(card.link(doc('taxInvoice'))).toEqual(['/accounts/invoices', 'taxInvoice_1']);
		expect(card.link(doc('return'))).toEqual(['/accounts/returns', 'return_1']);
		expect(card.link(doc('creditNote'))).toEqual(['/accounts/credit-notes', 'creditNote_1']);
		expect(card.link(doc('debitNote', { creditNoteId: 'cn_9' }))).toEqual(['/accounts/credit-notes', 'cn_9']);
		expect(card.link(doc('debitNote'))).toBeNull();
		expect(card.link(doc('receipt'))).toBeNull();
		expect(card.link(doc('refundVoucher'))).toEqual(['/accounts/refund-vouchers', 'refundVoucher_1']);
		expect(
			[
				doc('return', { status: 'checked' }),
				doc('refundVoucher', { status: 'failed' }),
				doc('creditNote', { status: 'draft' }),
			].map((d) => card.statusKey(d)),
		).toEqual(['ret_status_checked', 'rf_status_failed', 'cn_status_draft']);
		expect(card.printable(doc('creditNote', { status: 'draft' }))).toBe(false);
		expect(card.printable(doc('creditNote', { status: 'cancelled' }))).toBe(true);
		expect(card.day('2026-11-18')).toBe('18 Nov 2026');
		expect(card.inr(9360)).toBe('₹9,360.00');
	});

	it('names a credit or debit note that lowers no GST as a commercial one (date rules, QG)', () => {
		const { card, fixture } = setup();
		expect([
			card.kindKey(doc('creditNote')),
			card.kindKey(doc('creditNote', { commercial: true })),
			card.kindKey(doc('debitNote', { commercial: true })),
		]).toEqual(['doc_kind_creditNote', 'doc_kind_commercialCreditNote', 'doc_kind_commercialDebitNote']);
		fixture.componentRef.setInput('documents', [doc('creditNote', { commercial: true })]);
		fixture.detectChanges();
		expect(fixture.nativeElement.querySelector('tbody td').textContent).toBe('en.doc_kind_commercialCreditNote');
	});

	it('reads a refund voucher the gateway refused in red, every other status in grey (B7-RF3)', () => {
		const { card, fixture } = setup();
		fixture.componentRef.setInput('documents', [
			doc('refundVoucher', { id: 'rf_17', status: 'refunded' }),
			doc('refundVoucher', { id: 'rf_18', status: 'failed' }),
		]);
		fixture.detectChanges();
		const small = [...(fixture.nativeElement as HTMLElement).querySelectorAll('tbody small')];
		expect(small.map((s) => [s.classList.contains('text-danger'), s.classList.contains('text-muted')])).toEqual([
			[false, true],
			[true, false],
		]);
		expect(card.refused(doc('return', { status: 'failed' }))).toBe(false);
	});

	it('prints each kind on its own format', async () => {
		Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
		vi.spyOn(window, 'open').mockReturnValue(null);
		const { card, invoices, orders, returns, refunds } = setup();
		for (const kind of [
			'taxInvoice',
			'receipt',
			'packingSlip',
			'return',
			'creditNote',
			'debitNote',
			'refundVoucher',
			'deliveryChallan',
			'supplementaryInvoice',
			'stockOutNote',
		] as const)
			await card.print(doc(kind));
		expect(invoices.pdf).toHaveBeenCalledWith('ord_1', 'taxInvoice_1', 'original');
		expect(orders.receiptPdf).toHaveBeenCalledWith('ord_1', 'receipt_1');
		expect(orders.packingSlip).toHaveBeenCalledWith('ord_1');
		expect(returns.returnNotePdf).toHaveBeenCalledWith('return_1');
		expect(returns.creditNotePdf).toHaveBeenCalledWith('creditNote_1');
		expect(returns.debitNotePdf).toHaveBeenCalledWith('debitNote_1');
		expect(refunds.pdf).toHaveBeenCalledWith('refundVoucher_1');
		// Picture 17: a parcel's delivery challan, the supplementary invoice (a debit note) and the stock-out note.
		expect(orders.deliveryChallanPdf).toHaveBeenCalledWith('ord_1', 'deliveryChallan_1');
		expect(returns.debitNotePdf).toHaveBeenCalledWith('supplementaryInvoice_1');
		expect(orders.stockOutNotePdf).toHaveBeenCalledWith('ord_1', 'stockOutNote_1');
		expect(card.busy()).toBe(false);
	});

	it('opens a document with no page as its print, and shows each as a small card on a phone (picture 17)', () => {
		const { card, fixture } = setup();
		expect(
			(['receipt', 'deliveryChallan', 'supplementaryInvoice', 'stockOutNote', 'taxInvoice'] as const).map(
				(kind) => card.opensAsPdf(doc(kind)),
			),
		).toEqual([true, true, true, true, false]);
		fixture.componentRef.setInput('documents', [
			doc('deliveryChallan', { number: 'DC/26-27/000001', amountINR: 2_500 }),
			doc('stockOutNote', { number: 'SN/26-27/000004', amountINR: null }),
		]);
		fixture.detectChanges();
		const cards = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.d-md-none > div')];
		expect(cards.map((c) => c.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
			'en.doc_kind_deliveryChallanen.doc_number DC/26-27/000001 en.date 18 Nov 2026 en.doc_amount ₹2,500.00',
			'en.doc_kind_stockOutNoteen.doc_number SN/26-27/000004 en.date 18 Nov 2026 en.doc_amount —',
		]);
		expect(cards[0]?.querySelectorAll('a i.ri-eye-line')).toHaveLength(1);
	});

	it('says when a print failed', async () => {
		const { card, notifier } = setup(true);
		await card.print(doc('receipt'));
		expect(notifier.showError).toHaveBeenCalled();
	});
});
