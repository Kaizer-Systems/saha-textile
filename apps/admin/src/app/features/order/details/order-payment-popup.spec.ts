// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { choose } from '@shared/ui/select/select.testing';

import { OrderPaymentPopup } from './order-payment-popup';

/** Record payment on an order (ck03–ck05, oo03–oo05, od08), refused in words when the books can't take it (AP2). */

const order = { id: 'ord_1', revision: 4, totalINR: 4_680, openedAt: null, closedAt: null } as never;

function setup(
	options: { prefill?: 'fails'; save?: unknown; bookOn?: boolean; methods?: unknown; store?: string } = {},
) {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const gateway = {
		paymentPrefill: vi.fn(() =>
			options.prefill === 'fails' ? throwError(() => new Error('down')) : of({ amountINR: 2_000 }),
		),
		recordPayment: vi.fn((_id: string, body: { bookOn: string | null }) =>
			options.save && !body.bookOn ? throwError(() => options.save) : of({ id: 'ord_1', paid: true }),
		),
	};
	const modals = {
		open: vi.fn((..._args: unknown[]) => ({
			componentInstance: { start: vi.fn() },
			result: options.bookOn ? Promise.resolve(true) : Promise.reject(new Error('dismissed')),
		})),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OrderPaymentPopup,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						book_on_declined_period_locked: 'Its month is locked, so nothing was saved.',
						books_no_bank_received_by_bank: 'Set a bank account in Where money lands, then save again.',
						ord_problem_stale_revision: 'Someone else changed the order just now.',
						ord_problem_payment_over_balance: 'Only {{due}} is left to take on this order.',
					},
				},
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
							today: '2026-12-04',
							opensOn: '2026-12-04',
						}),
				},
			},
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: NgbModal, useValue: modals },
			{ provide: OrdersGateway, useValue: gateway },
			{
				// Revision 11 (K3): the header chip on one store is where the payment is taken.
				provide: LocationsGateway,
				useValue: {
					chip: () =>
						options.store
							? of({
									allLocations: false,
									current: { id: options.store, name: 'Behala store', shortCode: 'B' },
								})
							: throwError(() => new Error('down')),
					list: () => of([]),
				},
			},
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
	return { fixture, popup: fixture.componentInstance, modal, modals, gateway };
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
			// Its own day's month is open, so no other day to book it on.
			bookOn: null,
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

	it('shows why the books refused the payment in words, and any other refusal in the order’s own', async () => {
		const refused = (message: string) => ({ error: { error: { issues: [{ code: message, message }] } } });
		const books = setup({ save: refused('money_lands_not_set:received_by_bank') });
		await books.popup.start(order);
		books.popup.reference.set('UTR 1');
		books.popup.receivedOn.set('2026-12-04');
		await books.popup.save();
		expect(books.popup.error()).toBe('Set a bank account in Where money lands, then save again.');
		expect(books.popup.busy()).toBe(false);
		const other = setup({ save: refused('order_changed') });
		await other.popup.start(order);
		other.popup.reference.set('UTR 1');
		other.popup.receivedOn.set('2026-12-04');
		await other.popup.save();
		expect(other.popup.error()).toBe('Someone else changed the order just now.');
		// A code nobody has worded is never shown; the server's sentence beside one is.
		const over = { code: 'payment_over_balance', message: 'x', params: { dueINR: 1_550 } };
		for (const [issue, words] of [
			[over, 'Only ₹1,550 is left to take on this order.'],
			[{ code: 'brand_new', message: 'brand_new' }, 'ord_action_failed'],
			[{ code: 'brand_new', message: 'Not today' }, 'Not today'],
		] as const) {
			const next = setup({ save: { error: { error: { issues: [issue] } } } });
			await next.popup.start(order);
			next.popup.reference.set('UTR 1');
			next.popup.receivedOn.set('2026-12-04');
			await next.popup.save();
			expect(next.popup.error()).toBe(words);
		}
	});

	it('offers the advance’s box once a transfer on its way leaves less to take than the pop-up opened with', async () => {
		const over = { code: 'payment_over_balance', message: 'x', params: { dueINR: 1_550 } };
		const { popup } = setup({ save: { error: { error: { issues: [over] } } } });
		await popup.start(order);
		popup.reference.set('UTR 1');
		popup.receivedOn.set('2026-12-04');
		expect([popup.dueINR(), popup.overBalance(), popup.canSave()]).toEqual([2_000, false, true]);
		await popup.save();
		// What was typed stays, and nothing more goes until it is lowered or ticked as an advance.
		expect([popup.amount(), popup.dueINR(), popup.overBalance(), popup.canSave()]).toEqual([
			'2000',
			1_550,
			true,
			false,
		]);
		popup.advance.set(true);
		expect(popup.canSave()).toBe(true);
		popup.advance.set(false);
		popup.amount.set('1550');
		expect([popup.overBalance(), popup.canSave()]).toEqual([false, true]);
	});

	it('offers the first open day when the payment’s own month is shut, and says so when it is declined (A-21)', async () => {
		const locked = {
			error: { issues: [{ code: 'voucher_problem:period_locked', params: { bookOn: '2026-12-01' } }] },
		};
		const accepted = setup({ save: locked, bookOn: true });
		await accepted.popup.start(order);
		accepted.popup.reference.set('UTR 1');
		accepted.popup.receivedOn.set('2026-11-24');
		await accepted.popup.save();
		// The payment keeps its own day; only its entry in the books takes the open one.
		expect(accepted.gateway.recordPayment.mock.calls.map(([, body]) => body)).toEqual([
			expect.objectContaining({ receivedOn: '2026-11-24', bookOn: null }),
			expect.objectContaining({ receivedOn: '2026-11-24', bookOn: '2026-12-01' }),
		]);
		expect(accepted.modal.close).toHaveBeenCalledWith({ id: 'ord_1', paid: true });
		const declined = setup({ save: locked, bookOn: false });
		await declined.popup.start(order);
		declined.popup.reference.set('UTR 1');
		declined.popup.receivedOn.set('2026-11-24');
		await declined.popup.save();
		expect(declined.gateway.recordPayment).toHaveBeenCalledTimes(1);
		expect(declined.popup.error()).toBe('Its month is locked, so nothing was saved.');
		expect([declined.modal.close.mock.calls.length, declined.popup.busy()]).toEqual([0, false]);
	});
});

