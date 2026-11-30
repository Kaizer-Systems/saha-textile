import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PAYMENT_KIND_ICON, PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';

import { PAYMENT_INSTRUMENT_KEY, PaymentMethodPickerComponent, type PaymentPick } from './payment-method-picker';

import type { PaymentMethodChoice } from '@saha-textile/contracts';

/**
 * Brief 26 revision 9 (F4), wallet brief version 3 and revision 11 (L2, Q-b, Q-d): the shared method cards and the
 * machine, QR code or bank list, for where the payment was taken.
 */

const instrument = (id: string, extra: { off?: 'no_bank' | null; isDefault?: boolean } = {}) => ({
	id,
	path: ['Pine Labs', id],
	places: [],
	bankAccount: false,
	off: extra.off ?? null,
	...(extra.isDefault ? { isDefault: true } : {}),
});

const METHODS = [
	{ id: 'pm_cash', kind: 'cash', name: { en: 'Cash', bn: 'ক্যাশ' }, label: null, instruments: [], off: null },
	{ id: 'pm_q', kind: 'upi', name: { en: 'Paytm', bn: '' }, label: 'paid_to', instruments: [], off: 'no_bank' },
	{
		id: 'pm_upi',
		kind: 'upi',
		name: { en: 'UPI', bn: '' },
		label: 'paid_to',
		instruments: [instrument('qr')],
		off: null,
	},
	{
		id: 'pm_card',
		kind: 'card',
		name: { en: 'Card', bn: 'কার্ড' },
		label: 'machine',
		instruments: [instrument('plutus1'), instrument('plutus2'), instrument('mswipe', { off: 'no_bank' })],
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
] as unknown as PaymentMethodChoice[];

@Component({
	imports: [PaymentMethodPickerComponent],
	template: `
		<app-payment-method-picker
			screen="recordPayment"
			idPrefix="pay"
			[kinds]="kinds"
			[place]="place()"
			[cards]="cards()"
			[(methodId)]="methodId"
			[(instrumentId)]="instrumentId"
			(listed)="listed.push($event)"
			(pickChange)="picks.push($event)"
		/>
	`,
})
class Host {
	readonly kinds = ['upi', 'card', 'bankTransfer'];
	readonly place = signal<string | null | undefined>(undefined);
	readonly cards = signal(true);
	readonly methodId = signal('');
	readonly instrumentId = signal('');
	readonly listed: (PaymentMethodChoice[] | null)[] = [];
	readonly picks: PaymentPick[] = [];
}

function setup(options: { methods?: unknown[] | 'fails'; lang?: string } = {}) {
	const choices = vi.fn(() =>
		options.methods === 'fails'
			? throwError(() => new Error('older API'))
			: of({ methods: options.methods ?? METHODS }),
	);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			Host,
			TranslocoTestingModule.forRoot({
				langs: { en: {}, bn: {} },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: options.lang ?? 'en' },
			}),
		],
		providers: [{ provide: PaymentMethodsGateway, useValue: { choices } }],
	});
	const fixture = TestBed.createComponent(Host);
	const host = fixture.componentInstance;
	fixture.detectChanges();
	const picker = fixture.debugElement.children[0]?.componentInstance as PaymentMethodPickerComponent;
	const settle = async () => {
		for (let i = 0; i < 3; i++) {
			fixture.detectChanges();
			await fixture.whenStable();
			// The gateways answer through a few promise turns; a macrotask lets them all land.
			await new Promise((done) => setTimeout(done));
		}
		fixture.detectChanges();
	};
	const element = fixture.nativeElement as HTMLElement;
	return { fixture, host, picker, choices, settle, element };
}

afterEach(() => {
	localStorage.clear();
	vi.restoreAllMocks();
});

