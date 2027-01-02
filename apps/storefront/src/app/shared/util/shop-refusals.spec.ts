import { describe, expect, it } from 'vitest';

import { LOST_SENTENCES, noAnswer } from '@shared/util/lost-calls.testing';

import { apiIssueCode } from './api-issue';
import { PRODUCT_REFUSALS, SAID_NAMED, SAID_REFUSALS, saidRefusal } from './shop-refusals';
import { refusedCall as refused, spoken } from './shop-refusals.testing';
import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

const keyOf = (code: string): string => SAID_NAMED[code] ?? `refused_${code}`;

describe('refusals said the same way on every page', () => {
	it('has words in both languages for every one, with the product’s name too where it is about one', () => {
		const keys = [
			...[...SAID_REFUSALS, ...Object.keys(SAID_NAMED)].map(keyOf),
			...[...PRODUCT_REFUSALS].map((code) => `${keyOf(code)}_named`),
		];
		for (const key of keys) {
			expect(en, key).toHaveProperty(key);
			expect(bn, key).toHaveProperty(key);
		}
		// One place for each code: in the list, or under another key.
		expect(Object.keys(SAID_NAMED).filter((code) => SAID_REFUSALS.has(code))).toEqual([]);
	});

	it('finds the words by the code of the first problem', () => {
		expect(saidRefusal(refused('address_not_found'), spoken())).toEqual({
			key: 'refused_address_not_found',
			params: {},
		});
		expect(saidRefusal(refused('otp_invalid'), spoken())).toBeNull();
		expect(saidRefusal(new Error('offline'), spoken())).toBeNull();
	});

	it('names the product when the refusal gives its name, else says it without', () => {
		const named = saidRefusal(refused('unknown_variant', { name: 'Kantha Stitch' }), spoken());
		expect(named).toEqual({ key: 'refused_unknown_option_named', params: { name: 'Kantha Stitch' } });
		expect(saidRefusal(refused('unknown_variant'), spoken())?.key).toBe('refused_unknown_option');
		// A refusal that is not about one product keeps its one sentence.
		expect(saidRefusal(refused('product_not_found', { name: 'Kantha Stitch' }), spoken())?.key).toBe(
			'refused_product_not_found',
		);
	});

	it('takes the figure from the refusal, and has no words for one that came without it', () => {
		expect(saidRefusal(refused('too_many_pieces', { most: 99 }), spoken())?.params).toEqual({ most: 99 });
		expect(saidRefusal(refused('below_shortest_cut', { cutTenths: 15 }), spoken('bn'))).toEqual({
			key: 'length_below_cut',
			params: { cut: '1.5 মি.' },
		});
		for (const code of ['too_many_pieces', 'below_shortest_cut', 'country_not_offered'])
			expect(saidRefusal(refused(code), spoken()), code).toBeNull();
	});

	it.each(['en', 'bn'] as const)('says first that no answer came, in %s', (lang) => {
		for (const [code, sentence] of Object.entries(LOST_SENTENCES)) {
			const said = saidRefusal(noAnswer(code as keyof typeof LOST_SENTENCES), spoken(lang));
			expect(said).toEqual({ key: code, params: {} });
			expect(spoken(lang).translate(code)).toBe(sentence[lang]);
		}
	});

	it('reads no code where there is none', () => {
		expect(apiIssueCode(refused('review_not_found'))).toBe('review_not_found');
		for (const error of [null, undefined, {}, { error: null }, { error: { error: { issues: [] } } }, refused(7)]) {
			expect(apiIssueCode(error)).toBe('');
		}
	});
});
