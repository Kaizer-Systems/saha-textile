import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { CategoryUseKind } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { categoryUses } from './category-in-use';

/** What still names a category that can't be deleted, as its refusal says it. */
describe('what names a category', () => {
	const refused = (...uses: Record<string, string | number>[]) => ({
		error: {
			error: {
				issues: uses.map((params) => ({
					code: 'category_in_use',
					message: 'Still named',
					path: ['id'],
					params,
				})),
			},
		},
	});
	const saidIn = (lang: 'en' | 'bn') => {
		const file = resolve(__dirname, `../../../../public/assets/i18n/${lang}.json`);
		const words = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
		return (key: string, params: object = {}) =>
			Object.entries(params).reduce(
				(text, [name, value]) => text.replace(`{{${name}}}`, String(value)),
				words[key] ?? `no words: ${key}`,
			);
	};
	const everything = refused(
		{ kind: 'sale', names: 'Puja, Diwali', resting: 0 },
		{ kind: 'coupon', names: 'SILK10', resting: 1 },
		{ kind: 'delivery_exception', names: '', resting: 0 },
		{ kind: 'page', names: 'Winter', resting: 0, pageType: 'home' },
	);

	it('is each kind of thing with its names, and which of it is not in use at present', () => {
		expect(categoryUses(everything, saidIn('en'))).toBe(
			'Sale: Puja, Diwali; Coupon: SILK10 (not in use at present); ' +
				'Shipping › Where rules apply, an exception for this category; Page: Home › Winter',
		);
		expect(categoryUses(everything, saidIn('bn'))).toBe(
			'সেল: Puja, Diwali; কুপন: SILK10 (এখন ব্যবহার হচ্ছে না); ' +
				'ডেলিভারি › কোথায় কোন রুল, এই ক্যাটাগরির একটা ব্যতিক্রম; পেজ: হোম › Winter',
		);
	});

	it.each(CategoryUseKind.options)('has words for %s in both languages', (kind) => {
		for (const lang of ['en', 'bn'] as const)
			expect(categoryUses(refused({ kind, names: 'One', resting: 0 }), saidIn(lang))).not.toContain('no words');
	});
});