describe('the shared payment method picker', () => {
	it('waits for the place, then lists that place’s methods of this screen’s kinds and starts on the first usable one', async () => {
		const { host, picker, choices, settle, element } = setup();
		await settle();
		expect(choices).not.toHaveBeenCalled();
		host.place.set('loc_b');
		await settle();
		expect(choices).toHaveBeenCalledWith({ screen: 'recordPayment', locationId: 'loc_b' });
		expect(host.listed.at(-1)?.map((m) => m.id)).toEqual(['pm_q', 'pm_upi', 'pm_card', 'pm_bank']);
		expect(host.methodId()).toBe('pm_upi');
		// UPI's only QR code is shown, not asked, and stands for the choice.
		expect(element.textContent).toContain('counter_only_one');
		expect(picker.onlyOne(METHODS[2] as PaymentMethodChoice)).toBe('Pine Labs › qr');
		expect(host.picks.at(-1)).toMatchObject({ methodId: 'pm_upi', instrumentId: 'qr', ready: true });
		// Not at a store: no store sent.
		host.place.set(null);
		await settle();
		expect(choices).toHaveBeenLastCalledWith({ screen: 'recordPayment', locationId: undefined });
	});

	it('draws a card per method, greys one without a bank, and asks which machine before it is ready', async () => {
		const { host, picker, settle, element } = setup();
		host.place.set('loc_b');
		await settle();
		const radios = element.querySelectorAll<HTMLInputElement>('[name="pay_method"]');
		expect(radios).toHaveLength(4);
		expect(radios[0]?.disabled).toBe(true);
		expect(element.querySelector('[for="pay_method_pm_card"] i')?.className).toContain(PAYMENT_KIND_ICON['card']);
		radios[2]?.dispatchEvent(new Event('change'));
		await settle();
		expect(host.methodId()).toBe('pm_card');
		const buttons = element.querySelectorAll<HTMLButtonElement>('#pay_instrument button');
		expect(buttons).toHaveLength(3);
		expect(buttons[2]?.disabled).toBe(true);
		expect(host.picks.at(-1)).toMatchObject({ methodId: 'pm_card', instrumentId: null, ready: false });
		buttons[1]?.click();
		await settle();
		expect(host.instrumentId()).toBe('plutus2');
		expect(host.picks.at(-1)).toMatchObject({ methodId: 'pm_card', instrumentId: 'plutus2', ready: true });
		expect(JSON.parse(localStorage.getItem(PAYMENT_INSTRUMENT_KEY) ?? '{}')).toEqual({
			'loc_b:pm_card': 'plutus2',
		});
		// Choosing the method again starts its list afresh, from the last one used here.
		picker.choose('pm_card');
		await settle();
		expect(host.instrumentId()).toBe('');
		expect(picker.shown()).toBe('plutus2');
		// A greyed method is never ready; a method with nothing inside needs no instrument.
		picker.choose('pm_q');
		await settle();
		expect(host.picks.at(-1)).toMatchObject({ methodId: 'pm_q', ready: false });
		picker.choose('pm_bank');
		await settle();
		expect(host.picks.at(-1)).toMatchObject({ methodId: 'pm_bank', instrumentId: null, ready: true });
		picker.choose('pm_gone');
		await settle();
		expect(host.picks.at(-1)).toEqual({ method: null, methodId: null, instrumentId: null, ready: false });
	});

	it('preselects this person’s last machine here, else the store’s default, else nothing; the online list keeps its own', async () => {
		const withDefault = METHODS.map((m) =>
			m.id === 'pm_card'
				? {
						...m,
						instruments: [
							instrument('plutus1'),
							instrument('plutus2', { isDefault: true }),
							instrument('mswipe', { off: 'no_bank' }),
						],
					}
				: m,
		);
		localStorage.setItem(
			PAYMENT_INSTRUMENT_KEY,
			JSON.stringify({ 'loc_b:pm_card': 'mswipe', 'online:pm_card': 'plutus1' }),
		);
		const { host, picker, settle, element } = setup({ methods: withDefault });
		host.place.set('loc_b');
		await settle();
		picker.choose('pm_card');
		await settle();
		// The last one here is greyed now, so the store's default stands.
		expect(picker.shown()).toBe('plutus2');
		expect(element.textContent).toContain('pm_default_here');
		host.place.set(null);
		await settle();
		expect(host.methodId()).toBe('pm_card');
		expect(picker.shown()).toBe('plutus1');
		picker.chooseInstrument(withDefault[3] as PaymentMethodChoice, 'plutus2');
		expect(JSON.parse(localStorage.getItem(PAYMENT_INSTRUMENT_KEY) ?? '{}')).toMatchObject({
			'online:pm_card': 'plutus2',
		});
	});

	it('reads a kept list that is not a list as none, and works on in a window that keeps nothing', async () => {
		for (const kept of ['not json', '"text"', 'null']) {
			localStorage.setItem(PAYMENT_INSTRUMENT_KEY, kept);
			const { host, picker, settle } = setup();
			host.place.set('loc_b');
			await settle();
			picker.choose('pm_card');
			await settle();
			expect(picker.shown()).toBeNull();
		}
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('private window');
		});
		const { host, picker, settle } = setup();
		host.place.set('loc_b');
		await settle();
		picker.chooseInstrument(METHODS[3] as PaymentMethodChoice, 'plutus1');
		expect(host.instrumentId()).toBe('plutus1');
	});

	it('keeps a method still offered where the place changes, and gives way to the first usable one otherwise', async () => {
		const { host, choices, settle } = setup();
		host.place.set('loc_b');
		await settle();
		host.methodId.set('pm_card');
		await settle();
		host.place.set('loc_c');
		await settle();
		expect(host.methodId()).toBe('pm_card');
		choices.mockReturnValue(of({ methods: [METHODS[0], METHODS[1], METHODS[4]] }));
		host.place.set('loc_d');
		await settle();
		expect(host.methodId()).toBe('pm_bank');
		choices.mockReturnValue(of({ methods: [METHODS[1]] }));
		host.place.set('loc_e');
		await settle();
		expect(host.methodId()).toBe('');
	});

	it('leaves the method to a screen that draws its own cards, and lists nothing when the methods can’t be read', async () => {
		const own = setup();
		own.host.cards.set(false);
		own.host.place.set('loc_b');
		await own.settle();
		expect(own.host.methodId()).toBe('');
		expect(own.element.querySelectorAll('[name="pay_method"]')).toHaveLength(0);
		own.host.methodId.set('pm_upi');
		await own.settle();
		expect(own.host.picks.at(-1)).toMatchObject({ methodId: 'pm_upi', instrumentId: 'qr', ready: true });
		const down = setup({ methods: 'fails' });
		down.host.place.set('loc_b');
		await down.settle();
		expect(down.host.listed.at(-1)).toBeNull();
		expect(down.picker.choices()).toBeNull();
		expect(down.host.methodId()).toBe('');
	});

	it('says why a card is greyed, else how its kind is taken, a cheque by its number', () => {
		const { picker } = setup();
		const cheque = { ...(METHODS[4] as PaymentMethodChoice), systemKey: 'cheque' } as PaymentMethodChoice;
		expect([
			picker.helpKey(METHODS[1] as PaymentMethodChoice),
			picker.helpKey(METHODS[4] as PaymentMethodChoice),
			picker.helpKey(cheque),
		]).toEqual(['pm_off_no_bank', 'pm_card_help_bankTransfer', 'pm_card_help_cheque']);
	});

	it('names each method in the admin’s language, in English when it has no name in it', async () => {
		const { host, picker, settle, element } = setup({ lang: 'bn' });
		host.place.set('loc_b');
		await settle();
		expect(picker.locale).toBe('bn');
		expect(element.querySelector('[for="pay_method_pm_card"]')?.textContent).toContain('কার্ড');
		expect(element.querySelector('[for="pay_method_pm_bank"]')?.textContent).toContain('Bank transfer');
	});
});
