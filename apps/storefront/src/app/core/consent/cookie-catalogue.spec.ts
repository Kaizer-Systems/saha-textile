import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
	COOKIE_POLICY_VERSION,
	EMPTY_CATEGORIES,
	FUNCTIONAL_ITEMS,
	NECESSARY_ITEMS,
	OPTIONAL_COOKIES,
	OPTIONAL_STORAGE,
	VISIT_ONLY_WHEN_REFUSED,
} from './cookie-catalogue';

/**
 * The cookie list each policy version showed. Any change to a line item, or a new one, raises the version so every
 * visitor is asked again (owner, 1 Dec 2026). When this fails: raise `COOKIE_POLICY_VERSION` and add a row for the new
 * version with the fingerprint the failure prints. Never edit a recorded row.
 */
const LISTS_BY_VERSION: Readonly<Record<string, string>> = {
	'2026-12-01': 'ec6e9395f375135d',
};

const WORDS = resolve(__dirname, '../../../../public/assets/i18n');
const words = (lang: string): Record<string, string> =>
	JSON.parse(readFileSync(join(WORDS, `${lang}.json`), 'utf8')) as Record<string, string>;
const ITEMS = [...NECESSARY_ITEMS, ...FUNCTIONAL_ITEMS];
const LANGS = ['en', 'bn'];

/** What shoppers are told and what refusing does: the items, their category, their words and their refusal rule. */
function fingerprint(): string {
	const list = {
		necessary: NECESSARY_ITEMS,
		functional: FUNCTIONAL_ITEMS,
		notInUse: EMPTY_CATEGORIES,
		refusalRemoves: { cookies: OPTIONAL_COOKIES, storage: OPTIONAL_STORAGE },
		refusalKeepsForTheVisit: VISIT_ONLY_WHEN_REFUSED,
		words: LANGS.map((lang) => {
			const all = words(lang);
			return ITEMS.map((item) => [all[item.purpose], all[item.keptFor]]);
		}),
	};
	return createHash('sha256').update(JSON.stringify(list)).digest('hex').slice(0, 16);
}

describe('the cookie list', () => {
	it('has had its policy version raised since it last changed', () => {
		expect(fingerprint(), `cookie list changed: raise COOKIE_POLICY_VERSION (${COOKIE_POLICY_VERSION})`).toBe(
			LISTS_BY_VERSION[COOKIE_POLICY_VERSION],
		);
	});

	it('names every item in both languages', () => {
		for (const lang of LANGS) {
			const all = words(lang);
			for (const item of ITEMS) {
				expect(all[item.purpose], `${lang} ${item.purpose}`).toBeTruthy();
				expect(all[item.keptFor], `${lang} ${item.keptFor}`).toBeTruthy();
			}
		}
	});

	it('keeps the currency the shopper picks through a refusal: it is strictly necessary (owner, 1 Dec 2026)', () => {
		expect(NECESSARY_ITEMS.map((item) => item.name)).toContain('selectedCurrency');
		expect(FUNCTIONAL_ITEMS.map((item) => item.name)).not.toContain('selectedCurrency');
		expect(OPTIONAL_STORAGE).not.toContain('selectedCurrency');
	});
});
