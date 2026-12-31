import { describe, expect, it } from 'vitest';

import { refused } from '@core/accounts/cash-short.testing';

import { profileRefusalKey } from './profile-refusal';

describe('why a change of an image profile was refused', () => {
	it('names a rule of the profiles in the words of their pages', () => {
		expect(profileRefusalKey(refused('in_use'))).toBe('profile_error_in_use');
		expect(profileRefusalKey(refused('unknown_family'))).toBe('profile_error_unknown_family');
	});

	it('says a profile somebody deleted meanwhile is gone', () => {
		expect(profileRefusalKey(refused('image_profile_not_found'))).toBe('refused_image_profile_not_found');
	});

	it('keeps the general words for any other failure', () => {
		expect(profileRefusalKey(refused('unheard_of'))).toBe('profile_error_unknown');
		expect(profileRefusalKey(new Error('down'))).toBe('profile_error_unknown');
	});
});
