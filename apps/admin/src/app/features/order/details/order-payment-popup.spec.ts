import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';

import { OrderPaymentPopup } from './order-payment-popup';

/** Record payment on an order (ck03–ck05, oo03–oo05, od08), refused in words when the books can't take it (AP2). */

const order = { id: 'ord_1', revision: 4, totalINR: 4_680, openedAt: null, closedAt: null } as never;

function setup(options: { prefill?: 'fails'; save?: unknown; methods?: unknown } = {}) {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const gateway = {
		paymentPrefill: vi.fn(() =>
			options.prefill === 'fails' ? throwError(() => new Error('down')) : of({ amountINR: 2_000 }),
		),
		recordPayment: vi.fn(() => (options.save ? throwError(() => options.save) : of({ id: 'ord_1', paid: true }))),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OrderPaymentPopup,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						books_no_bank_received_by_bank: 'Set a bank account in Where money lands, then save again.',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: OrdersGateway, useValue: gateway },
			{
				provide: PaymentMethodsGateway,
				useValue: {
					// Left out: the methods can't be read, so the fixed list stays (as before revision 9).
					choices: vi.fn(() =>
						options.methods ? of({ methods: options.methods }) : throwError(() => new Error('older API')),
					),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(OrderPaymentPopup);
	return { fixture, popup: fixture.componentInstance, modal, gateway };
}

describe('Record payment on an order', () => {
	it('opens at what is due, from the prefill, else the balance, else the total', async () => {
		const { fixture, popup } = setup();
		await popup.start(order);
		fixture.detectChanges();
		expect(popup.amount()).toBe('2000');
		const fallback = setup({ prefill: 'fails' });
		await fallback.popup.start({ ...(order as object), balance: { dueINR: 1_500 } } as never);
		expect(fallback.popup.amount()).toBe('1500');
		const bare = setup({ prefill: 'fails' });
		await bare.popup.start(order);
		expect(bare.popup.amount()).toBe('4680');
	});

	it('says what the amount does to the balance', async () => {
		const { popup } = setup();
		await popup.start(order);
		expect(popup.outcome()).toMatchObject({ tone: 'success', rest: '' });
		popup.amount.set('500');
		expect(popup.outcome()?.tone).toBe('warning');
		popup.amount.set('2500');
		expect(popup.outcome()?.tone).toBe('info');
		popup.amount.set('0');
		expect(popup.outcome()).toBeNull();
		popup.amount.set('abc');
		expect(popup.outcome()).toBeNull();
		popup.order.set({ ...(order as object), openedAt: '2026-11-20T05:00:00.000Z', closedAt: null } as never);
		popup.amount.set('2000');
		expect(popup.outcome()?.rest).toContain('ord_pay_rest_exact_open');
		popup.amount.set('2500');
		expect(popup.outcome()?.rest).toContain('ord_pay_rest_more_open');
	});

	it('saves only with an amount, a reference and a day, sending each way of paying', async () => {
		const { popup, gateway, modal } = setup();
		await popup.save();
		expect(gateway.recordPayment).not.toHaveBeenCalled();
		await popup.start(order);
		expect(popup.canSave()).toBe(false);
		await popup.save();
		expect(gateway.recordPayment).not.toHaveBeenCalled();
		popup.amount.set('');
		popup.reference.set('UTR 1');
		await popup.save();
		expect(gateway.recordPayment).not.toHaveBeenCalled();
		popup.amount.set('2000');
		popup.receivedOn.set('');
		expect(popup.canSave()).toBe(false);
		popup.receivedOn.set('2026-11-24');

		popup.method.set('bankTransfer');
		popup.received.set(false);
		popup.note.set('  part of the deposit ');
		await popup.save();
		expect(gateway.recordPayment).toHaveBeenLastCalledWith('ord_1', {
			method: 'bankTransfer',
			amountINR: 2_000,
			reference: 'UTR 1',
			receivedOn: '2026-11-24',
			received: false,
			note: 'part of the deposit',
			proofMediaId: null,
			collector: null,
			collectedBy: null,
			advance: false,
			revision: 4,
		});
		expect(modal.close).toHaveBeenCalledWith({ id: 'ord_1', paid: true });

		popup.method.set('cashOnDelivery');
		popup.note.set('');
		await popup.save();
		expect(gateway.recordPayment).toHaveBeenLastCalledWith(
			'ord_1',
			expect.objectContaining({ received: true, note: null, collector: 'staff', collectedBy: null }),
		);
		popup.collectedBy.set(' Raju ');
		await popup.save();
		expect(gateway.recordPayment).toHaveBeenLastCalledWith(
			'ord_1',
			expect.objectContaining({ collectedBy: 'Raju' }),
		);
		popup.busy.set(true);
		expect(popup.canSave()).toBe(false);
	});

	it('shows why the books refused the payment in words, and any other refusal as it came', async () => {
		const refused = (message: string) => ({ error: { error: { issues: [{ code: message, message }] } } });
		const books = setup({ save: refused('money_lands_not_set:received_by_bank') });
		await books.popup.start(order);
		books.popup.reference.set('UTR 1');
		await books.popup.save();
		expect(books.popup.error()).toBe('Set a bank account in Where money lands, then save again.');
		expect(books.popup.busy()).toBe(false);
		const other = setup({ save: refused('order_changed') });
		await other.popup.start(order);
		other.popup.reference.set('UTR 1');
		await other.popup.save();
		expect(other.popup.error()).toBe('order_changed');
	});
});

describe('Record payment from Settings › Payment methods (brief 26 revision 9, F4)', () => {
	const instrument = (id: string, off: 'no_bank' | null = null) => ({
		id,
		path: ['Pine Labs', id],
		places: [],
		bankAccount: false,
		off,
	});
	const METHODS = [
		{ id: 'pm_cash', kind: 'cash', name: { en: 'Cash', bn: 'ক্যাশ' }, label: null, instruments: [], off: null },
		{ id: 'pm_q', kind: 'upi', name: { en: 'Paytm', bn: '' }, label: 'paid_to', instruments: [], off: 'no_bank' },
		{
			id: 'pm_upi',
			kind: 'upi',
			name: { en: 'UPI', bn: 'UPI' },
			label: 'paid_to',
			instruments: [instrument('invoice')],
			off: null,
		},
		{
			id: 'pm_card',
			kind: 'card',
			name: { en: 'Card', bn: 'কার্ড' },
			label: 'machine',
			instruments: [instrument('plutus1'), instrument('plutus2'), instrument('mswipe', 'no_bank')],
			off: null,
		},
		{
			id: 'pm_bank',
			kind: 'bankTransfer',
			name: { en: 'Bank transfer', bn: '' },
			label: 'into',
			instruments: [],
			off: null,
		},
	];

	it('lists the methods for the order’s store, starts on the first usable one and shows its only QR code', async () => {
		const { fixture, popup } = setup({ methods: METHODS });
		await popup.start({ ...(order as object), shipsFromLocationId: 'loc_b' } as never);
		fixture.detectChanges();
		expect(popup.fromMethods()).toBe(true);
		expect(popup.choices()?.map((m) => m.id)).toEqual(['pm_q', 'pm_upi', 'pm_card', 'pm_bank']);
		expect([popup.methodId(), popup.method()]).toEqual(['pm_upi', 'upi']);
		expect(popup.locale).toBe('en');
		const element = fixture.nativeElement as HTMLElement;
		expect(element.textContent).toContain('counter_only_one');
		expect(popup.onlyOne(METHODS[2] as never)).toBe('Pine Labs › invoice');
		expect(popup.instrumentOf(METHODS[2] as never)).toBe('invoice');
	});

	it('asks which machine before the approval code, and saves the method and machine', async () => {
		const { fixture, popup, gateway } = setup({ methods: METHODS });
		await popup.start(order);
		popup.pickMethod('pm_card');
		fixture.detectChanges();
		expect(popup.method()).toBe('card');
		expect((fixture.nativeElement as HTMLElement).querySelectorAll('#pay_instrument button')).toHaveLength(3);
		expect((fixture.nativeElement as HTMLElement).querySelectorAll('[name="pay_method"]')).toHaveLength(4);
		popup.reference.set('662104');
		expect(popup.canSave()).toBe(false);
		popup.instrumentId.set('plutus2');
		expect(popup.canSave()).toBe(true);
		await popup.save();
		expect(gateway.recordPayment).toHaveBeenCalledWith(
			'ord_1',
			expect.objectContaining({
				method: 'card',
				methodId: 'pm_card',
				instrumentId: 'plutus2',
				reference: '662104',
			}),
		);
	});

	it('saves a method with nothing inside it with no instrument, and never a greyed or unknown one', async () => {
		const { popup, gateway } = setup({ methods: METHODS });
		await popup.start(order);
		popup.pickMethod('pm_bank');
		popup.reference.set('UTR 1');
		await popup.save();
		expect(gateway.recordPayment).toHaveBeenCalledWith(
			'ord_1',
			expect.objectContaining({ methodId: 'pm_bank', instrumentId: null }),
		);
		popup.pickMethod('pm_q');
		expect(popup.canSave()).toBe(false);
		popup.pickMethod('pm_gone');
		expect([popup.picked(), popup.method()]).toEqual([null, 'upi']);
		expect(popup.canSave()).toBe(false);
	});

	it('keeps the fixed list when no method is usable', async () => {
		const { popup } = setup({ methods: [METHODS[1]] });
		await popup.start(order);
		expect([popup.fromMethods(), popup.methodId()]).toEqual([true, '']);
		expect(popup.canSave()).toBe(false);
	});
});
