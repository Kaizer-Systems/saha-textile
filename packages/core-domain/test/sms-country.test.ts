import { describe, expect, it, vi } from 'vitest';

import { smsCountryNotOffered } from '../src/countries/index';

describe('an SMS to a country we don’t offer', () => {
	const countries = {
		notOfferedCountryOf: vi.fn(async (mobile: string) =>
			mobile.startsWith('+378') ? { code: 'SM', name: 'San Marino', callingCode: '378' } : null,
		),
	};

	it('is held for its number’s country, and for nothing else', async () => {
		expect(await smsCountryNotOffered({ channel: 'sms', destination: '+37866661212' }, countries)).toBe(true);
		expect(await smsCountryNotOffered({ channel: 'sms', destination: '+919830012345' }, countries)).toBe(false);
	});

	it('never asks about an email, and holds nothing without a list', async () => {
		countries.notOfferedCountryOf.mockClear();
		expect(await smsCountryNotOffered({ channel: 'email', destination: 'a@example.test' }, countries)).toBe(false);
		expect(countries.notOfferedCountryOf).not.toHaveBeenCalled();
		expect(await smsCountryNotOffered({ channel: 'sms', destination: '+37866661212' }, null)).toBe(false);
	});
});
