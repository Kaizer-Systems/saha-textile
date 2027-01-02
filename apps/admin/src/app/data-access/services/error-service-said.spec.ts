import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { beforeEach, describe, expect, it } from 'vitest';

import { refusedByCode, refusedStep } from '@core/accounts/refused-screen.testing';
import { refusedAt } from '@shared/util/address-refusal.testing';
import { SAID_REFUSALS } from '@shared/util/said-refusals';

import { ErrorService, codedRefusalKey } from './error.service';
import bn from '../../../../public/assets/i18n/bn.json';

const refused = (code: string, params?: Record<string, string | number>) => ({
	error: { error: { code: 'validation_failed', issues: [{ code, message: 'In English', path: ['x'], params }] } },
});
const general = (code: string) => ({ error: { error: { code, message: 'In English.', issues: [] } } });

/** The one notice of a failed call: the reason in the reader's language, or what kind of failure it was. */
describe('the error notice of a refusal every page says the same way', () => {
	let service: ErrorService;

	const say = (words: Record<string, string>) => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [
				TranslocoTestingModule.forRoot({
					langs: { bn: words },
					translocoConfig: { availableLangs: ['bn'], defaultLang: 'bn' },
					preloadLangs: true,
				}),
			],
		});
		service = TestBed.inject(ErrorService);
	};

	beforeEach(() => say(bn));

	it('says the reason, with what it names', () => {
		expect(service.getClientErrorMessage(refused('category_not_found'))).toBe(bn.refused_category_not_found);
		expect(service.getClientErrorMessage(refused('published_sku_kept', { sku: 'ST-KAT-01' }))).toBe(
			bn.refused_published_sku_kept.replace('{{sku}}', 'ST-KAT-01'),
		);
	});

	it.each([...SAID_REFUSALS])('says %s in its shared words, with what it names', (code) => {
		const sentence = String((bn as Record<string, string>)[`refused_${code}`]);
		const names = [...sentence.matchAll(/\{\{(\w+)\}\}/g)].map(([, name]) => String(name));
		const params = Object.fromEntries(names.map((name) => [name, `‹${name}›`]));
		const words = sentence.replace(/\{\{(\w+)\}\}/g, '‹$1›');
		expect(service.getClientErrorMessage(refusedStep(code, params))).toBe(words);
		expect(service.getClientErrorMessage(refusedByCode(code, params))).toBe(words);
	});

	it('says which box of an address is wrong, and why, never a raw code', () => {
		const wrong = refusedAt(['mobile', 'mobile_invalid'], ['postalCode', 'pin_unknown']);
		expect(service.getClientErrorMessage(wrong)).toBe(
			`${bn.addr_mobile}: ${bn.addr_problem_number} · ${bn.addr_postal_pin}: ${bn.ord_pin_unknown}`,
		);
	});

	it('tells a page with a notice of its own that the reason is said already', () => {
		expect(codedRefusalKey(refused('web_address_taken'))).toBe('refused_web_address_taken');
		expect(codedRefusalKey(refused('product_no_price'))).toBe('prod_problem_product_no_price');
		expect(codedRefusalKey(refused('stale_revision'))).toBeNull();
		expect(codedRefusalKey(general('bad_request'))).toBeNull();
	});

	it('says what kind of failure it was when the API gives no reason', () => {
		expect(service.getClientErrorMessage(general('forbidden'))).toBe(bn.answer_forbidden);
		expect(service.getClientErrorMessage(general('internal'))).toBe(bn.something_went_wrong_please_try_again);
		// A failure that is not shown this way keeps the API's sentence.
		expect(service.getClientErrorMessage(general('unauthorized'))).toBe('In English.');
	});

	it('says a failure with no reason at all in the words its page names', () => {
		expect(service.getClientErrorMessage(new Error('down'), 'fm_action_failed')).toBe(bn.fm_action_failed);
		expect(service.getClientErrorMessage(new Error('down'))).toBe(bn.something_went_wrong_please_try_again);
	});

	it('keeps the API’s sentence until the language file has come', () => {
		say({});
		expect(service.getClientErrorMessage(general('forbidden'))).toBe('In English.');
	});
});
