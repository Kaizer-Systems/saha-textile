import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BusinessesGateway } from '@core/business/businesses.gateway';

import { BusinessReceiptPopup, receiptMethodOf } from './business-receipt-popup';
import { customerTdsSections } from './customer-tds.testing';

import type { Business, PaymentMethodChoice } from '@saha-textile/contracts';

/** A receipt on account taken by a Payment methods row (brief 26 revision 9, F4). */

const instrument = (id: string, off: 'no_bank' | null = null) => ({
	id,
	path: [id],
	places: [],
	bankAccount: true,
	off,
});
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
const METHODS: PaymentMethodChoice[] = [
	choice({ id: 'pm_cod', kind: 'cashOnDelivery' }),
	choice({ id: 'pm_q', kind: 'upi', off: 'no_bank' }),
	choice({
		id: 'pm_bank',
		kind: 'bankTransfer',
		systemKey: 'bankTransfer',
		label: 'into',
		instruments: [instrument('bank_hdfc'), instrument('bank_sbi'), instrument('bank_old', 'no_bank')],
	}),
	choice({
		id: 'pm_cheque',
		kind: 'bankTransfer',
		systemKey: 'cheque',
		label: 'into',
		instruments: [instrument('bank_hdfc')],
	}),
	choice({ id: 'pm_cash', kind: 'cash' }),
];

function popup() {
	const gateway = { openOrders: vi.fn(() => of([])), recordReceipt: vi.fn(() => of({ id: 'led_1' })) };
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: BusinessesGateway, useValue: gateway },
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key, getActiveLang: () => 'en' } },
			customerTdsSections(),
		],
	});
	TestBed.overrideComponent(BusinessReceiptPopup, { set: { imports: [], template: '' } });
	const page = TestBed.createComponent(BusinessReceiptPopup).componentInstance;
	// What its date box holds.
	page.receivedOn.set('2026-11-20');
	return { page, gateway };
}

const business = { id: 'biz_1', legalName: 'Ganguly Stores' } as Business;

describe('the receipt’s method from Settings › Payment methods', () => {
	it('tells a cheque from a transfer, and keeps any other kind as it is', () => {
		expect(receiptMethodOf({ kind: 'bankTransfer', systemKey: 'cheque' })).toBe('cheque');
		expect(receiptMethodOf({ kind: 'bankTransfer', systemKey: null })).toBe('bankTransfer');
		expect(receiptMethodOf({ kind: 'card', systemKey: 'card' })).toBe('card');
	});

	const pick = (method: PaymentMethodChoice | null, instrumentId: string | null, ready: boolean) => ({
		method,
		methodId: method?.id ?? null,
		instrumentId,
		ready,
	});

	it('follows the shared picker: the method follows its kind, and saves the row, its bank account and the place', async () => {
		const { page, gateway } = popup();
		await page.start(business);
		expect([page.choices(), page.fixedList()]).toEqual([undefined, false]);
		page.choices.set(METHODS);
		page.place.set('loc_b');
		page.onPick(pick(METHODS[2] as PaymentMethodChoice, null, false));
		expect(page.method()).toBe('bankTransfer');
		page.setAmount('5000');
		page.reference.set('UTR 1');
		expect(page.canSave()).toBe(false);
		page.onPick(pick(METHODS[2] as PaymentMethodChoice, 'bank_sbi', true));
		expect(page.canSave()).toBe(true);
		await page.save();
		expect(gateway.recordReceipt).toHaveBeenCalledWith(
			'biz_1',
			expect.objectContaining({
				method: 'bankTransfer',
				methodId: 'pm_bank',
				instrumentId: 'bank_sbi',
				placeLocationId: 'loc_b',
			}),
		);
	});

	it('tells a cheque by its row, sends no account for cash, and never a greyed or unknown method', async () => {
		const { page, gateway } = popup();
		await page.start(business);
		page.choices.set(METHODS);
		page.place.set(null);
		page.onPick(pick(METHODS[3] as PaymentMethodChoice, 'bank_hdfc', true));
		expect(page.method()).toBe('cheque');
		page.onPick(pick(METHODS[4] as PaymentMethodChoice, null, true));
		page.setAmount('100');
		page.reference.set('cash');
		await page.save();
		expect(gateway.recordReceipt).toHaveBeenLastCalledWith(
			'biz_1',
			expect.objectContaining({ method: 'cash', methodId: 'pm_cash', instrumentId: null, placeLocationId: null }),
		);
		page.onPick(pick(METHODS[1] as PaymentMethodChoice, null, false));
		expect(page.canSave()).toBe(false);
		page.onPick(pick(null, null, false));
		expect([page.chosen()?.method, page.method()]).toEqual([null, 'upi']);
		expect(page.canSave()).toBe(false);
	});

	it('keeps the fixed list when the methods can’t be read', async () => {
		const { page, gateway } = popup();
		await page.start(business);
		page.choices.set(null);
		expect([page.fromMethods(), page.fixedList()]).toEqual([false, true]);
		page.setAmount('100');
		page.reference.set('UTR 2');
		await page.save();
		expect(gateway.recordReceipt).toHaveBeenCalledWith(
			'biz_1',
			expect.not.objectContaining({ methodId: expect.anything(), placeLocationId: expect.anything() }),
		);
	});
});

describe('TDS the customer deducted (brief 26 revision 10, H7)', () => {
	const orders = [
		{ orderId: 'o1', orderNumber: 'ST-1', placedAt: '2026-10-01T05:00:00.000Z', dueOn: null, dueINR: 900 },
		{ orderId: 'o2', orderNumber: 'ST-2', placedAt: '2026-10-05T05:00:00.000Z', dueOn: null, dueINR: 500 },
	];

	it('settles the orders by the amount and the TDS, and sends the TDS with its section', async () => {
		const { page, gateway } = popup();
		gateway.openOrders.mockReturnValue(of(orders as never));
		await page.start(business);
		page.choices.set(null);
		page.setAmount('980');
		page.reference.set('UTR 3');
		page.setTds('20');
		// Nothing is saved with TDS before the day's sections are read.
		expect(page.canSave()).toBe(false);
		await vi.waitFor(() => {
			TestBed.tick();
			expect(page.tds.sections().map(({ code }) => code)).toEqual(['393', '393', '393']);
		});
		expect([page.tdsValue(), page.settlesValue()]).toEqual([20, 1_000]);
		expect(page.allocations().map((row) => row.value)).toEqual([900, 100]);
		page.tds.pick('professional_fees');
		expect(page.canSave()).toBe(true);
		await page.save();
		expect(gateway.recordReceipt).toHaveBeenCalledWith(
			'biz_1',
			expect.objectContaining({
				amountINR: 980,
				tdsDeducted: { amountINR: 20, section: '393', key: 'professional_fees' },
			}),
		);
		page.setTds('abc');
		expect([page.tdsValue(), page.canSave()]).toEqual([0, false]);
		page.setTds('');
		expect(page.canSave()).toBe(true);
		await page.save();
		expect(gateway.recordReceipt).toHaveBeenLastCalledWith(
			'biz_1',
			expect.not.objectContaining({ tdsDeducted: expect.anything() }),
		);
		// A split typed by hand stays when the TDS changes.
		page.setShare(1, '80');
		page.setTds('5');
		expect(page.allocations().map((row) => row.value)).toEqual([900, 80]);
	});
});
