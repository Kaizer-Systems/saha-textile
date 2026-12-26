import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { Page } from '@playwright/test';

const WORDS = resolve(__dirname, '../apps/admin/public/assets/i18n/en.json');

/** Every key of the admin's words that no sentence would contain by itself: the ones made of parts joined with `_`. */
const KEYS = Object.keys(JSON.parse(readFileSync(WORDS, 'utf8')) as Record<string, string>).filter((key) =>
	key.includes('_'),
);

/**
 * Keys of the admin's words left on the page where the words themselves should be, in its text, titles, placeholders
 * and labels: put on the page before the language file had arrived, and never again after it. A key that is not in the
 * file at all is not looked for here, since the page's own data has words of the same shape.
 */
export const wordKeysOn = (page: Page): Promise<string[]> =>
	page.evaluate((keys) => {
		const known = new Set(keys);
		const found = new Set<string>();
		const read = (text: string | null) => {
			for (const part of text?.match(/[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+/g) ?? [])
				if (known.has(part)) found.add(part);
		};
		const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
		while (texts.nextNode())
			if (!texts.currentNode.parentElement?.closest('script, style')) read(texts.currentNode.nodeValue);
		for (const element of document.querySelectorAll('[title], [placeholder], [aria-label]'))
			for (const name of ['title', 'placeholder', 'aria-label']) read(element.getAttribute(name));
		return [...found];
	}, KEYS);
