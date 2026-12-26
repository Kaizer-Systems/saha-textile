import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CounterGateway } from '@core/counter/counter.gateway';

import { CounterPayment, type CounterPaymentStart } from './counter-payment';

import type { PaymentMethodChoice } from '@saha-textile/contracts';

/** Take payment's rows from Settings › Payment methods, with "Which" (brief 26 revision 9, F3). */

const GAR = { locationId: 'loc_gar', name: 'Gariahat store', sheetOpen: true } as CounterPaymentStart['store'];
const choice = (
	over: Partial<PaymentMethodChoice> & Pick<PaymentMethodChoice, 'id' | 'kind'>,
): PaymentMethodChoice => ({
	systemKey: null,
	name: { en: over.id, bn: '' },
	label: null,
	instruments: [],
	off: null,
	...over,
});
const instrument = (id: string, off: 'no_bank' | null = null) => ({
	id,
	path: [id],
	places: [],
	bankAccount: false,
	off,
});
const METHODS: PaymentMethodChoice[] = [
	choice({ id: 'pm_upi', kind: 'upi', label: 'paid_to', instruments: [instrument('phonepe')] }),
	choice({ id: 'pm_cash', kind: 'cash', name: { en: 'Cash', bn: 'ক্যাশ' } }),
	choice({
		id: 'pm_card',
		kind: 'card',
		label: 'machine',
		instruments: [instrument('plutus2'), instrument('plutus3'), instrument('mswipe', 'no_bank')],
	}),
	choice({ id: 'pm_bank', kind: 'bankTransfer', label: 'into' }),
];
const start = (patch: Partial<CounterPaymentStart> = {}): CounterPaymentStart => ({
	store: GAR,
	totalINR: 4000,
	taxableINR: 3809.52,
	gstINR: 190.48,
	pieces: 4,
	sale: {
		locationId: 'loc_gar',
		lines: [],
		buyer: { phone: '', name: '', address: '', gstin: '' },
		expectedTotalINR: 4000,
		salesmanEmployeeId: 'emp_sohini',
		requestKey: 'counter-9b1c',
	},
	methods: METHODS,
	...patch,
});

function popup() {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const gateway = { sell: vi.fn(() => of({ orderId: 'ord_1' })) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CounterPayment,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: CounterGateway, useValue: gateway },
		],
	});
	const fixture = TestBed.createComponent(CounterPayment);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, modal, gateway };
}

