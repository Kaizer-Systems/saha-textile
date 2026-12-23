import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { goLiveLabels } from './go-live-report';

/** A product can't go live without an HSN code on it, each variant or its main category (brief 26 B8). */

const words = (lang: string) =>
	JSON.parse(readFileSync(resolve(__dirname, `../../../../public/assets/i18n/${lang}.json`), 'utf8')) as Record<
		string,
		string
	>;

describe('the missing HSN code as a Go Live gap (B8)', () => {
	it('names the gap in English and Bengali', () => {
		for (const lang of ['en', 'bn']) {
			const dictionary = words(lang);
			expect(goLiveLabels([{ field: 'hsn', locale: null }], (key) => dictionary[key] ?? key)).toEqual([
				dictionary['gap_hsn'],
			]);
		}
		expect([words('en')['gap_hsn'], words('bn')['gap_hsn']]).toEqual([
			expect.stringContaining('HSN'),
			expect.stringContaining('HSN'),
		]);
	});
});
