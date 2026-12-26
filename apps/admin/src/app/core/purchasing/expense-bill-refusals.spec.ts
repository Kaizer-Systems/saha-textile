import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { refusedStep, said } from '@core/accounts/refused-screen.testing';
import { ErrorService } from '@data-access/services/error.service';

import { EXPENSE_BILL, purchaseRefusal } from './purchase-refusal';

/** A refused step on an expense bill, its payment, or money paid in advance is said in the reader's language. */

/** What the services send, and how both languages say it. */
const SAID: [error: ReturnType<typeof refusedStep>, en: string, bn: string][] = [
	[
		refusedStep('supplier_prepaid_already_used', { dateOn: '2026-11-30', amountINR: 1250 }),
		'₹1,250 was already moved as used on 30 Nov 2026 from this box. Close it and check before moving more.',
		'এই বাক্স থেকে 30 Nov 2026 তারিখে ₹1,250 আগেই ব্যবহার হিসেবে তোলা হয়েছে। বন্ধ করে দেখে নিন, তারপর আরও তুলুন।',
	],
	[
		refusedStep('expense_bill_rate_needed', { currency: 'USD' }),
		'Type the rate for this bill: how many rupees 1 USD is.',
		'এই বিলের রেট লিখুন: 1 USD কত টাকা।',
	],
	[
		refusedStep('gst_rate_not_in_force', { rate: 12, dayOn: '2026-11-20', rates: '5%, 18%, 40%' }),
		"12% isn't a GST rate on 20 Nov 2026. That day's rates: 5%, 18%, 40%.",
		'20 Nov 2026 তারিখে 12% বলে কোনো GST হার নেই। সেদিনের হার: 5%, 18%, 40%।',
	],
	[
		refusedStep('overpayment', { leftINR: 4200 }),
		'Only ₹4,200 is left to pay on this bill.',
		'এই বিলে আর মাত্র ₹4,200 দেওয়া বাকি।',
	],
];

/** Codes with no figure of their own, and the key each is said by. */
const NAMED: [code: string, key: string][] = [
	['expense_bill_rupees_in_india', 'eb_problem_expense_bill_rupees_in_india'],
	['expense_bill_not_found', 'eb_problem_expense_bill_not_found'],
	['expense_bill_paid', 'eb_problem_expense_bill_paid'],
	['bill_register_unavailable', 'pur_problem_part_not_set_up'],
	['cash_limit_unavailable', 'pur_problem_part_not_set_up'],
	['tds_unavailable', 'pur_problem_part_not_set_up'],
];

describe.each(['en', 'bn'] as const)('why a step on an expense bill was refused, in %s', (lang) => {
	const transloco = {
		translate: (key: string, params?: Record<string, unknown>) => said(lang, key, params),
		getActiveLang: () => lang,
	};
	const page = (error: unknown) => purchaseRefusal(error, transloco as never, EXPENSE_BILL);

	it('says it with its rupees, days, rates and currency', () => {
		expect(SAID.map(([error]) => page(error))).toEqual(SAID.map(([, en, bn]) => (lang === 'en' ? en : bn)));
		const abroad = { currency: 'USD' };
		expect(page(refusedStep('expense_bill_tds_abroad_waits', abroad))).toBe(
			said(lang, 'eb_problem_expense_bill_tds_abroad_waits', abroad),
		);
	});

	it('says every other one by its own words, and a part of the server that isn’t running by the shared ones', () => {
		for (const [code, key] of NAMED) {
			expect([code, page(refusedStep(code))]).toEqual([code, said(lang, key)]);
			expect(page(refusedStep(code))).not.toBe(key);
		}
	});

	it('is said by the general notice for the calls to these pages', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [{ provide: TranslocoService, useValue: transloco }] });
		const service = TestBed.inject(ErrorService);
		const notice = (path: string, code: string) =>
			service.getClientErrorMessage({ ...refusedStep(code), url: `/api/v1/admin/${path}` } as never);
		expect(notice('expense-bills/eb_9', 'expense_bill_not_found')).toBe(
			said(lang, 'eb_problem_expense_bill_not_found'),
		);
		expect(notice('suppliers/sup_9/prepayments', 'supplier_unknown')).toBe(
			said(lang, 'eb_problem_supplier_unknown'),
		);
		// A supplier's own page keeps the purchases' words.
		expect(notice('suppliers/sup_9', 'supplier_not_found')).toBe(said(lang, 'pur_problem_supplier_not_found'));
	});
});
