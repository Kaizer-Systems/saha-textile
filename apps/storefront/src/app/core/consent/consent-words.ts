import type { ConsentLocale, NewsletterPlace } from '@saha-textile/contracts';

/**
 * Consent to offers on the shop (consent brief, all cards approved by the owner on 23 Dec 2026).
 *
 * The words of every consent text (the offers box, the account rows, the stop page's choices) are the contracts'
 * `CONSENT_WORDINGS`, and the shop shows them from its own `ofr_*` keys in en.json and bn.json: the contracts module
 * would bring zod into the browser bundle. `consent-words.spec.ts` keeps the two equal, so a new dated version of the
 * words fails the shop's tests until the keys say the same. Requests leave `wording.date` out, which the API reads as
 * the newest version: the one these keys show. The newsletter box and popup send their date (`NEWSLETTER_WORDS_DATE`).
 */

/** The language a consent text is kept in, when the page is in one of the shop's consent languages. */
export function consentLocale(lang: string): ConsentLocale | undefined {
	return lang === 'en' || lang === 'bn' ? lang : undefined;
}

/**
 * The version of its own words each newsletter place shows (`newsletter_section_*` in the box, `newsletter_popup_*` in
 * the popup), sent with a join: a page opened before the words changed still saves the ones it showed.
 * `consent-words.spec.ts` keeps each date the newest of that place's `CONSENT_WORDINGS`.
 */
export const NEWSLETTER_WORDS_DATE: Readonly<Record<NewsletterPlace, string>> = {
	newsletter_box: '2026-12-25', // law-values:allow our own consent wording's date, not a law value
	newsletter_popup: '2026-12-25', // law-values:allow our own consent wording's date, not a law value
};

/** A fresh key for one action, so a double tap or a retry is saved once (the API's unique request key). */
export function newRequestKey(): string {
	return crypto.randomUUID();
}

/** The account-link refusals the shop says in a toast: used, expired, not valid (`AccountLinkErrorCode`). */
export const ACCOUNT_LINK_REFUSALS: readonly string[] = ['link_used', 'link_expired', 'link_invalid'];

/** The toast's words for an account link that did nothing: its own reason, that no answer came, or the general one. */
export function accountLinkWords(code: string): string {
	return ACCOUNT_LINK_REFUSALS.includes(code) || code === 'no_answer_again'
		? code
		: 'something_went_wrong_please_try_again';
}

/** A translator: a key and its values in, the words out (Transloco's `translate`). */
export type Words = (key: string, params?: Record<string, unknown>) => string;

/** The welcome coupon as the confirmed page shows it (`WelcomeCouponView`). */
export interface WelcomeCouponFacts {
	kind: 'percentOff' | 'amountOff' | 'freeDelivery';
	value: number;
	capINR: number | null;
	minOrderINR: number;
	firstOrderOnly: boolean;
	validUntil: string | null;
}

/**
 * What the welcome coupon gives, read from the coupon itself, as the approved picture writes it: "5% off your first
 * online order, up to ₹500." then "Valid until 31 Jan 2027." when it has an end date.
 */
export function welcomeCouponLines(
	coupon: WelcomeCouponFacts,
	words: Words,
	money: (amount: number) => string,
	day: (iso: string) => string,
): { gives: string; until: string | null } {
	const kind = { percentOff: 'percent', amountOff: 'amount', freeDelivery: 'free' }[coupon.kind];
	const rest = [
		coupon.capINR !== null && coupon.kind === 'percentOff'
			? words('ofr_wc_cap', { cap: money(coupon.capINR) })
			: '',
		coupon.minOrderINR > 0 ? words('ofr_wc_min', { min: money(coupon.minOrderINR) }) : '',
	].join('');
	const gives = words(`ofr_wc_${kind}_${coupon.firstOrderOnly ? 'first' : 'any'}`, {
		value: coupon.value,
		amount: money(coupon.value),
		rest,
	});
	return { gives, until: coupon.validUntil ? words('ofr_wc_until', { date: day(coupon.validUntil) }) : null };
}
