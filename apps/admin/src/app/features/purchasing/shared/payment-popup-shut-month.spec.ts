import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { SelfInvoicesGateway } from '@core/accounts/self-invoices.gateway';
import { PartyOpeningsGateway } from '@core/business/party-openings.gateway';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';

import { PaymentPopup } from './payment-popup';

/** A payment whose day lies in a shut month: the first open day is offered, and declining it says why nothing was paid. */

async function pay(accepts: boolean) {
	const payPurchaseEntry = vi
		.fn((_id: string, _write: { paidOn: string; bookOn: string | null }): unknown =>
			of({ entry: { id: 'pe_1' }, voucher: { number: 'PV/26-27/000013' } }),
		)
		.mockReturnValueOnce(
			throwError(() => ({
				error: {
					issues: [
						{
							code: 'voucher_problem:gst_filed',
							message: 'voucher_problem:gst_filed',
							params: { bookOn: '2026-12-01' },
						},
					],
				},
			})),
		);
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const start = vi.fn();
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: NgbActiveModal, useValue: modal },
			{
				provide: NgbModal,
				useValue: { open: vi.fn(() => ({ componentInstance: { start }, result: Promise.resolve(accepts) })) },
			},
			{ provide: SelfInvoicesGateway, useValue: { payPurchaseEntry } },
			{ provide: ExpenseBillsGateway, useValue: {} },
			{ provide: PartyOpeningsGateway, useValue: {} },
			{ provide: LedgerGateway, useValue: { chart: () => of({ groups: [], ledgers: [] }) } },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key, getActiveLang: () => 'en' } },
		],
	});
	TestBed.overrideComponent(PaymentPopup, { set: { imports: [], template: '' } });
	const popup = TestBed.createComponent(PaymentPopup).componentInstance;
	popup.start([{ id: 'pe_1', number: 'PE/1', billNumber: 'B-1', totalINR: 1_000, paidINR: 0, leftINR: 1_000 }]);
	await new Promise((done) => setTimeout(done, 0));
	popup.paidOn.set('2026-11-24');
	await popup.save();
	return { popup, modal, payPurchaseEntry, start };
}

describe('a payment dated in a month whose GST return is filed', () => {
	it('is not made when the first open day is declined; the pop-up stays open and says why', async () => {
		const { popup, modal, payPurchaseEntry, start } = await pay(false);
		expect(start).toHaveBeenCalledWith(
			expect.objectContaining({ body: 'book_on_body_gst_filed', params: { day: '1 Dec 2026' } }),
		);
		expect(popup.error()).toBe('book_on_declined_gst_filed');
		expect([popup.saving(), payPurchaseEntry.mock.calls.length]).toEqual([false, 1]);
		expect(modal.close).not.toHaveBeenCalled();
	});

	it('is booked on that day when accepted, and keeps its own date', async () => {
		const { popup, modal, payPurchaseEntry } = await pay(true);
		expect(payPurchaseEntry.mock.calls.map(([, write]) => [write.paidOn, write.bookOn])).toEqual([
			['2026-11-24', null],
			['2026-11-24', '2026-12-01'],
		]);
		expect(popup.error()).toBeNull();
		expect(modal.close).toHaveBeenCalledWith({ id: 'pe_1' });
	});
});
