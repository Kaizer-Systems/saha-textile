import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { ACTIVE_LOCALE } from '@core/i18n/active-locale';

import { CheckoutGiftCards } from './checkout-gift-cards';

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join(',')})` : key;

const render = (add = vi.fn(() => of({ cardId: 'gc_2', last4: '2KX9', amountINR: 5000, expiresOn: '2027-12-07' }))) => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: GiftCardsGateway, useValue: { add } },
			{ provide: TranslocoService, useValue: { translate: t } },
			{ provide: ACTIVE_LOCALE, useValue: 'en' },
		],
	});
	TestBed.overrideComponent(CheckoutGiftCards, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(CheckoutGiftCards);
	const step = fixture.componentInstance;
	const added = vi.fn();
	step.added.subscribe(added);
	return { step, add, added };
};

const typed = (value: string, inputType?: string) => {
	const input = document.createElement('input');
	input.value = value;
	const event = inputType ? new InputEvent('input', { inputType }) : new Event('input');
	Object.defineProperty(event, 'target', { value: input });
	return event;
};

describe('Checkout › Your gift cards and wallet: the gift card half (brief S3)', () => {
	it('names each card it draws from, with its day', () => {
		const { step } = render();
		const card = {
			lotId: 'l1',
			last4: '7Q4R',
			kind: 'loaded',
			orderNumber: null,
			amountINR: 2000,
			expiresOn: '2027-01-10',
		} as const;
		expect(step.drawTitle(card)).toBe('gc_card_ending(7Q4R)');
		const refund = { ...card, kind: 'refund', orderNumber: 'SO/26-27/000142', expiresOn: '2027-04-05' } as const;
		expect(step.drawTitle(refund)).toBe('gc_lot_refund_title(SO/26-27/000142)');
		expect(step.drawTitle({ ...refund, orderNumber: null })).toBe('gc_card_ending(7Q4R)');
		expect(step.chip(card).key).toBe('gc_chip_expires_in');
		expect(step.chip(refund)).toEqual({ tone: 'ok', key: 'gc_chip_usable_until', params: { day: '5 Apr' } });
		expect(step.use()).toBe(true);
		expect(step.rupees2(3200)).toBe('₹3,200.00');
	});

	it('formats the code as it is typed', () => {
		const { step } = render();
		step.typeCode(typed('k9tm4'));
		expect(step.code()).toBe('K9TM-4');
		step.typeCode(typed('K9TM', 'deleteContentBackward'));
		expect(step.code()).toBe('K9TM');
	});

	it('adds a code right there, ticks the balance and prices the order again', async () => {
		const { step, add, added } = render();
		await step.add();
		expect(add).not.toHaveBeenCalled();
		expect(step.said()?.words).toBe('gc_add_gift_card_code_wrong');
		step.use.set(false);
		step.code.set('K9TM-4WQ2-7Q4R-2KX9');
		await step.add();
		expect(add).toHaveBeenCalledWith({ code: 'K9TM-4WQ2-7Q4R-2KX9' });
		expect(step.said()).toEqual({ ok: true, words: 'gc_added(₹5,000,7 Dec 2027)' });
		expect(step.use()).toBe(true);
		expect(step.code()).toBe('');
		expect(added).toHaveBeenCalledOnce();
		step.adding.set(true);
		await step.add();
		expect(add).toHaveBeenCalledOnce();
	});

	it('says a wrong code in one plain line', async () => {
		const add = vi.fn(() =>
			throwError(() => ({ error: { error: { issues: [{ code: 'gift_card_code_wrong' }] } } })),
		);
		const { step, added } = render(add as never);
		step.code.set('AAAA-BBBB');
		await step.add();
		expect(step.said()).toEqual({ ok: false, words: 'gc_add_gift_card_code_wrong()' });
		expect(added).not.toHaveBeenCalled();
		expect(step.adding()).toBe(false);
	});
});
