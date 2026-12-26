import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { ErrorService } from '@data-access/services/error.service';

import { fieldRefusals, issueRefusal, purchaseCallWords, purchaseRefusal } from './purchase-refusal';
import { PURCHASE_REFUSALS, refusedPurchase } from './purchase-refusals.testing';

/** A refused step of purchases and stock is said in the reader's language, with its figures (S63, parts 1 and 2). */

function words(lang: 'en' | 'bn') {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: PURCHASE_REFUSALS,
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
	});
	const transloco = TestBed.inject(TranslocoService);
	transloco.setActiveLang(lang);
	return {
		transloco,
		page: (error: unknown, own?: string) => purchaseRefusal(error, transloco, own),
		notice: (error: object, url?: string) =>
			TestBed.inject(ErrorService).getClientErrorMessage({ ...error, ...(url ? { url } : {}) }),
	};
}

/** What the services send for each kind of figure, and how both languages say it. */
const SAID: [error: ReturnType<typeof refusedPurchase>, en: string, bn: string][] = [
	[
		refusedPurchase('settle_too_much', { openINR: 1550 }),
		'Only ₹1,550 is still open on this return.',
		'এই ফেরতে আর মাত্র ₹1,550 মেটানো বাকি।',
	],
	[
		refusedPurchase('total_mismatch', { linesINR: 47_188, printedINR: 47_200, apartINR: 12 }),
		'The lines come to ₹47,188 and the bill says ₹47,200: ₹12 apart. Check the lines and the printed total.',
		'সারিগুলোর যোগফল ₹47,188, বিলে আছে ₹47,200: তফাত ₹12। সারি আর ছাপা মোট মিলিয়ে দেখুন।',
	],
	[
		refusedPurchase('books_closed', { closedOn: '2026-11-30', dayOn: '2026-11-22' }),
		'The books are closed up to 30 Nov 2026, so nothing can be dated 22 Nov 2026.',
		'30 Nov 2026 পর্যন্ত খাতা বন্ধ, তাই 22 Nov 2026 তারিখে কিছু তোলা যাবে না।',
	],
	[
		refusedPurchase('goods_check_sum', { countedQty: 98, billedQty: 100, soldBy: 'metre' }, 'l1'),
		'Good, damaged and missing come to 9.8 m, and the bill says 10.0 m.',
		'বিলে আছে 10.0 মি., কিন্তু ভালো, খারাপ আর কম আসা মিলিয়ে 9.8 মি. হচ্ছে।',
	],
	[
		refusedPurchase('stock_short_here', {
			place: 'Burrabazar',
			sku: 'ST-BAN-0412',
			soldBy: 'piece',
			freeQty: 1,
			onHandQty: 4,
			heldQty: 1,
			reservedQty: 2,
		}),
		'Burrabazar has 1 of ST-BAN-0412 free now: 4 on hand, 1 held and 2 kept for orders. Nothing was changed.',
		'Burrabazar-এ ST-BAN-0412 এখন ফাঁকা আছে 1: হাতে 4, সরিয়ে রাখা 1, অর্ডারের জন্য 2 রাখা। কিছু বদলানো হয়নি।',
	],
	[
		refusedPurchase('stale_version', { name: 'Rina', changedAt: '2026-11-22T06:35:00.000Z' }),
		'Rina changed this on 22 Nov 2026, 12:05 pm. Reload the page to see it.',
		'Rina এটা বদলেছেন (22 Nov 2026, 12:05 pm)। দেখতে পেজটা রিলোড করুন।',
	],
	[
		refusedPurchase('step_role_check', { role: 'Store keeper' }),
		'Only people with the role Store keeper can check goods (Settings › Purchases and stock).',
		'শুধু Store keeper রোলের লোকেরা মাল মেলাতে পারেন (সেটিংস › ক্রয় আর স্টক)।',
	],
];

