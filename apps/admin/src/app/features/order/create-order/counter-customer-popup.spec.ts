import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { describe, expect, it, vi } from 'vitest';

import { CounterCustomerPopup } from './counter-customer-popup';

/** Picture 12: "+ Add customer" at the counter takes a phone and a name only, for this bill. */

function open() {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CounterCustomerPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [{ provide: NgbActiveModal, useValue: modal }],
	});
	const fixture = TestBed.createComponent(CounterCustomerPopup);
	fixture.detectChanges();
	return { fixture, popup: fixture.componentInstance, modal, el: fixture.nativeElement as HTMLElement };
}

const type = (el: HTMLElement, id: string, value: string) => {
	const input = el.querySelector(`#${id}`) as HTMLInputElement;
	input.value = value;
	input.dispatchEvent(new Event('input'));
};

describe('Add customer at the counter (picture 12)', () => {
	it('says what is missing only after Submit, and closes with the name and phone', async () => {
		const { fixture, popup, modal, el } = open();
		// The form registers its fields a moment after it shows.
		await fixture.whenStable();
		expect(el.querySelector('.invalid-feedback')).toBeNull();
		(el.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));
		fixture.detectChanges();
		expect(modal.close).not.toHaveBeenCalled();
		expect(el.textContent).toContain('name_is_required');
		expect(el.textContent).toContain('phone_number_is_required');
		type(el, 'counter_customer_name', '  Ritu Agarwal ');
		type(el, 'counter_customer_phone', '98300');
		fixture.detectChanges();
		popup.save();
		fixture.detectChanges();
		expect(el.textContent).toContain('counter_problem_counter_phone_unreadable');
		expect(modal.close).not.toHaveBeenCalled();
		type(el, 'counter_customer_phone', '+91 98300 12345');
		popup.save();
		expect(modal.close).toHaveBeenCalledWith({ name: 'Ritu Agarwal', phone: '+91 98300 12345' });
	});

	it.each([
		['98300 12345', true],
		['৯৮৩০০ ১২৩৪৫', true],
		['+44 7700 900123', true],
		// Without its +, a number of another country can't be told from an Indian one with digits too many.
		['44 7700 900123', false],
		['98300 1234', false],
	])('takes %s as the sale does: %s', (phone, taken) => {
		const { popup, modal } = open();
		popup.name.set('Ritu');
		popup.phone.set(phone);
		popup.save();
		expect(modal.close).toHaveBeenCalledTimes(taken ? 1 : 0);
	});

	it('refuses letters in the phone, and closes without a buyer on Cancel or the cross', () => {
		const { popup, modal, el } = open();
		popup.name.set('Ritu');
		popup.phone.set('98300abcde12');
		popup.save();
		expect(modal.close).not.toHaveBeenCalled();
		(el.querySelector('#counter_customer_cancel button, #counter_customer_cancel') as HTMLElement).click();
		(el.querySelector('#counter_customer_close button, #counter_customer_close') as HTMLElement).click();
		expect(modal.dismiss).toHaveBeenCalledTimes(2);
	});
});
