import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { ErrorService } from '@data-access/services/error.service';
import { refusedAt } from '@shared/util/address-refusal.testing';

import { ORDER_NAMED, ORDER_REASONS, inOrderWords, orderCallWords, orderProblem, orderWords } from './order-refusal';
import { ORDER_REFUSALS, refusedOrder } from './order-refusals.testing';

import type { PaymentRequestMessagePreview, StatusBlockReason } from '@saha-textile/contracts';

/** A refused step of an order is said in the reader's language, with its figures and names. */

function words(lang: 'en' | 'bn') {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: ORDER_REFUSALS,
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
	});
	const transloco = TestBed.inject(TranslocoService);
	transloco.setActiveLang(lang);
	return {
		transloco,
		its: ORDER_REFUSALS[lang],
		page: (error: unknown, own?: string) => orderProblem(error, transloco, own),
		notice: (error: object, url?: string) =>
			TestBed.inject(ErrorService).getClientErrorMessage({ ...error, ...(url ? { url } : {}) }),
	};
}

/** What the services send for each kind of value, and how both languages say it. */
const SAID: [error: ReturnType<typeof refusedOrder>, en: string, bn: string][] = [
	[
		refusedOrder('payment_over_rest', { restINR: 38_900 }),
		'Only ₹38,900 is left to pay after the wallet and the money held on an earlier order. Type that or less.',
		'ওয়ালেট আর আগের অর্ডারে রাখা টাকার পরে আর মাত্র ₹38,900 দেওয়ার আছে। এই অঙ্ক বা তার কম লিখুন।',
	],
	[
		refusedOrder('cannot_ship', { skus: 'ST-KAT-01, ST-KAT-02' }),
		'These can’t be sent to this address: ST-KAT-01, ST-KAT-02. Remove them from the cart, or choose another address.',
		'এগুলো এই ঠিকানায় পাঠানো যায় না: ST-KAT-01, ST-KAT-02। কার্ট থেকে সরান, বা অন্য ঠিকানা বেছে নিন।',
	],
	[
		refusedOrder('status_blocked', { reason: 'packFirst' }),
		'This step can’t be taken now. Pack it first.',
		'এই ধাপ এখন নেওয়া যায় না। আগে প্যাক করুন।',
	],
	[
		refusedOrder('invoice_address_india', { countryCode: 'IN' }),
		'The invoice address must be in this country: India.',
		'ইনভয়েসের ঠিকানা এই দেশের হতে হবে: ভারত।',
	],
	[
		refusedOrder('order_status_changed', { status: 'packed' }),
		'This order moved to Packed in the meantime. Its steps are shown again.',
		'এর মধ্যে এই অর্ডারের অবস্থা বদলেছে, এখন: প্যাক হয়েছে। এর ধাপগুলো আবার দেখানো হল।',
	],
	[
		refusedOrder('currency_unknown', { currency: 'GBP' }),
		'There is no rate for GBP here, so nothing can be priced in it. Choose another currency.',
		'GBP-এর কোনো রেট এখানে নেই, তাই এতে দাম হিসেব করা যায় না। অন্য মুদ্রা বেছে নিন।',
	],
];

/** Every reason the services name beside each of these codes. The records are exhaustive: a new reason fails to compile. */
const BLOCKED: Record<StatusBlockReason, true> = {
	packFirst: true,
	shipFirst: true,
	addInvoiceAddressFirst: true,
	madeToOrderPastProcessing: true,
	readyPastPacked: true,
	alreadyShipped: true,
	notPaid: true,
	onlyFromCourier: true,
	closeOpenOrderFirst: true,
	eDocumentsMissing: true,
	packListIncomplete: true,
	piecesNotShipped: true,
	parcelsNotDelivered: true,
	invoiceFirst: true,
	taxInvoicesOff: true,
	cancelNeedsCreditNote: true,
	giftCardsOnly: true,
	disputeOpen: true,
	disputeLost: true,
};
const UNSENT: Record<NonNullable<PaymentRequestMessagePreview['unavailable']>, true> = {
	not_indian_mobile: true,
	no_mobile: true,
	no_email: true,
	sms_off: true,
	email_off: true,
};
const REASONS: Record<string, string[]> = {
	credit_refused: ['accountsOff', 'blocked', 'creditOnHold', 'overLimit'],
	delivery_not_allowed: ['deliveryAbroadRefused', 'standardExportNotBuilt'],
	message_unavailable: Object.keys(UNSENT),
	method_off: [
		'accountsOff',
		'blocked',
		'creditOnHold',
		'foreignCurrency',
		'noPermission',
		'notABusiness',
		'overLimit',
		'switchedOff',
	],
	status_blocked: Object.keys(BLOCKED),
};

