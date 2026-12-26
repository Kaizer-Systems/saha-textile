import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** For specs only: the sentences the admin ships whose key fits. Any other word of such a spec stays its key. */
export const shippedWords = (lang: 'en' | 'bn', keys: RegExp): Record<string, string> =>
	Object.fromEntries(
		Object.entries(
			JSON.parse(readFileSync(resolve(`public/assets/i18n/${lang}.json`), 'utf8')) as Record<string, string>,
		).filter(([key]) => keys.test(key)),
	);