describe('Take payment from the store’s payment methods (F3)', () => {
	it('lists the counter’s methods in their order, starts in cash with the till open, and draws "Which"', () => {
		const { fixture, page } = popup();
		page.start(start());
		fixture.detectChanges();
		expect(page.fromMethods()).toBe(true);
		expect(page.methodRows().map((m) => m.id)).toEqual(['pm_upi', 'pm_cash', 'pm_card']);
		expect([page.entry('pm_cash').amount, page.handed()]).toEqual(['4000.00', '4000.00']);
		expect(page.locale).toBe('en');
		const element = fixture.nativeElement as HTMLElement;
		expect(element.querySelector('#counter_method_pm_upi')?.textContent).toContain('counter_only_one');
		expect(element.querySelectorAll('#counter_which_pm_card option')).toHaveLength(4);
		// K4 draws cash with a dash only: it goes into the till, never "its own bank" (browser check, 2 Dec).
		expect(element.querySelector('#counter_method_pm_cash')?.textContent).not.toContain('counter_posts_to_method');
		expect(element.textContent).toContain('counter_effect_stock');
		expect(page.booksWords()).toBe('counter_effect_books');
	});

	it('says one piece leaves, not "1 items"', () => {
		const { fixture, page } = popup();
		page.start(start({ pieces: 1 }));
		fixture.detectChanges();
		expect((fixture.nativeElement as HTMLElement).textContent).toContain('counter_effect_stock_one');
	});

	it('starts on the first usable method with the till closed, and on nothing when none is usable', () => {
		const closed = popup();
		closed.page.start(start({ store: { ...GAR, sheetOpen: false } }));
		expect([closed.page.entry('pm_upi').amount, closed.page.handed()]).toEqual(['4000.00', '']);
		const none = popup();
		none.page.start(
			start({
				store: { ...GAR, sheetOpen: false },
				methods: [choice({ id: 'pm_x', kind: 'card', off: 'no_bank' })],
			}),
		);
		expect(none.page.entry('pm_x').amount).toBe('');
		expect(none.page.canTake()).toBe(false);
	});

	it('picks the only usable machine by itself, needs a choice among several, and never takes a greyed one', () => {
		const { page } = popup();
		page.start(start());
		const [upi, , card] = page.methodRows() as PaymentMethodChoice[];
		expect(page.instrumentOf(upi as PaymentMethodChoice)).toBe('phonepe');
		expect(page.onlyOne(upi as PaymentMethodChoice)).toBe('phonepe');
		expect(page.instrumentOf(card as PaymentMethodChoice)).toBeNull();
		expect(page.onlyOne(card as PaymentMethodChoice)).toBeNull();
		page.setEntry('pm_cash', { amount: '' });
		page.setEntry('pm_card', { amount: '4000' });
		expect(page.canTake()).toBe(false);
		page.setEntry('pm_card', { instrumentId: 'plutus3', reference: ' 662104 ' });
		expect(page.instrumentOf(card as PaymentMethodChoice)).toBe('plutus3');
		expect(page.canTake()).toBe(true);
		// Revision 11 (K5): the store's default machine stands until another is picked; a greyed default never does.
		const withDefault = {
			...(card as PaymentMethodChoice),
			id: 'pm_card2',
			instruments: (card as PaymentMethodChoice).instruments.map((row, i) => ({ ...row, isDefault: i === 1 })),
		};
		expect(page.instrumentOf(withDefault)).toBe('plutus3');
		expect(page.booksWords()).toBe('counter_effect_books');
		const greyed = popup();
		greyed.page.start(
			start({
				methods: [choice({ id: 'pm_cash', kind: 'cash' }), choice({ id: 'pm_q', kind: 'upi', off: 'no_bank' })],
			}),
		);
		greyed.page.setEntry('pm_cash', { amount: '3000' });
		greyed.page.setEntry('pm_q', { amount: '1000' });
		expect(greyed.page.canTake()).toBe(false);
	});

	it('counts nothing while an amount or the cash handed isn’t a sum of money', () => {
		const { page } = popup();
		page.start(start());
		page.setEntry('pm_upi', { amount: 'abc' });
		expect(page.amounts()).toBeNull();
		page.setEntry('pm_upi', { amount: '' });
		page.handed.set('lots');
		expect(page.amounts()).toBeNull();
	});

	it('sells with a payment per row with an amount, naming its method and machine', async () => {
		const { page, gateway, modal } = popup();
		page.start(start());
		page.setEntry('pm_cash', { amount: '1000' });
		page.handed.set('1000');
		page.setEntry('pm_upi', { amount: '1000', reference: ' 4410 ' });
		page.setEntry('pm_card', { amount: '2000', instrumentId: 'plutus2', reference: '662104' });
		await page.take();
		expect(gateway.sell).toHaveBeenCalledWith(
			expect.objectContaining({
				payments: [
					{ method: 'upi', amountINR: 1000, reference: '4410', methodId: 'pm_upi', instrumentId: 'phonepe' },
					{ method: 'cash', amountINR: 1000, reference: '', methodId: 'pm_cash', instrumentId: null },
					{
						method: 'card',
						amountINR: 2000,
						reference: '662104',
						methodId: 'pm_card',
						instrumentId: 'plutus2',
					},
				],
				cashHandedINR: 1000,
			}),
		);
		expect(modal.close).toHaveBeenCalled();
	});

	it('keeps the fixed rows when the methods couldn’t be read', () => {
		const { page } = popup();
		page.start(start({ methods: null }));
		expect(page.fromMethods()).toBe(false);
		expect(page.cash()).toBe('4000.00');
		page.start(start({ methods: undefined }));
		expect(page.methodRows()).toEqual([]);
	});
});
