import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { ErrorService } from '@data-access/services/error.service';

import { SETUP_NAMED, SETUP_PAGES, pageCallWords, pageProblem, pageWords } from './page-refusals';
import { refusedStep, said } from './refused-screen.testing';

/** A refused step on a business, a price zone, a coupon or the order settings is said in the reader's language. */

const admin = (lang: 'en' | 'bn') => ({
	translate: (key: string, params?: Record<string, unknown>) => said(lang, key, params),
	getActiveLang: () => lang,
});
const page = (lang: 'en' | 'bn', error: unknown) => pageProblem(error, admin(lang) as never, SETUP_PAGES);

/** What the services send, and how both languages say it. */
const SAID: [error: ReturnType<typeof refusedStep>, en: string, bn: string][] = [
	[
		refusedStep('zone_in_use', { businesses: 3 }),
		'3 business(es) use this zone. Give them another zone first, then delete it.',
		'3টি ব্যবসা এই জোনে আছে। আগে তাদের অন্য জোন দিন, তারপর মুছুন।',
	],
	[
		refusedStep('zone_rule_problems', { rule: 'r1', problem: 'value_missing', mistakes: 2 }),
		'The rules have mistakes (2), each marked on its rule. Put them right, then try again.',
		'নিয়মে 2টা ভুল আছে, প্রতিটা তার নিয়মে দাগ দেওয়া আছে। ঠিক করে আবার চেষ্টা করুন।',
	],
	[
		refusedStep('coupon_code_taken', { code: 'WEDDING10' }),
		'Another coupon already has the code WEDDING10. Choose another.',
		'WEDDING10 কোডটা আর একটা কুপনে আছে। অন্য কোড দিন।',
	],
	[
		refusedStep('supplier_has_documents', { business: 'Roy Textiles' }),
		'Roy Textiles has purchase papers, so it stays marked “Sells to us”. Mark it inactive instead.',
		'Roy Textiles-এর ক্রয়ের কাগজ আছে, তাই “আমাদের কাছে বিক্রি করে” চালুই থাকবে। তার বদলে চালু নেই করে দিন।',
	],
];

/** The codes said without a value, each as its service sends it. */
const PLAIN = [
	'business_not_found',
	'coupon_not_found',
	'cost_permission_needed',
	'document_missing',
	'document_not_printable',
	'not_a_customer',
	'paypal_cancel_charge_super_admin_only',
	'product_variant_missing',
	'revision_required',
	'use_bulk_delete',
	'zone_assign_forbidden',
	'zone_not_found',
	'zone_system',
	'zone_unknown',
];

describe.each(['en', 'bn'] as const)('why a step on the order set-up pages was refused, in %s', (lang) => {
	it('says it with its figures and names', () => {
		expect(SAID.map(([error]) => page(lang, error))).toEqual(SAID.map(([, en, bn]) => (lang === 'en' ? en : bn)));
		const code = { code: 'WHOLESALE' };
		expect(page(lang, refusedStep('zone_code_taken', code))).toBe(
			said(lang, 'setup_problem_zone_code_taken', code),
		);
	});

	it('says every other code of these services, those another screen worded first in its words', () => {
		for (const code of PLAIN) {
			const words = page(lang, refusedStep(code));
			expect([code, words]).toEqual([code, said(lang, `setup_problem_${code}`)]);
			expect(words).not.toMatch(/setup_problem_|\{\{/);
		}
		for (const [code, key] of Object.entries(SETUP_NAMED)) {
			const words = page(lang, refusedStep(code, { country: 'France' }));
			expect([code, words]).toEqual([code, said(lang, key, { country: 'France' })]);
			expect(words).not.toBe(key);
		}
	});

	it('says the place guard’s, the books’ and, for a business that sells to us, the purchases’', () => {
		expect(page(lang, refusedStep('location_out_of_scope'))).toBe(
			said(lang, 'location_problem_location_out_of_scope'),
		);
		expect(page(lang, refusedStep('voucher_problem:period_locked', {}, 'voucher_problem:period_locked'))).toBe(
			said(lang, 'accounts_problem_period_locked'),
		);
		expect(page(lang, refusedStep('gstin_invalid'))).toBe(said(lang, 'pur_problem_gstin_invalid'));
	});

	it('shows the API’s sentence for a code it doesn’t know, and says that it didn’t work when there is none', () => {
		expect(page(lang, refusedStep('brand_new_code'))).toBe('In English');
		expect(page(lang, refusedStep('brand_new_code', {}, 'brand_new_code'))).toBe(said(lang, 'ord_action_failed'));
		expect(page(lang, { status: 0 })).toBe(said(lang, 'ord_action_failed'));
		expect(pageWords({ status: 0 }, admin(lang) as never, SETUP_PAGES)).toBeNull();
	});

	it('is said by the general notice for the calls to these pages only', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [{ provide: TranslocoService, useValue: admin(lang) }] });
		const service = TestBed.inject(ErrorService);
		const notice = (path: string, error: object) =>
			service.getClientErrorMessage({ ...error, url: `/api/v1/admin/${path}` });
		for (const [path, code] of [
			['zones', 'zone_unknown'],
			['zones/zone_1', 'zone_not_found'],
			['coupons?page=1', 'cost_permission_needed'],
			['coupons/cpn_1', 'coupon_not_found'],
			['order-settings', 'paypal_cancel_charge_super_admin_only'],
			['businesses/biz_1', 'business_not_found'],
			['businesses/biz_1/documents/rcpt_1/pdf', 'document_missing'],
			['businesses/biz_1/balances', 'business_not_found'],
		] as const)
			expect([path, notice(path, refusedStep(code))]).toEqual([path, said(lang, `setup_problem_${code}`)]);
		expect(notice('businesses/biz_1/receipts', refusedStep('business_not_found'))).toBe('In English');
		// A number refused while a document is posted: said on whatever page posts it.
		expect(
			notice('expense-bills/eb_1/post', refusedStep('number_already_issued', { number: 'TI/26-27/000014' })),
		).toBe(said(lang, 'doc_numbering_err_number_already_issued', { number: 'TI/26-27/000014' }));
		expect(pageCallWords(null, admin(lang) as never)).toBeNull();
	});
});