describe('why a purchases or stock step was refused', () => {
	it.each(['en', 'bn'] as const)('says it with its rupees, days, pieces, metres and names: %s', (lang) => {
		const { page } = words(lang);
		expect(SAID.map(([error]) => page(error))).toEqual(SAID.map(([, en, bn]) => (lang === 'en' ? en : bn)));
	});

	it.each(['en', 'bn'] as const)(
		'says the place guard’s, a bill already entered, the books’ and its own: %s',
		(lang) => {
			const { page } = words(lang);
			const its = PURCHASE_REFUSALS[lang];
			expect(page(refusedPurchase('location_needed'))).toBe(its['location_problem_location_needed']);
			const seen = 'bill_seen_before:paper:expenseBill:EB/26-27/000004';
			expect(page(refusedPurchase(seen, {}, null, seen))).toBe(
				its['bill_seen_paper_expenseBill']?.replace('{{number}}', 'EB/26-27/000004'),
			);
			expect(page(refusedPurchase('x', {}, null, 'voucher_problem:period_locked'))).toBe(
				its['accounts_problem_period_locked'],
			);
			// Kept under another key: a part of the server that isn't running, a line that differs from the product.
			expect(page(refusedPurchase('tds_unavailable'))).toBe(its['pur_problem_part_not_set_up']);
			// A page's own words come first, then the ones every purchases page shares.
			expect(page(refusedPurchase('stock_moved_meanwhile'), 'sa_problem_')).toBe(
				its['sa_problem_stock_moved_meanwhile'],
			);
			expect(page(refusedPurchase('stock_moved_meanwhile'))).toBe(its['pur_problem_stock_moved_meanwhile']);
			expect(page(refusedPurchase('purchase_return_not_found'), 'pr_problem_')).toBe(
				its['pur_problem_purchase_return_not_found'],
			);
		},
	);

	it.each(['en', 'bn'] as const)('says in the Inbox’s words why an order was not emailed: %s', (lang) => {
		const { page } = words(lang);
		const its = PURCHASE_REFUSALS[lang];
		for (const [code, key, params] of [
			['attachments_too_large', 'mbx_problem_attachments_too_large', { limitMB: 10 }],
			['from_not_allowed', 'inbox_from_rejected', {}],
			['gmail_busy', 'mbx_problem_gmail_busy', {}],
			['gmail_not_answering', 'inbox_gmail_unavailable', {}],
			['gmail_refused', 'mbx_problem_gmail_refused', {}],
			['mailbox_needs_reconnect', 'inbox_needs_reconnect', { address: 'orders@shop.test' }],
			['mailbox_not_found', 'mbx_problem_mailbox_not_found', {}],
			['mailbox_right_missing_send', 'mbx_problem_mailbox_right_missing_send', {}],
		] as const) {
			const said = page(refusedPurchase(code, params));
			const [[name, value] = ['', '']] = Object.entries(params);
			expect([code, said]).toEqual([code, its[key]?.replace(`{{${name}}}`, String(value))]);
			expect(said).not.toMatch(/\{\{|_problem_|^inbox_/);
		}
	});

	it('shows the API’s sentence for a code it doesn’t know, and says that it didn’t work when there is none', () => {
		const { page } = words('en');
		expect(page(refusedPurchase('brand_new_code'))).toBe('In English');
		expect(page({ status: 0 })).toBe(PURCHASE_REFUSALS.en['purchasing_action_failed']);
	});

	it('says each field’s or line’s own refusal beside it', () => {
		const { transloco } = words('en');
		const error = {
			error: {
				issues: [
					{ path: ['goods_check_reason', 'pel_2'], code: 'goods_check_reason', message: 'x' },
					{ path: ['order_no_lines'], code: 'order_no_lines', message: 'x' },
				],
			},
		};
		expect(fieldRefusals(error, transloco)).toEqual({
			pel_2: PURCHASE_REFUSALS.en['pur_problem_goods_check_reason'],
			order_no_lines: 'Add at least one line before sending.',
		});
		expect(issueRefusal({ code: 'refused', message: 'Not today', target: null }, transloco)).toBe('Not today');
	});

	it('is said by the general notice for the purchases and stock calls only', () => {
		const { notice, transloco } = words('bn');
		const reversed = refusedPurchase('already_reversed');
		expect(notice(reversed, '/api/v1/admin/purchases/entries/pe_1')).toBe(
			PURCHASE_REFUSALS.bn['pur_problem_already_reversed'],
		);
		expect(notice(reversed, '/api/v1/admin/settings/inventory')).toBe(
			PURCHASE_REFUSALS.bn['pur_problem_already_reversed'],
		);
		// The same code from another area is about something else there.
		expect(notice(reversed, '/api/v1/admin/ledger/vouchers/v_1')).toBe('In English');
		expect(notice(reversed)).toBe('In English');
		expect(purchaseCallWords(null, transloco)).toBeNull();
	});
});
