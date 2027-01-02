import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ledgerRefusal, refusalSentence } from '@core/accounts/books-refusal';
import { govCorrectionRefusal } from '@core/accounts/gov-corrections.gateway';
import { lockRefusal } from '@core/accounts/lock-refusal';
import { REPORTS_PAGES, pageProblem, pageRefusal } from '@core/accounts/page-refusals';
import { refusedByCode, refusedStep, said } from '@core/accounts/refused-screen.testing';
import { cashProblem } from '@core/cash/cash-refusal';
import { commissionProblemText } from '@core/commission/commission.gateway';
import { counterProblem, unpricedReason } from '@core/counter/counter-refusal';
import { giftCardRefusal } from '@core/gift-cards/gift-card-refusal';
import { numberingProblem } from '@core/orders/numbering.gateway';
import { inOrderWords, orderProblem, refusedAs } from '@core/orders/order-refusal';
import { fieldRefusals, purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { apiIssues, apiProblem } from '@core/purchasing/purchasing-format';
import { shippingProblemKey, shippingProblemText } from '@core/shipping/shipping.gateway';
import { transferProblem } from '@core/transfers/transfers.gateway';
import { ErrorService } from '@data-access/services/error.service';
import { assetProblem } from '@features/accounts/assets/asset-problem';
import { bankProblem } from '@features/accounts/banks/bank-form';
import { deliveryProblem } from '@features/accounts/delivery-bills/delivery-words';
import { gstProblemWords } from '@features/accounts/gst/gst-returns-page';
import { fxProblemText } from '@features/currency/currency';
import { payrollRefusal } from '@features/payroll/payroll-format';
import { templateRefusals } from '@features/setting/accounts-templates/accounts-templates-page';

import { LOST_SENTENCES, changedSince, noAnswer } from './lost-answer.testing';

import type { RefusalWords } from '@core/accounts/books-refusal';
import type { LostCode } from '@saha-textile/http-transport';

/**
 * Every shared reader of a failed call, given one that got no answer and one refused after that: each says our sentence, in
 * both languages, whatever the browser called it and whatever code the refusal has.
 */

type Reader = (error: unknown, words: TranslocoService) => string;
/** One that gives a word key, said as the page says it. */
const keyed =
	(read: (error: unknown, words: TranslocoService) => RefusalWords | ReturnType<typeof numberingProblem>): Reader =>
	(error, words) => {
		const { key, params } = read(error, words);
		return words.translate(key, params);
	};

/** Each reader, with the code its own pages get for a record that has changed since. */
const READERS: Readonly<Record<string, [read: Reader, changed: string]>> = {
	'the books': [(error, words) => refusalSentence(error, 'accounts_problem_', words), 'voucher_changed'],
	'the ledger': [
		(error, words) => ledgerRefusal(error, (key, params) => words.translate(key, params), 'ord_action_failed'),
		'ledger_changed',
	],
	'a government correction': [govCorrectionRefusal, 'gov_correction_changed'],
	'a month’s lock': [(error, words) => lockRefusal(error, words) ?? '', 'period_lock_changed'],
	'a page with a group of its own': [
		(error, words) => pageProblem(error, words, REPORTS_PAGES),
		'report_definition_changed',
	],
	'a page that keeps the reason on screen': [
		keyed((error, words) => pageRefusal(error, words, REPORTS_PAGES)),
		'report_definition_changed',
	],
	cash: [keyed(cashProblem), 'cash_move_changed'],
	'the till': [
		keyed((error, words) => counterProblem(error, (key, params) => words.translate(key, params))),
		'counter_sale_changed',
	],
	commission: [commissionProblemText, 'stale_revision'],
	shipping: [shippingProblemText, 'stale_revision'],
	'a shipping page that says the key': [
		(error, words) => words.translate(shippingProblemKey(error)),
		'stale_revision',
	],
	currencies: [fxProblemText, 'stale_revision'],
	'a gift card': [(error, words) => giftCardRefusal(error, words) ?? '', 'stale_revision'],
	'document numbers': [keyed(numberingProblem), 'stale_revision'],
	orders: [(error, words) => orderProblem(error, words), 'order_changed'],
	purchases: [(error, words) => purchaseRefusal(error, words), 'expense_bill_changed'],
	transfers: [keyed(transferProblem), 'transfer_changed'],
	assets: [(error, words) => assetProblem(words, error), 'fixed_asset_changed'],
	banks: [keyed(bankProblem), 'bank_account_changed'],
	'a delivery partner’s parcels': [deliveryProblem, 'bill_parcels_changed'],
	'GST returns': [gstProblemWords, 'gst_draft_changed'],
	payroll: [payrollRefusal, 'payroll_run_changed'],
	'accounts templates': [(error, words) => templateRefusals(error, words).join(' '), 'template_changed'],
	'the one notice': [(error) => TestBed.inject(ErrorService).getClientErrorMessage(error), 'stale_revision'],
};

const LOST = Object.keys(LOST_SENTENCES).filter((code) => code !== 'changed_after_no_answer') as LostCode[];

function wordsIn(lang: 'en' | 'bn'): TranslocoService {
	TestBed.configureTestingModule({
		providers: [
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) => said(lang, key, params),
					getActiveLang: () => lang,
				},
			},
		],
	});
	return TestBed.inject(TranslocoService);
}

