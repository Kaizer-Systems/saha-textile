import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';

import { setDateLanguage } from '@core/i18n/date-language';

/** For specs only: what a screen says when the API refuses a step, read in the real sentences of the language files. */

/** A refused request as the API answers it. */
export const refused = (code: string, params?: Record<string, string | number>) => ({
	error: { error: { issues: [{ path: 'request', code, message: code, ...(params ? { params } : {}) }] } },
});

/** Cash that is not there: the box, the first day it falls short, and by how much (`cash_box_below_zero`). */
export const CASH_SHORT = refused('cash_box_below_zero', {
	box: 'Gariahat till',
	day: '2026-12-26', // law-values:allow an example day for specs
	shortINR: 1_500,
});

/** What staff read for it: all three, in each language. */
export const CASH_SHORT_SAID = [
	['en', 'On 26 Dec 2026, Gariahat till would be ₹1,500 short.'],
	['bn', '26 ডিসেঃ 2026 তারিখে Gariahat till-এ ₹1,500 কম পড়বে।'],
] as const;

/** The page under test speaks this language from now on, dates too; answers with its sentences. */
export function speak(lang: 'en' | 'bn'): Record<string, string> {
	const file = resolve(__dirname, `../../../../public/assets/i18n/${lang}.json`);
	const words = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
	const transloco = TestBed.inject(TranslocoService);
	transloco.setAvailableLangs(['en', 'bn']);
	transloco.setTranslation(words, lang);
	transloco.setActiveLang(lang);
	setDateLanguage(lang);
	return words;
}