describe('Record payment from Settings › Payment methods (brief 26 revision 9, F4; revision 11, K3)', () => {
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
	const opened = async (options: Parameters<typeof setup>[0]) => {
		const made = setup(options);
		await made.popup.start(order);
		const settle = async () => {
			for (let i = 0; i < 3; i++) {
				made.fixture.detectChanges();
				await made.fixture.whenStable();
				await new Promise((done) => setTimeout(done));
			}
			made.fixture.detectChanges();
		};
		await settle();
		return { ...made, settle, element: made.fixture.nativeElement as HTMLElement };
	};

	it('lists the methods where the payment was taken, starts on the first usable one and shows its only QR code', async () => {
		const { popup, element } = await opened({ methods: METHODS, store: 'loc_b' });
		expect(popup.place()).toBe('loc_b');
		expect(popup.fromMethods()).toBe(true);
		expect(popup.fixedList()).toBe(false);
		expect(popup.choices()?.map((m) => m.id)).toEqual(['pm_q', 'pm_upi', 'pm_card', 'pm_bank']);
		expect([popup.methodId(), popup.method()]).toEqual(['pm_upi', 'upi']);
		expect(element.textContent).toContain('counter_only_one');
		expect(element.querySelector('#pay_method')).toBeNull();
	});

	it('asks which machine before the approval code, and saves the method, the machine and the place', async () => {
		const { popup, gateway, settle, element } = await opened({ methods: METHODS, store: 'loc_b' });
		popup.methodId.set('pm_card');
		await settle();
		expect(popup.method()).toBe('card');
		expect(element.querySelectorAll('#pay_instrument button')).toHaveLength(3);
		expect(element.querySelectorAll('[name="pay_method"]')).toHaveLength(4);
		popup.reference.set('662104');
		expect(popup.canSave()).toBe(false);
		element.querySelectorAll<HTMLButtonElement>('#pay_instrument button')[1]?.click();
		await settle();
		expect(popup.canSave()).toBe(true);
		await popup.save();
		expect(gateway.recordPayment).toHaveBeenCalledWith(
			'ord_1',
			expect.objectContaining({
				method: 'card',
				methodId: 'pm_card',
				instrumentId: 'plutus2',
				placeLocationId: 'loc_b',
				reference: '662104',
			}),
		);
		localStorage.clear();
	});

	it('saves a method with nothing inside it with no instrument, and never a greyed or unknown one', async () => {
		const { popup, gateway, settle } = await opened({ methods: METHODS, store: 'loc_b' });
		popup.methodId.set('pm_bank');
		await settle();
		popup.reference.set('UTR 1');
		await popup.save();
		expect(gateway.recordPayment).toHaveBeenCalledWith(
			'ord_1',
			expect.objectContaining({ methodId: 'pm_bank', instrumentId: null }),
		);
		popup.methodId.set('pm_q');
		await settle();
		expect(popup.canSave()).toBe(false);
		popup.methodId.set('pm_gone');
		await settle();
		expect([popup.chosen()?.method, popup.method()]).toEqual([null, 'upi']);
		expect(popup.canSave()).toBe(false);
	});

	it('keeps the fixed list when the methods can’t be read, and starts on none when no method is usable', async () => {
		// Until the place is known nothing is listed; the place step asks first.
		const { popup, gateway, settle, element } = await opened({ methods: undefined });
		expect([popup.choices(), popup.fixedList(), popup.place()]).toEqual([undefined, false, undefined]);
		expect(element.querySelector('#pay_place')).not.toBeNull();
		expect(element.querySelector('#pay_method')).toBeNull();
		const select = element.querySelector('#pay_place') as HTMLElement;
		choose(select, 'online');
		await settle();
		expect([popup.choices(), popup.fixedList(), popup.place()]).toEqual([null, true, null]);
		localStorage.clear();
		const fixed = await opened({ methods: undefined, store: 'loc_b' });
		expect(fixed.popup.fixedList()).toBe(true);
		expect(fixed.element.querySelector('#pay_method')).not.toBeNull();
		fixed.popup.reference.set('UTR 1');
		await fixed.popup.save();
		expect(fixed.gateway.recordPayment).toHaveBeenCalledWith(
			'ord_1',
			expect.objectContaining({ method: 'upi', placeLocationId: 'loc_b' }),
		);
		expect(fixed.gateway.recordPayment).toHaveBeenCalledWith(
			'ord_1',
			expect.not.objectContaining({ methodId: expect.anything() }),
		);
		expect(gateway.recordPayment).not.toHaveBeenCalled();
		const none = await opened({ methods: [METHODS[1]], store: 'loc_b' });
		expect([none.popup.fromMethods(), none.popup.methodId()]).toEqual([true, '']);
		expect(none.popup.canSave()).toBe(false);
	});
});