describe('why a step on an order was refused', () => {
	it.each(['en', 'bn'] as const)('says it with its rupees, pieces, reason, status and country: %s', (lang) => {
		const { page } = words(lang);
		expect(SAID.map(([error]) => page(error))).toEqual(SAID.map(([, en, bn]) => (lang === 'en' ? en : bn)));
	});

	it.each(['en', 'bn'] as const)('has a sentence for every reason a refusal can name: %s', (lang) => {
		const { page, its } = words(lang);
		expect(Object.keys(REASONS).sort()).toEqual(Object.keys(ORDER_REASONS).sort());
		for (const [code, reasons] of Object.entries(REASONS))
			for (const reason of reasons) {
				const why = its[`${ORDER_REASONS[code]}${reason}`];
				expect(why, `${code} ${reason}`).toBeTruthy();
				const said = page(refusedOrder(code, { reason }));
				expect(said).toContain(why);
				expect(said).not.toMatch(/\{\{|\.\.|।।/);
			}
	});

	it.each(['en', 'bn'] as const)('says the codes another screen worded first in those words: %s', (lang) => {
		const { page, its } = words(lang);
		const country = lang === 'en' ? 'France' : 'ফ্রান্স';
		for (const [code, key] of Object.entries(ORDER_NAMED))
			expect(page(refusedOrder(code, { countryCode: 'FR', caseId: 'PP-D-1' }))).toBe(
				its[key]?.replace('{{country}}', country).replace('{{caseId}}', 'PP-D-1'),
			);
	});

	it.each(['en', 'bn'] as const)('says the place guard’s, a pop-up’s own, the books’ and the papers’: %s', (lang) => {
		const { page, its } = words(lang);
		expect(page(refusedOrder('location_needed'))).toBe(its['location_problem_location_needed']);
		// A pop-up's own words come first, then the ones every order page shares.
		expect(page(refusedOrder('nothing_to_close'), 'ord_close_problem_')).toBe(
			its['ord_close_problem_nothing_to_close'],
		);
		expect(page(refusedOrder('stale_revision'), 'ord_close_problem_')).toBe(its['ord_problem_stale_revision']);
		const sent = (code: string) => page(refusedOrder('x', {}, code));
		expect(sent('voucher_problem:period_locked')).toBe(its['accounts_problem_period_locked']);
		expect(sent('invoice_problem:hsn_missing:ST-KAT-0901')).toBe(
			its['inv_problem_hsn_missing']?.replace('{{sku}}', 'ST-KAT-0901'),
		);
		expect(sent('return_window_closed')).toBe(its['ret_problem_return_window_closed']);
		expect(sent('payment_dispute_not_open')).toBe(its['ret_problem_payment_dispute_not_open']);
		expect(sent('nothing_to_refund')).toBe(its['rf_problem_nothing_to_refund']);
	});

	it('says which box of the order’s address is wrong, and why', () => {
		const { page } = words('en');
		expect(page(refusedAt(['mobile', 'mobile_invalid'], ['subdivisionCode', 'state_required']))).toBe(
			'Mobile number: Check this number and its country code. · State: Pick one from the list.',
		);
	});

	it('shows the API’s sentence for a code it doesn’t know, and says that it didn’t work when there is none', () => {
		const { page, transloco, its } = words('en');
		expect(page(refusedOrder('brand_new_code'))).toBe('In English');
		// A code alone, of the order's papers or not, is never shown.
		expect(page(refusedOrder('x', {}, 'refund_brand_new'))).toBe(its['ord_action_failed']);
		expect(page({ status: 0 })).toBe(its['ord_action_failed']);
		expect(orderWords({ status: 0 }, transloco)).toBeNull();
		expect(orderProblem(null, transloco, null, 'ord_quote_failed')).toBe(its['ord_quote_failed']);
	});

	it('reaches a pop-up that runs the step itself as its sentence; the step’s answer passes through', async () => {
		const { transloco, its } = words('bn');
		await expect(inOrderWords(transloco, async () => 'saved')).resolves.toBe('saved');
		const refused = inOrderWords(transloco, async () => Promise.reject(refusedOrder('order_missing')));
		await expect(refused).rejects.toMatchObject({ error: { message: its['ord_problem_order_missing'] } });
		// Words made on the way stay as they are.
		await expect(inOrderWords(transloco, () => refused)).rejects.toThrow(its['ord_problem_order_missing']);
	});

	it.each(['en', 'bn'] as const)('names the paper that is not on the order, or can’t be made: %s', (lang) => {
		const { page, its } = words(lang);
		for (const code of [
			'debit_note_not_found',
			'delivery_challan_not_found',
			'invoice_not_found',
			'receipt_not_issued',
			'debit_note_invoice_unknown',
			'debit_note_invoice_cancelled',
		])
			expect([code, page(refusedOrder(code))]).toEqual([code, its[`ord_problem_${code}`]]);
		expect(page(refusedOrder('payment_dispute_not_found'))).toBe(its['ret_problem_payment_dispute_not_found']);
		expect(page(refusedOrder('x', {}, 'invoice_problem:just_invoiced'))).toBe(its['inv_problem_just_invoiced']);
	});

	it('is said by the general notice for the calls to an order and its papers only', () => {
		const { notice, transloco, its } = words('bn');
		const missing = refusedOrder('business_blocked');
		expect(notice(missing, '/api/v1/admin/orders/ord_1/status')).toBe(its['ord_problem_business_blocked']);
		expect(notice(missing, '/api/v1/admin/orders?page=1')).toBe(its['ord_problem_business_blocked']);
		expect(notice(missing, '/api/v1/admin/businesses/biz_1')).toBe('In English');
		for (const [url, code, key] of [
			['returns/ret_1/pdf', 'return_not_found', 'ret_problem_return_not_found'],
			['disputes/dp_1/lost-preview', 'payment_dispute_not_found', 'ret_problem_payment_dispute_not_found'],
			['accounts/invoices/ti_1', 'invoice_not_found', 'ord_problem_invoice_not_found'],
			['accounts/credit-notes/cn_1', 'credit_note_not_found', 'ret_problem_credit_note_not_found'],
			['accounts/debit-notes/dn_1', 'debit_note_not_found', 'ord_problem_debit_note_not_found'],
			['accounts/refund-vouchers/rf_1', 'refund_voucher_not_found', 'rf_problem_refund_voucher_not_found'],
		] as const)
			expect(notice(refusedOrder(code), `/api/v1/admin/${url}`)).toBe(its[key]);
		expect(orderCallWords(null, transloco)).toBeNull();
	});
});
