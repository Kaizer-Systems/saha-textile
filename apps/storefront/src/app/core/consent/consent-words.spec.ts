import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CONSENT_WORDINGS, type ConsentWordingKey, titleAndLine } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	ACCOUNT_LINK_REFUSALS,
	NEWSLETTER_WORDS_DATE,
	accountLinkWords,
	consentLocale,
	newRequestKey,
	welcomeCouponLines,
	type WelcomeCouponFacts,
} from './consent-words';

const catalogue = (lang: 'en' | 'bn') =>
	JSON.parse(readFileSync(join(__dirname, `../../../../public/assets/i18n/${lang}.json`), 'utf8')) as Record<
		string,
		string
	>;

/** The shop key that shows each consent text. */
const SHOWN_AS: Partial<Record<ConsentWordingKey, string>> = {
	offers_box: 'ofr_box',
	account_email: 'ofr_account_email',
	account_sms: 'ofr_account_sms',
	stop_email_only: 'ofr_stop_email_only',
	stop_sms_only: 'ofr_stop_sms_only',
	stop_email: 'ofr_stop_email',
	stop_sms: 'ofr_stop_sms',
	stop_all: 'ofr_stop_all',
	undo: 'ofr_undo',
	turn_back_on: 'ofr_turn_back_on',
};

/** The title and the line each newsletter place shows. */
const NEWSLETTER_SHOWN_AS = {
	newsletter_box: ['newsletter_section_title', 'newsletter_section_subtitle'],
	newsletter_popup: ['newsletter_popup_title', 'newsletter_popup_body'],
} as const;

describe('the consent words the shop shows are the ones the API keeps', () => {
	it.each(['en', 'bn'] as const)(
		'%s: each key shows the newest version of its consent text, word for word',
		(lang) => {
			const words = catalogue(lang);
			for (const [key, shopKey] of Object.entries(SHOWN_AS)) {
				const versions = CONSENT_WORDINGS[key as ConsentWordingKey];
				expect(words[shopKey as string], `${shopKey} (${key})`).toBe(versions[versions.length - 1]?.text[lang]);
			}
		},
	);

	it.each(['en', 'bn'] as const)(
		'%s: the newsletter box and the popup show their own title and line, in the version a join names',
		(lang) => {
			const words = catalogue(lang);
			for (const place of ['newsletter_box', 'newsletter_popup'] as const) {
				const newest = CONSENT_WORDINGS[place].at(-1);
				const [title, line] = NEWSLETTER_SHOWN_AS[place];
				expect(newest?.text[lang], place).toBe(titleAndLine(words[title] as string, words[line] as string));
				expect(newest?.text[lang], place).toBe(`${words[title]}\n${words[line]}`);
				expect(NEWSLETTER_WORDS_DATE[place]).toBe(newest?.date);
			}
		},
	);

	it('has a shop text for every consent key', () => {
		expect([...Object.keys(SHOWN_AS), ...Object.keys(NEWSLETTER_SHOWN_AS)].sort()).toEqual(
			Object.keys(CONSENT_WORDINGS).sort(),
		);
	});

	it.each([
		['the home page', 'features/home/home.html', NEWSLETTER_SHOWN_AS.newsletter_box],
		['the offers link page', 'features/page/offers-links/offers-links.html', NEWSLETTER_SHOWN_AS.newsletter_box],
		['the popup', 'shared/ui/modal/newsletter-modal/newsletter-modal.html', NEWSLETTER_SHOWN_AS.newsletter_popup],
	])('%s draws those very keys', (_page, file, keys) => {
		const template = readFileSync(join(__dirname, '../..', file), 'utf8');
		for (const key of keys) expect(template).toContain(`'${key}' | transloco`);
	});
});

describe('consent helpers', () => {
	it('keeps the words in English or Bengali only', () => {
		expect(consentLocale('en')).toBe('en');
		expect(consentLocale('bn')).toBe('bn');
		expect(consentLocale('hi')).toBeUndefined();
	});

	it('makes a fresh request key each time', () => {
		const key = newRequestKey();
		expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(newRequestKey()).not.toBe(key);
	});

	it('says a link refusal in its own words, anything else in the general ones', () => {
		expect(ACCOUNT_LINK_REFUSALS).toEqual(['link_used', 'link_expired', 'link_invalid']);
		expect(accountLinkWords('link_expired')).toBe('link_expired');
		expect(accountLinkWords('rate_limited')).toBe('something_went_wrong_please_try_again');
		// Nothing is known about the link then, so it isn't called one that no longer works.
		expect(accountLinkWords('no_answer_again')).toBe('no_answer_again');
	});
});

describe('the welcome coupon card’s words', () => {
	const words = (key: string, params?: Record<string, unknown>) => `${key}${params ? JSON.stringify(params) : ''}`;
	const money = (amount: number) => `₹${amount}`;
	const day = (iso: string) => iso.slice(0, 10);
	const coupon: WelcomeCouponFacts = {
		kind: 'percentOff',
		value: 5,
		capINR: 500,
		minOrderINR: 0,
		firstOrderOnly: true,
		validUntil: '2027-01-31T18:29:59.000Z',
	};

	it('writes the approved picture’s line: what it gives, its cap, and its end date', () => {
		const lines = welcomeCouponLines(coupon, words, money, day);
		expect(lines.gives).toBe(
			'ofr_wc_percent_first{"value":5,"amount":"₹5","rest":"ofr_wc_cap{\\"cap\\":\\"₹500\\"}"}',
		);
		expect(lines.until).toBe('ofr_wc_until{"date":"2027-01-31"}');
	});

	it('adds the smallest order, leaves the cap off an amount, and has no end date when the coupon has none', () => {
		const lines = welcomeCouponLines(
			{ ...coupon, kind: 'amountOff', value: 200, minOrderINR: 1000, firstOrderOnly: false, validUntil: null },
			words,
			money,
			day,
		);
		expect(lines.gives).toBe(
			'ofr_wc_amount_any{"value":200,"amount":"₹200","rest":"ofr_wc_min{\\"min\\":\\"₹1000\\"}"}',
		);
		expect(lines.until).toBeNull();
	});

	it('names free delivery, with no cap line when there is none', () => {
		const lines = welcomeCouponLines(
			{ ...coupon, kind: 'freeDelivery', value: 0, capINR: null },
			words,
			money,
			day,
		);
		expect(lines.gives.startsWith('ofr_wc_free_first')).toBe(true);
		expect(lines.gives).toContain('"rest":""');
	});
});
