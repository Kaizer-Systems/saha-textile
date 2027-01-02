import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BusinessesGateway } from '@core/business/businesses.gateway';

import { toBusinessRow } from './business-list';
import { BusinessReceiptPopup } from './business-receipt-popup';
import { customerTdsSections } from './customer-tds.testing';

import type { Business, BusinessListRow } from '@saha-textile/contracts';

/** A supplier whose details were never finished, and a receipt on account the books would not take. */

const translate = (key: string, params?: object) =>
	params && Object.keys(params).length ? `${key}:${JSON.stringify(params)}` : key;

describe('a supplier no bill can be entered for yet', () => {
	it('is marked in the list, beside its role', () => {
		const row = (supplierIncomplete: boolean) =>
			toBusinessRow(
				{
					id: 'biz_1',
					legalName: 'Test Weavers',
					tradeName: null,
					gstin: null,
					stateName: null,
					sellsToUs: true,
					supplierIncomplete,
					buysFromUs: false,
					zone: null,
					creditLimitINR: null,
					creditUsedINR: null,
					owesUsINR: 0,
					weOweINR: 0,
					standing: null,
					active: true,
				} as unknown as BusinessListRow,
				translate,
			).roles;
		expect(row(true)).toMatch(/biz_sells_to_us.*biz_supplier_incomplete/);
		expect(row(false)).not.toContain('biz_supplier_incomplete');
	});
});

describe('a receipt on account the books refuse', () => {
	async function receipt(refusal: object, answer = false) {
		const recordReceipt = vi
			.fn((_id: string, _write: { bookOn: string | null; receivedOn: string }): unknown => of({ id: 'led_1' }))
			.mockReturnValueOnce(throwError(() => ({ error: { issues: [refusal] } })));
		const modal = { close: vi.fn(), dismiss: vi.fn() };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: BusinessesGateway, useValue: { openOrders: vi.fn(() => of([])), recordReceipt } },
				{ provide: NgbActiveModal, useValue: modal },
				{
					provide: NgbModal,
					useValue: {
						open: vi.fn(() => ({ componentInstance: { start: vi.fn() }, result: Promise.resolve(answer) })),
					},
				},
				{ provide: TranslocoService, useValue: { translate, getActiveLang: () => 'en' } },
				customerTdsSections(),
			],
		});
		TestBed.overrideComponent(BusinessReceiptPopup, { set: { imports: [], template: '' } });
		const page = TestBed.createComponent(BusinessReceiptPopup).componentInstance;
		await page.start({ id: 'biz_1', legalName: 'Test Stores' } as Business);
		page.choices.set(null);
		page.setAmount('5000');
		page.reference.set('UTR 1');
		page.receivedOn.set('2026-11-20');
		await page.save();
		return { page, modal, recordReceipt };
	}
	const shut = {
		code: 'voucher_problem:period_locked',
		message: 'voucher_problem:period_locked',
		params: { bookOn: '2026-12-01' },
	};

	it('says why its own month could not take it when the first open day is declined, and stays open', async () => {
		const { page, modal, recordReceipt } = await receipt(shut);
		expect(page.error()).toBe('book_on_declined_period_locked');
		expect([page.busy(), recordReceipt.mock.calls.length]).toEqual([false, 1]);
		expect(modal.close).not.toHaveBeenCalled();
	});

	it('is booked on the first open day when that is accepted, keeping the day it was received', async () => {
		const { page, modal, recordReceipt } = await receipt(shut, true);
		expect(page.error()).toBeNull();
		expect(recordReceipt.mock.calls.map(([, write]) => [write.receivedOn, write.bookOn])).toEqual([
			['2026-11-20', null],
			['2026-11-20', '2026-12-01'],
		]);
		expect(modal.close).toHaveBeenCalledWith({ id: 'led_1' });
	});

	it('names what the books miss in words', async () => {
		const { page } = await receipt({ code: 'refused', message: 'money_lands_not_set:received_by_bank' });
		expect(page.error()).toBe('books_no_bank_received_by_bank');
	});
});
