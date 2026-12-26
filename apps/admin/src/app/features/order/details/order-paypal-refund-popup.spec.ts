// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { ORDER_REFUSALS } from '@core/orders/order-refusals.testing';
import { OrdersGateway } from '@core/orders/orders.gateway';

import { OrderPaypalRefundPopup } from './order-paypal-refund-popup';

import type { AdminOrderDetail } from '@saha-textile/contracts';

/** Wallet brief W11: "Record a refund made in PayPal", for the books only. */

const paypal = {
	id: 'pay_pp',
	method: 'gateway',
	state: 'received',
	currency: 'GBP',
	amount: 100,
	amountINR: 10_600,
	gateway: { id: 'paypal', reference: '3XK40215RT6625843' },
};
const detail = (status = 'delivered', payments: unknown[] = [paypal]) =>
	({ order: { id: 'ord_1', orderNumber: 'ST-2611-881068', status }, payments }) as unknown as AdminOrderDetail;
const documents = [
	{ kind: 'creditNote', id: 'cn_1', number: 'CN/26-27/000031', amountINR: 5_300, status: null },
	{ kind: 'creditNote', id: 'cn_2', number: 'CN/26-27/000032', amountINR: 900, status: 'cancelled' },
	{ kind: 'refundVoucher', id: 'rf_1', number: null, amountINR: null, status: null },
	{ kind: 'taxInvoice', id: 'inv_1', number: 'INV/1', amountINR: 10_600, status: null },
];

function setup(fail: unknown = null, docs: unknown[] = documents) {
	const close = vi.fn();
	const orders = {
		recordPaypalRefund: vi.fn((..._args: [string, Record<string, unknown>]) =>
			fail ? throwError(() => fail) : of({ id: 'ppr_1' }),
		),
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
			OrderPaypalRefundPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: ORDER_REFUSALS.en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{
				provide: DateRulesGateway,
				useValue: {
					bounds: () =>
						of({
							grain: 'day',
							first: null,
							last: null,
							shut: [],
							posts: [],
							today: '2026-12-18',
							opensOn: '2026-12-18',
						}),
				},
			},
			{ provide: NgbActiveModal, useValue: { close, dismiss: vi.fn() } },
			{ provide: OrdersGateway, useValue: orders },
			{ provide: ReturnsGateway, useValue: { view: () => of({ documents: docs }) } },
			{ provide: LedgerGateway, useValue: { chart } },
		],
	});
	const fixture = TestBed.createComponent(OrderPaypalRefundPopup);
	fixture.detectChanges();
	return { popup: fixture.componentInstance, fixture, orders, chart, close };
}

function fill(popup: OrderPaypalRefundPopup): void {
	popup.transactionId.set(' 7MD19352WX8841305 ');
	popup.amount.set('50');
	popup.rupeesDebited.set('5,210');
	popup.reason.set(' Colour mismatch, settled by phone ');
}

describe('Record a refund made in PayPal (wallet brief W11)', () => {
	it('lists the order’s issued credit notes and refund vouchers, and works out PayPal’s rate from the two amounts', async () => {
		const { popup, fixture } = setup();
		await popup.start(detail());
		expect(popup.choices().map((c) => [c.type, c.id, c.owedINR])).toEqual([
			['creditNote', 'cn_1', 5_300],
			['refundVoucher', 'rf_1', 0],
		]);
		expect([popup.against(), popup.currency()]).toEqual(['creditNote:cn_1', 'GBP']);
		expect(popup.rate()).toBeNull();
		expect(popup.booksWords()).toBeNull();
		fill(popup);
		fixture.detectChanges();
		expect(popup.rate()).toBe(104.2);
		expect(popup.rateWords(104.2)).toContain('ppr_rate');
		expect(popup.booksWords()).toContain('ppr_change_books');
		expect(popup.choiceWords(popup.choices()[0] as never)).toContain('ppr_against_creditNote');
	});

	it('offers a cancelled order’s PayPal payment, and none on a rupee order', async () => {
		const cancelled = setup().popup;
		await cancelled.start(detail('cancelled'));
		expect(cancelled.choices().at(-1)).toEqual({
			type: 'cancellation',
			id: 'ord_1',
			number: null,
			owedINR: 10_600,
		});
		expect(cancelled.choiceWords(cancelled.choices().at(-1) as never)).toContain('ppr_against_cancellation');
		// Nothing to choose: no credit note, voucher or held payment.
		const none = setup(null, []);
		await none.popup.start(detail('delivered', []));
		expect([none.popup.choices(), none.popup.against()]).toEqual([[], '']);
		const rupee = setup().popup;
		await rupee.start(detail('cancelled', [{ ...paypal, gateway: { id: 'ccavenue' } }]));
		expect(rupee.choices().map((c) => c.type)).toEqual(['creditNote', 'refundVoucher']);
		expect(rupee.currency()).toBe('INR');
	});

	it('saves once everything needed is in, asking the bank only when PayPal took it from the bank', async () => {
		const { popup, orders, close, chart } = setup();
		expect(popup.canSave()).toBe(false);
		await popup.save();
		expect(orders.recordPaypalRefund).not.toHaveBeenCalled();
		await popup.start(detail());
		popup.transactionId.set('7MD19');
		expect(popup.canSave()).toBe(false);
		fill(popup);
		popup.reason.set('ok');
		expect(popup.canSave()).toBe(false);
		fill(popup);
		popup.against.set('');
		expect(popup.canSave()).toBe(false);
		popup.against.set('creditNote:cn_1');
		expect(popup.canSave()).toBe(true);
		await popup.chooseTakenFrom('bank');
		await popup.chooseTakenFrom('bank');
		expect([popup.banks().map((b) => b.id), chart.mock.calls.length, popup.canSave()]).toEqual([
			['led_hdfc'],
			1,
			false,
		]);
		popup.bankLedgerId.set('led_hdfc');
		popup.fee.set('');
		popup.feeGst.set('');
		await popup.save();
		expect(orders.recordPaypalRefund.mock.lastCall?.[1]).toMatchObject({ feeINR: 0, feeGstINR: 0 });
		popup.feeGst.set('225');
		popup.gstInvoice.set(true);
		await popup.save();
		expect(orders.recordPaypalRefund).toHaveBeenCalledWith('ord_1', {
			kind: 'refund',
			transactionId: '7MD19352WX8841305',
			date: '2026-12-18',
			amount: 50,
			rupeesDebitedINR: 5_210,
			feeINR: 0,
			feeGstINR: 225,
			gstInvoice: true,
			takenFrom: 'bank',
			bankLedgerId: 'led_hdfc',
			reason: 'Colour mismatch, settled by phone',
			against: { type: 'creditNote', id: 'cn_1' },
		});
		expect(close).toHaveBeenCalledWith({ id: 'ppr_1' });
		await popup.chooseTakenFrom('paypal_balance');
		expect(popup.canSave()).toBe(true);
	});

	it('says a refusal in its own words, or the server’s', async () => {
		const refused = setup({ error: { error: { issues: [{ code: 'paypal_refund_recorded' }] } } });
		await refused.popup.start(detail());
		fill(refused.popup);
		await refused.popup.save();
		expect(refused.popup.error()).toBe(ORDER_REFUSALS.en['ret_problem_paypal_refund_recorded']);
		const down = setup({ status: 0 });
		await down.popup.start(detail());
		fill(down.popup);
		down.popup.takenFrom.set('paypal_balance');
		await down.popup.save();
		expect(down.popup.error()).toBe(ORDER_REFUSALS.en['ord_action_failed']);
		expect(down.popup.busy()).toBe(false);
	});
});
