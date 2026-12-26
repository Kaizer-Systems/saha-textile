// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type AdminCustomer, AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { dayLimits, pickDay, saidBy, writeInto } from '@core/date-rules/day-limits.testing';
import { GIFT_CARD_REFUSALS, refusedGiftCard } from '@core/gift-cards/gift-card-refusals.testing';
import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';

import { PromoCardPopup } from './promo-card-popup';

/** Issue a promotional card: whole hundreds, a reason, a customer or a code, a last day; the code shows once. */

const TODAY = '2026-12-26';

function render() {
	TestBed.resetTestingModule();
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const gateway = {
		promotional: vi.fn(() => of({ card: { last4: 'PJ7D' }, code: 'ABCD2345EFGH7Q4R' })),
	};
	const customers = {
		list: vi.fn(() =>
			of({ items: [{ id: 'c1', displayName: 'Meera Sharma', email: 'meera@example.test', phone: null }] }),
		),
	};
	TestBed.configureTestingModule({
		imports: [
			PromoCardPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: { ...GIFT_CARD_REFUSALS.en, date_refused_before_now: '{{sent}} has already passed.' } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: GiftCardsGateway, useValue: gateway },
			{ provide: AdminCustomersGateway, useValue: customers },
			dayLimits(TODAY, { first: { on: TODAY, why: 'before_now' }, last: null }).provider,
		],
	});
	const fixture = TestBed.createComponent(PromoCardPopup);
	fixture.detectChanges();
	return {
		fixture,
		popup: fixture.componentInstance,
		el: fixture.nativeElement as HTMLElement,
		modal,
		gateway,
		customers,
	};
}

describe('Issue a promotional card', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('is ready with whole hundreds, a reason, a customer or a code, and a last day', () => {
		const { popup } = render();
		expect(popup.ready()).toBe(false);
		popup.reason.set('Puja offer');
		popup.expiresOn.set('2026-12-31');
		expect(popup.ready()).toBe(false);
		popup.customerId.set('c1');
		expect(popup.ready()).toBe(true);
		popup.to.set('code');
		popup.customerId.set('');
		expect(popup.ready()).toBe(true);
		popup.amount.set(550);
		expect(popup.ready()).toBe(false);
		popup.amount.set(0);
		expect(popup.ready()).toBe(false);
		popup.amount.set(500);
		popup.reason.set('Puja');
		expect(popup.ready()).toBe(false);
		popup.reason.set('Puja offer');
		popup.expiresOn.set('');
		expect(popup.ready()).toBe(false);
		popup.expiresOn.set('2026-12-31');
		popup.busy.set(true);
		expect(popup.ready()).toBe(false);
	});

	it('takes a last day from the calendar only: today or later, never one written into the page', async () => {
		const { popup, fixture, el } = render();
		const box = el.querySelector('#gc_promo_last_day') as HTMLInputElement;
		const settled = async () => (await fixture.whenStable(), fixture.detectChanges());
		popup.reason.set('Puja offer');
		popup.to.set('code');
		await settled();
		// Nothing is put in for the person: a card that ends today is no good guess.
		expect([popup.expiresOn(), popup.ready()]).toEqual(['', false]);
		box.click();
		await settled();
		writeInto(box, '2020-01-01');
		await settled();
		expect([popup.expiresOn(), popup.ready()]).toEqual(['', false]);
		pickDay(box, TODAY);
		await settled();
		expect([popup.expiresOn(), popup.ready()]).toEqual([TODAY, true]);
		pickDay(box, '2026-12-25');
		await settled();
		expect(popup.ready()).toBe(false);
		expect(saidBy(box).why).toContain('25 Dec 2026 has already passed.');
	});

	it('finds customers from two letters, and says so when the search fails', async () => {
		const { popup, customers, fixture, el } = render();
		const said = () => (fixture.detectChanges(), el.querySelector('#gc_promo_unread')?.textContent?.trim());
		popup.query.set(' m ');
		await popup.find();
		expect(customers.list).not.toHaveBeenCalled();
		expect(popup.found()).toEqual([]);
		popup.query.set('meera');
		await popup.find();
		expect(customers.list).toHaveBeenCalledWith({ q: 'meera', pageSize: 10 });
		expect(popup.name(popup.found()[0] as AdminCustomer)).toBe('Meera Sharma · meera@example.test');
		expect(popup.name({ displayName: 'Ravi', email: null, phone: '+91 98300 00000' } as AdminCustomer)).toBe(
			'Ravi · +91 98300 00000',
		);
		customers.list.mockReturnValueOnce(throwError(() => new Error('down')));
		await popup.find();
		expect([popup.found(), said()]).toEqual([[], 'list_unread']);
		await popup.find();
		expect([popup.found().length, said()]).toEqual([1, undefined]);
		customers.list.mockReturnValueOnce(throwError(() => new Error('down')));
		await popup.find();
		popup.query.set('m');
		await popup.find();
		expect(said()).toBeUndefined();
	});

	it('issues to a customer’s account, then shows the code once and closes with the card', async () => {
		const { popup, gateway, modal, fixture, el } = render();
		popup.amount.set(500);
		popup.reason.set('  Puja offer ');
		popup.customerId.set('c1');
		popup.expiresOn.set('2026-12-31');
		await popup.issue();
		expect(gateway.promotional).toHaveBeenCalledWith({
			amountINR: 500,
			reason: 'Puja offer',
			customerId: 'c1',
			recipientName: '',
			expiresOn: '2026-12-31',
		});
		expect(popup.code()).toBe('ABCD-2345-EFGH-7Q4R');
		fixture.detectChanges();
		expect(el.textContent).toContain('ABCD-2345-EFGH-7Q4R');
		const writeText = vi.fn(async () => undefined);
		vi.stubGlobal('navigator', { clipboard: { writeText } });
		await popup.copy();
		expect(writeText).toHaveBeenCalledWith('ABCD-2345-EFGH-7Q4R');
		vi.stubGlobal('navigator', {});
		await popup.copy();
		popup.done();
		expect(modal.close).toHaveBeenCalledWith({ card: { last4: 'PJ7D' }, code: 'ABCD2345EFGH7Q4R' });
	});

	it('issues a code to hand out, and says why when it is refused', async () => {
		const { popup, gateway } = render();
		popup.to.set('code');
		popup.customerId.set('c1');
		await popup.issue();
		expect(gateway.promotional).toHaveBeenCalledWith(expect.objectContaining({ customerId: null }));
		gateway.promotional.mockReturnValueOnce(throwError(() => new Error('refused')));
		popup.issued.set(null);
		await popup.issue();
		expect(popup.problem()).toBe('gc_promo_failed');
		gateway.promotional.mockReturnValueOnce(throwError(() => refusedGiftCard('gift_card_expiry_past')));
		await popup.issue();
		expect(popup.problem()).toBe('That last day has passed. Pick today or a later day.');
		expect(popup.busy()).toBe(false);
		expect(popup.code()).toBe('');
	});
});
