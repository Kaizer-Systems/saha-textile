// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';

import { ABROAD_CURRENCIES, OrderPaymentPopup, typedNumber } from './order-payment-popup';

/**
 * Record payment › From abroad (locations and money brief §5, decision 7; pictures new-payment-abroad and -eur): a tab
 * beside rupees only while export is on, the currency's sign on every foreign-money box, the rupees credited worked
 * out as the bank does, and the same payment record sent with the bank's figures.
 */

const order = { id: 'ord_1', revision: 4, currency: 'INR', totalINR: 101_076, openedAt: null, closedAt: null };

function setup(options: { due?: number; save?: unknown } = {}) {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const gateway = {
		paymentPrefill: vi.fn(() => of({ amountINR: options.due ?? 101_076 })),
		recordPayment: vi.fn(() => (options.save ? throwError(() => options.save) : of({ id: 'ord_1' }))),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OrderPaymentPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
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
			{ provide: OrdersGateway, useValue: gateway },
			{
				provide: LocationsGateway,
				useValue: { chip: () => throwError(() => new Error('down')), list: () => of([]) },
			},
			{ provide: PaymentMethodsGateway, useValue: { choices: () => throwError(() => new Error('older API')) } },
		],
	});
	const fixture = TestBed.createComponent(OrderPaymentPopup);
	return { fixture, popup: fixture.componentInstance, modal, gateway, el: fixture.nativeElement as HTMLElement };
}

/** Types the brief picture's figures. */
function typeUsd(popup: OrderPaymentPopup) {
	popup.amountSent.set('1,200.00');
	popup.bankRate.set('84.6125');
	popup.foreignCharges.set('15.00');
	popup.ourCharges.set('590.00');
	popup.firaNumber.set(' FIRA0098817726 ');
	popup.firaDate.set('2026-12-04');
	popup.bankReference.set(' SWIFT HDFCINBB · UTR HDFCR52026120400123 ');
}

