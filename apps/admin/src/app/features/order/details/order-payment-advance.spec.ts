// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';

import { OrderPaymentPopup } from './order-payment-popup';

/** Record payment on an order (brief 26 B9): more than the balance is taken only when ticked as an advance. */

const order = { id: 'ord_1', revision: 4, totalINR: 4_680, openedAt: null, closedAt: null } as never;

async function payment() {
	const recordPayment = vi.fn((_id: string, _write: unknown) => of({ id: 'ord_1', paid: true }));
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
							today: '2026-11-28',
							opensOn: '2026-11-28',
						}),
				},
			},
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
			{
				provide: OrdersGateway,
				useValue: { paymentPrefill: vi.fn(() => of({ amountINR: 2_000 })), recordPayment },
			},
		],
	});
	const fixture = TestBed.createComponent(OrderPaymentPopup);
	const popup = fixture.componentInstance;
	await popup.start(order);
	popup.reference.set('UTR 99');
	popup.receivedOn.set('2026-11-28');
	fixture.detectChanges();
	const tick = () => fixture.nativeElement.querySelector('#pay_advance') as HTMLInputElement | null;
	const type = (amount: string) => {
		popup.amount.set(amount);
		fixture.detectChanges();
	};
	return { fixture, popup, recordPayment, tick, type };
}

describe('a payment above the order’s balance (B9)', () => {
	it('offers no advance up to the balance, and saves it as a plain payment', async () => {
		const { popup, recordPayment, tick, type } = await payment();
		for (const amount of ['2000', '1500', '2000.004', 'abc']) {
			type(amount);
			expect([popup.overBalance(), tick()]).toEqual([false, null]);
		}
		type('2000');
		expect(popup.canSave()).toBe(true);
		await popup.save();
		expect(recordPayment.mock.calls[0]?.[1]).toMatchObject({ amountINR: 2_000, advance: false });
	});

	it('takes more than the balance only once ticked as an advance kept on the order', async () => {
		const { fixture, popup, recordPayment, tick, type } = await payment();
		type('2500');
		expect([popup.overBalance(), popup.canSave(), tick()?.checked]).toEqual([true, false, false]);
		expect(tick()?.closest('label')?.textContent?.trim()).toBe('ord_pay_advance');
		await popup.save();
		expect(recordPayment).not.toHaveBeenCalled();
		tick()?.click();
		fixture.detectChanges();
		expect([popup.advance(), popup.canSave()]).toEqual([true, true]);
		await popup.save();
		expect(recordPayment.mock.calls[0]?.[1]).toMatchObject({ amountINR: 2_500, advance: true });
	});

	it('sends no advance when the tick is left on but the amount comes back within the balance', async () => {
		const { fixture, popup, recordPayment, tick, type } = await payment();
		type('2500');
		tick()?.click();
		fixture.detectChanges();
		type('1800');
		expect([popup.advance(), popup.overBalance(), tick(), popup.canSave()]).toEqual([true, false, null, true]);
		await popup.save();
		expect(recordPayment.mock.calls[0]?.[1]).toMatchObject({ amountINR: 1_800, advance: false });
	});
});
