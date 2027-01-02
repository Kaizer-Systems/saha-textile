import { describe, expect, it } from 'vitest';

import { REVIEW_REFUSALS, reviewRefusalKey } from './review-refusal';
import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

const refused = (code: string) => ({ error: { error: { code: 'validation_failed', issues: [{ code }] } } });

describe('reviewRefusalKey', () => {
	it('has words in both languages for every refusal', () => {
		for (const key of Object.values(REVIEW_REFUSALS)) {
			expect(en).toHaveProperty(key);
			expect(bn).toHaveProperty(key);
		}
	});

	it('finds the words by the code, and none for another failure', () => {
		expect(reviewRefusalKey(refused('already_reviewed'))).toBe('review_already_written');
		expect(reviewRefusalKey(refused('photos_not_ready'))).toBe('review_photo_not_usable');
		expect(reviewRefusalKey(refused('product_not_found'))).toBeUndefined();
		expect(reviewRefusalKey(new Error('offline'))).toBeUndefined();
	});
});
