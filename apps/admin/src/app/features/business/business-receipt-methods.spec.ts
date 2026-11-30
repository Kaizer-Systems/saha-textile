import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { BusinessesGateway } from '@core/business/businesses.gateway';

import { BusinessReceiptPopup, receiptMethodOf } from './business-receipt-popup';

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

function popup(methods: () => unknown = () => of({ methods: METHODS })) {
	const gateway = { openOrders: vi.fn(() => of([])), recordReceipt: vi.fn(() => of({ id: 'led_1' })) };
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: BusinessesGateway, useValue: gateway },
			{ provide: PaymentMethodsGateway, useValue: { choices: vi.fn(methods) } },
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key, getActiveLang: () => 'en' } },
		],
	});
	TestBed.overrideComponent(BusinessReceiptPopup, { set: { imports: [], template: '' } });
	const page = TestBed.createComponent(BusinessReceiptPopup).componentInstance;
	return { page, gateway };
}

const business = { id: 'biz_1', legalName: 'Ganguly Stores' } as Business;

describe('the receipt’s method from Settings › Payment methods', () => {
	it('tells a cheque from a transfer, and keeps any other kind as it is', () => {
		expect(receiptMethodOf({ kind: 'bankTransfer', systemKey: 'cheque' })).toBe('cheque');
		expect(receiptMethodOf({ kind: 'bankTransfer', systemKey: null })).toBe('bankTransfer');
		expect(receiptMethodOf({ kind: 'card', systemKey: 'card' })).toBe('card');
	});

	it('lists the receipt’s methods, starts on the first usable one and asks which bank account', async () => {
		const { page, gateway } = popup();
		await page.start(business);
		expect(page.locale).toBe('en');
		expect(page.choices()?.map((m) => m.id)).toEqual(['pm_q', 'pm_bank', 'pm_cheque', 'pm_cash']);
		expect([page.methodId(), page.method()]).toEqual(['pm_bank', 'bankTransfer']);
		page.setAmount('5000');
		page.reference.set('UTR 1');
		expect(page.canSave()).toBe(false);
		page.instrumentId.set('bank_sbi');
		expect(page.canSave()).toBe(true);
		await page.save();
		expect(gateway.recordReceipt).toHaveBeenCalledWith(
			'biz_1',
			expect.objectContaining({ method: 'bankTransfer', methodId: 'pm_bank', instrumentId: 'bank_sbi' }),
		);
	});

	it('picks a cheque’s only account by itself, sends none for cash, and never a greyed or unknown method', async () => {
		const { page, gateway } = popup();
		await page.start(business);
		page.pickMethod('pm_cheque');
		const cheque = page.picked() as PaymentMethodChoice;
		expect([page.method(), page.onlyOne(cheque), page.instrumentOf(cheque)]).toEqual([
			'cheque',
			'bank_hdfc',
			'bank_hdfc',
		]);
		expect(page.onlyOne(METHODS[2] as PaymentMethodChoice)).toBeNull();
		page.pickMethod('pm_cash');
		page.setAmount('100');
		page.reference.set('cash');
		await page.save();
		expect(gateway.recordReceipt).toHaveBeenLastCalledWith(
			'biz_1',
			expect.objectContaining({ methodId: 'pm_cash', instrumentId: null }),
		);
		page.pickMethod('pm_q');
		expect(page.canSave()).toBe(false);
		page.pickMethod('pm_gone');
		expect([page.picked(), page.method()]).toEqual([null, 'upi']);
		expect(page.canSave()).toBe(false);
	});

	it('keeps the fixed list when the methods can’t be read', async () => {
		const { page, gateway } = popup(() => throwError(() => new Error('older API')));
		await page.start(business);
		expect(page.fromMethods()).toBe(false);
		page.setAmount('100');
		page.reference.set('UTR 2');
		await page.save();
		expect(gateway.recordReceipt).toHaveBeenCalledWith(
			'biz_1',
			expect.not.objectContaining({ methodId: expect.anything() }),
		);
	});
});
