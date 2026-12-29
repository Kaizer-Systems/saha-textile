import { describe, expect, it } from 'vitest';

import { apiIssueCode } from './api-issue';
import { SAID_REFUSALS, saidRefusalKey } from './said-refusals';
import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

const refused = (code: unknown) => ({ error: { error: { code: 'validation_failed', issues: [{ code }] } } });

describe('refusals said the same way on every page', () => {
	it('has words in both languages for every one', () => {
		for (const code of SAID_REFUSALS) {
			expect(en, code).toHaveProperty(`refused_${code}`);
			expect(bn, code).toHaveProperty(`refused_${code}`);
		}
	});

	it('finds the words by the code of the first problem', () => {
		expect(saidRefusalKey(refused('address_not_found'))).toBe('refused_address_not_found');
		expect(saidRefusalKey(refused('otp_invalid'))).toBeNull();
		expect(saidRefusalKey(new Error('offline'))).toBeNull();
	});

	it('reads no code where there is none', () => {
		expect(apiIssueCode(refused('review_not_found'))).toBe('review_not_found');
		for (const error of [null, undefined, {}, { error: null }, { error: { error: { issues: [] } } }, refused(7)]) {
			expect(apiIssueCode(error)).toBe('');
		}
	});
});
