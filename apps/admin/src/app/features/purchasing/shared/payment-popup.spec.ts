// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { SelfInvoicesGateway } from '@core/accounts/self-invoices.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { PURCHASE_REFUSALS, refusedPurchase } from '@core/purchasing/purchase-refusals.testing';

import { PaymentPopup } from './payment-popup';

/** Record a payment (p11), saved with its own payment voucher (accounts brief D4, decision D5). */

const bill = {
	id: 'e1',
	number: 'PE/26-27/00031',
	billNumber: 'NWC/2241',
	totalINR: 48_400,
	paidINR: 0,
	leftINR: 48_400,
};

type Lang = keyof typeof PURCHASE_REFUSALS;

function setup(options: { picked?: unknown; fail?: boolean; lang?: Lang } = {}) {
	const close = vi.fn();
	const pay = vi.fn(() =>
		options.fail
			? throwError(() => refusedPurchase('overpayment', { leftINR: 8_400 }, 'amountINR'))
			: of({ entry: { id: 'e1' }, voucher: { number: 'PV/26-27/000006' } }),
	);
	const picker = { start: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			PaymentPopup,
			TranslocoTestingModule.forRoot({
				langs: PURCHASE_REFUSALS,
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: options.lang ?? 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			{ provide: NgbActiveModal, useValue: { close, dismiss: vi.fn() } },
			{
				provide: NgbModal,
				useValue: {
					open: () => ({
						componentInstance: picker,
						result:
							options.picked === 'dismissed'
								? Promise.reject(new Error('dismissed'))
								: Promise.resolve(options.picked ?? null),
					}),
				},
			},
			{ provide: SelfInvoicesGateway, useValue: { payPurchaseEntry: pay } },
		],
	});
	const popup = TestBed.createComponent(PaymentPopup).componentInstance;
	return { popup, pay, close, picker };
}

describe('Record a payment with its voucher (D4)', () => {
	it('needs a bill, a good amount and a day before it saves', async () => {
		const { popup, pay } = setup();
		expect([popup.bill(), popup.leftText(), popup.canSave(), popup.amountProblem()]).toEqual([
			null,
			'₹0',
			false,
			null,
		]);
		popup.amount.set('5');
		expect(popup.amountProblem()).toBeNull();
		await popup.save();
		expect(pay).not.toHaveBeenCalled();
		popup.start([]);
		expect([popup.billId(), popup.amount()]).toEqual(['', '']);
		popup.start([bill]);
		expect([popup.amount(), popup.leftText(), popup.canSave()]).toEqual(['48400', '₹48,400', false]);
		popup.paidOn.set('2026-11-24');
		expect(popup.canSave()).toBe(true);
		popup.amount.set('99999');
		expect(popup.amountProblem()).toBe('payment_amount_over');
		popup.amount.set('abc');
		expect(popup.amountProblem()).toBe('payment_amount_invalid');
		await popup.save();
		expect(pay).not.toHaveBeenCalled();
		popup.amount.set('0');
		expect(popup.amountProblem()).toBe('payment_amount_invalid');
		popup.amount.set('100');
		popup.paidOn.set('');
		expect(popup.canSave()).toBe(false);
		popup.paidOn.set('2026-11-24');
		popup.saving.set(true);
		expect(popup.canSave()).toBe(false);
	});

	it('saves through the voucher endpoint with the proof picked from Media, and closes with the entry', async () => {
		const { popup, pay, close, picker } = setup({ picked: [{ assetId: 'ast_1', name: 'utr.png' }] });
		popup.start([bill], 'e1');
		popup.paidOn.set('2026-11-24');
		await popup.pickProof();
		expect(picker.start).toHaveBeenCalledWith(expect.objectContaining({ accept: 'any', max: 1 }));
		expect(popup.proof()).toMatchObject({ assetId: 'ast_1' });
		popup.reference.set('  ');
		await popup.save();
		expect(pay).toHaveBeenCalledWith(
			'e1',
			expect.objectContaining({ amountINR: 48_400, reference: null, proofAssetId: 'ast_1' }),
		);
		expect(close).toHaveBeenCalledWith({ id: 'e1' });
		for (const picked of [[], 'dismissed']) {
			const other = setup({ picked });
			await other.popup.pickProof();
			expect(other.popup.proof()).toBeNull();
		}
	});

	it.each<[Lang, string]>([
		['en', 'Only ₹8,400 is left to pay on this bill.'],
		['bn', 'এই বিলে আর মাত্র ₹8,400 দেওয়া বাকি।'],
	])('keeps a refusal in the popup, in words: %s', async (lang, said) => {
		const { popup, close } = setup({ fail: true, lang });
		popup.start([bill]);
		popup.paidOn.set('2026-11-24');
		await popup.save();
		expect([popup.error(), popup.saving()]).toEqual([said, false]);
		expect(close).not.toHaveBeenCalled();
	});
});