describe.each(['en', 'bn'] as const)('what is said of a call without an answer, in %s', (lang) => {
	it.each(Object.entries(READERS))('%s', (_name, [read, changed]) => {
		const words = wordsIn(lang);
		for (const code of LOST) expect(read(noAnswer(code), words)).toBe(LOST_SENTENCES[code][lang]);
		expect(read(changedSince(changed), words)).toBe(LOST_SENTENCES.changed_after_no_answer[lang]);
		// Changed by somebody else, with nothing lost before: the page's own words, as ever.
		const elsewhere = read(refusedByCode(changed), words);
		expect(elsewhere).not.toBe(LOST_SENTENCES.changed_after_no_answer[lang]);
	});

	it('the reason pop-up is handed the same sentence', async () => {
		const words = wordsIn(lang);
		const refused = await inOrderWords(words, () => Promise.reject(noAnswer('no_answer_once'))).catch(
			(error: unknown) => error,
		);
		expect(apiProblem(refused, '')).toBe(LOST_SENTENCES.no_answer_once[lang]);
	});

	describe('without a connection', () => {
		afterEach(() => vi.restoreAllMocks());

		it('a form says what to do with what was typed; a list, that the connection is gone', () => {
			vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
			wordsIn(lang);
			const say = (error: unknown) => TestBed.inject(ErrorService).getClientErrorMessage(error);
			expect(say(noAnswer('no_answer_save'))).toBe(LOST_SENTENCES.no_answer_save[lang]);
			expect(say(noAnswer('no_answer_again'))).toBe(said(lang, 'no_internet_connection'));
			expect(say(new HttpErrorResponse({ status: 0 }))).toBe(said(lang, 'no_internet_connection'));
		});
	});
});

describe('what the browser or a proxy says is no refusal of ours', () => {
	it.each([
		['“Failed to fetch”', { status: 0, error: new TypeError('Failed to fetch') }],
		['an old browser’s event', { status: 0, error: new ProgressEvent('error') }],
		['a call the page ended', { status: 0, error: Object.assign(new Error('aborted'), { name: 'AbortError' }) }],
		['a gateway’s own JSON', { status: 504, error: { message: 'upstream timed out' } }],
		['a failure of the page’s own', { error: new Error('Cannot read properties of undefined') }],
	])('%s', (_name, failure) => {
		expect(apiIssues(failure)).toEqual([]);
		expect(apiProblem(failure, 'That didn’t work.')).toBe('That didn’t work.');
	});

	it('a refusal stays one: our envelope at any status, bare issues, and words a page hands on', () => {
		const off = { status: 503, ...refusedStep('search_unavailable', {}, 'Search is off.') };
		expect(apiProblem(off, '')).toBe('Search is off.');
		expect(apiProblem({ error: { issues: [{ code: 'taken', message: 'Taken.' }] } }, '')).toBe('Taken.');
		expect(apiProblem(refusedAs('Already in words.'), '')).toBe('Already in words.');
	});

	it('so no box of a form is marked, and a bill that can’t be priced is asked for again', () => {
		const words = wordsIn('en');
		expect(fieldRefusals(noAnswer(), words)).toEqual({});
		expect(unpricedReason(noAnswer('no_answer_again'), words)).toBeNull();
	});
});
