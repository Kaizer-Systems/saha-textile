import { HttpErrorResponse } from '@angular/common/http';

import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

/** A call the API refused, as the browser gets it: the code of its one problem, and the values its words need. */
export const refusedCall = (code: unknown, params?: Record<string, string | number>, status = 400): HttpErrorResponse =>
	new HttpErrorResponse({
		status,
		error: { error: { code: 'bad_request', issues: [{ path: [], message: String(code), code, params }] } },
	});

/** Transloco with the shop's own words in one language, values put in: what the shopper reads. */
export function spoken(lang: 'en' | 'bn' = 'en') {
	const words = (lang === 'en' ? en : bn) as Record<string, string>;
	return {
		getActiveLang: () => lang,
		translate: <T = string>(key: string, params: Readonly<Record<string, unknown>> = {}): T =>
			(words[key] as string).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name])) as T,
	};
}

/** Every problem the API finds in an address, as the shopper reads it in English and Bengali. */
export const ADDRESS_SENTENCES: ReadonlyArray<readonly [code: string, en: string, bn: string]> = [
	['mobile_india_ten_digits', 'Type a 10-digit Indian mobile number.', '10 সংখ্যার ভারতীয় মোবাইল নম্বর লিখুন।'],
	[
		'mobile_invalid',
		'Check the mobile number: it doesn’t fit its country code.',
		'মোবাইল নম্বরটা দেখে নিন: দেশের কোডের সঙ্গে মিলছে না।',
	],
	['alt_mobile_invalid', 'Check the second number, or leave it empty.', 'দ্বিতীয় নম্বরটা দেখে নিন, বা খালি রাখুন।'],
	['postal_code_required', 'Type the PIN or postal code.', 'পিন বা পোস্টাল কোড লিখুন।'],
	[
		'postal_code_shape',
		'Check the PIN or postal code: it doesn’t fit that country.',
		'পিন বা পোস্টাল কোডটা দেখে নিন: ওই দেশের সঙ্গে মিলছে না।',
	],
	[
		'pin_unknown',
		'India Post doesn’t list this PIN code. Check it and type it again.',
		'ইন্ডিয়া পোস্টের তালিকায় এই পিন কোড নেই। দেখে নিয়ে আবার লিখুন।',
	],
	[
		'pin_state_mismatch',
		'This PIN code is in another State. Change the PIN code or the State.',
		'এই পিন কোড অন্য রাজ্যের। পিন কোড বা রাজ্য বদলান।',
	],
	['state_required', 'Choose the State or region.', 'রাজ্য বা অঞ্চল বেছে নিন।'],
	[
		'state_not_in_country',
		'Choose the State or region again: it isn’t in that country.',
		'রাজ্য বা অঞ্চল আবার বেছে নিন: সেটা ওই দেশে নেই।',
	],
	['unknown_country', 'Choose the country again.', 'দেশটা আবার বেছে নিন।'],
];
