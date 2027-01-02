import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, type Page } from '@playwright/test';

import { API_URL } from './support';

/** A sentence of the admin or the shop as the person reads it. */
export function said(
	app: 'admin' | 'storefront',
	language: 'en' | 'bn',
	key: string,
	values: Record<string, string> = {},
): string {
	const file = resolve(__dirname, `../apps/${app}/public/assets/i18n/${language}.json`);
	const words = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
	return Object.entries(values).reduce(
		(text, [name, value]) => text.replaceAll(`{{${name}}}`, value),
		words[key] as string,
	);
}

/** The next call of this kind gets no answer: after the API did it (`done`), or before it reached the API. */
async function cut(page: Page, path: string, method: string, done: boolean): Promise<{ sent: () => number }> {
	let sent = 0;
	await page.route(`${API_URL}${path}`, async (route) => {
		if (route.request().method() !== method || sent) return route.fallback();
		sent += 1;
		if (done) {
			const answer = await route.fetch();
			expect(answer.status(), await answer.text()).toBeLessThan(300);
		}
		await route.abort('connectionreset');
	});
	return { sent: () => sent };
}

/** The API does the next save sent to this address, and the network goes before its answer is in. */
export const cutAfterSending = (page: Page, path: string, method: 'POST' | 'PUT' = 'POST') =>
	cut(page, path, method, true);

/** The network goes before the next call to this address gets there. */
export const cutBeforeSending = (page: Page, path: string, method: 'POST' | 'PUT' = 'POST') =>
	cut(page, path, method, false);