describe('Record payment › From abroad', () => {
	it('shows no tabs while export is off: rupees only, as before', async () => {
		const { fixture, popup, el } = setup();
		await popup.start(order as never);
		fixture.detectChanges();
		expect(el.querySelector('#pay_tabs')).toBeNull();
		expect(el.querySelector('#pay_abroad')).toBeNull();
		expect(el.querySelector('#pay_amount')).not.toBeNull();
	});

	it('shows a From abroad tab beside rupees while export is on, with the drawn rows', async () => {
		const { fixture, popup, el } = setup();
		await popup.start(order as never, true);
		fixture.detectChanges();
		const tabs = [...el.querySelectorAll('#pay_tabs .nav-link')].map((a) => a.textContent?.trim());
		expect(tabs).toEqual(['ord_pay_tab_india', 'ord_pay_tab_abroad']);
		(el.querySelector('#pay_tab_abroad') as HTMLElement).click();
		fixture.detectChanges();
		expect(popup.tab()).toBe('abroad');
		expect(el.querySelector('#pay_amount')).toBeNull();
		const labels = [...el.querySelectorAll('#pay_abroad .form-label-title')].map((l) =>
			l.textContent?.replace(/\s+/g, ''),
		);
		expect(labels).toEqual([
			'ord_abroad_currency*',
			'ord_abroad_sent*',
			'ord_abroad_rate*',
			'ord_abroad_charges',
			'ord_abroad_credited*',
			'ord_abroad_fira*',
			'ord_abroad_reference*',
		]);
		expect((el.querySelector('#pay_credited') as HTMLInputElement).readOnly).toBe(true);
		expect(el.querySelector('#pay_abroad_save')?.textContent?.trim()).toBe('ord_record_payment');
		(el.querySelector('#pay_tab_india') as HTMLElement).click();
		fixture.detectChanges();
		expect(el.querySelector('#pay_amount')).not.toBeNull();
	});

	it('the currency sets the sign on the foreign boxes; rupee boxes keep ₹', async () => {
		const { fixture, popup, el } = setup();
		await popup.start(order as never, true);
		popup.tab.set('abroad');
		fixture.detectChanges();
		const signs = () => [...el.querySelectorAll('#pay_abroad .input-group-text')].map((s) => s.textContent?.trim());
		expect(signs()).toEqual(['$', '₹', 'ord_abroad_foreign_bank $', 'ord_abroad_our_bank ₹', '₹']);
		popup.currency.set('EUR');
		fixture.detectChanges();
		expect(signs()).toEqual(['€', '₹', 'ord_abroad_foreign_bank €', 'ord_abroad_our_bank ₹', '₹']);
		expect(popup.currencyLabel('EUR')).toBe('EUR · Euro');
		// A code with no sign of its own shows itself.
		popup.currency.set('JPY');
		expect(popup.sign()).toBe('JPY');
	});

	it('opens on the order’s own currency when money can come in it', async () => {
		const { popup } = setup();
		await popup.start({ ...order, currency: 'GBP' } as never, true);
		expect(popup.currency()).toBe('GBP');
		expect(Object.keys(ABROAD_CURRENCIES)[0]).toBe('USD');
	});

	it('works the rupees credited out as the bank does, with its working under it', async () => {
		const { fixture, popup, el } = setup();
		await popup.start(order as never, true);
		popup.tab.set('abroad');
		expect(popup.credited()).toBeNull();
		expect(popup.creditedText()).toBe('');
		expect(popup.creditedWorking()).toBe('');
		typeUsd(popup);
		fixture.detectChanges();
		expect(popup.credited()).toBe(99_675.81);
		expect((el.querySelector('#pay_credited') as HTMLInputElement).value).toBe('99,675.81');
		expect(popup.creditedWorking()).toBe('($1,200 − $15) × 84.6125 − ₹590.');
		popup.currency.set('EUR');
		popup.amountSent.set('1100');
		popup.bankRate.set('91.2500');
		popup.foreignCharges.set('12');
		expect(popup.creditedText()).toBe('98,690.00');
		expect(popup.creditedWorking()).toBe('(€1,100 − €12) × 91.25 − ₹590.');
		// Charges left empty are none; a charge that isn't a number stops the working.
		popup.foreignCharges.set('');
		popup.ourCharges.set(' ');
		expect(popup.credited()).toBe(100_375);
		popup.ourCharges.set('5x');
		expect(popup.figures()).toBeNull();
		popup.ourCharges.set('');
		popup.foreignCharges.set('1.234');
		expect(popup.figures()).toBeNull();
	});

	it('reads typed numbers with their decimals', () => {
		expect(typedNumber('1,200.00', 2)).toBe(1200);
		expect(typedNumber('84.6125', 4)).toBe(84.6125);
		expect(typedNumber('84.61256', 4)).toBeNull();
		expect(typedNumber('', 2)).toBeNull();
	});

	it('saves the same payment record with the bank’s figures, settling what is due', async () => {
		const { popup, gateway, modal } = setup();
		await popup.save();
		await popup.start(order as never, true);
		popup.tab.set('abroad');
		expect(popup.canSaveAbroad()).toBe(false);
		await popup.save();
		expect(gateway.recordPayment).not.toHaveBeenCalled();
		typeUsd(popup);
		expect(popup.canSaveAbroad()).toBe(true);
		await popup.save();
		expect(gateway.recordPayment).toHaveBeenCalledWith('ord_1', {
			method: 'bankTransfer',
			amountINR: 101_076,
			reference: 'SWIFT HDFCINBB · UTR HDFCR52026120400123',
			receivedOn: '2026-12-04',
			received: true,
			note: null,
			proofMediaId: null,
			collector: null,
			collectedBy: null,
			// Its own day's month is open, so no other day to book it on.
			bookOn: null,
			abroad: {
				currency: 'USD',
				amountSent: 1200,
				bankRate: 84.6125,
				foreignCharges: 15,
				ourChargesINR: 590,
				firaNumber: 'FIRA0098817726',
				firaDate: '2026-12-04',
			},
			revision: 4,
			bookOn: null,
		});
		expect(modal.close).toHaveBeenCalledWith({ id: 'ord_1' });
	});

	it('goes on settling the same amount after a transfer on its way was in its place', async () => {
		const over = { code: 'payment_over_balance', message: 'x', params: { dueINR: 1_550 } };
		const { popup } = setup({ save: { error: { error: { issues: [over] } } } });
		await popup.start(order as never, true);
		popup.tab.set('abroad');
		typeUsd(popup);
		await popup.save();
		// Never lowered by itself: pressing Save again would settle less than the bank’s advice says.
		expect([popup.dueINR(), popup.error()]).toEqual([101_076, 'x']);
	});

	it('needs every required box, something still due and more than the charges', async () => {
		const { popup } = setup();
		await popup.start(order as never, true);
		typeUsd(popup);
		popup.firaNumber.set(' ');
		expect(popup.canSaveAbroad()).toBe(false);
		typeUsd(popup);
		popup.firaDate.set('');
		expect(popup.canSaveAbroad()).toBe(false);
		typeUsd(popup);
		popup.bankReference.set('');
		expect(popup.canSaveAbroad()).toBe(false);
		typeUsd(popup);
		popup.ourCharges.set('200000');
		expect(popup.canSaveAbroad()).toBe(false);
		typeUsd(popup);
		popup.busy.set(true);
		expect(popup.canSaveAbroad()).toBe(false);
		const nothingDue = setup({ due: 0 });
		await nothingDue.popup.start(order as never, true);
		typeUsd(nothingDue.popup);
		expect(nothingDue.popup.canSaveAbroad()).toBe(false);
	});

	it('says why in words when the server refuses', async () => {
		const { popup, modal } = setup({
			save: { error: { issues: [{ message: 'Money from abroad is taken only while export is on' }] } },
		});
		await popup.start(order as never, true);
		popup.tab.set('abroad');
		typeUsd(popup);
		await popup.save();
		expect(modal.close).not.toHaveBeenCalled();
		expect(popup.error()).toBe('Money from abroad is taken only while export is on');
		expect(popup.busy()).toBe(false);
	});
});
