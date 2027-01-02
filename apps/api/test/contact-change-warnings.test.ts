import { describe, expect, it } from 'vitest';

import { contactChangeWarnings } from '../src/storefront/contact-change-warnings';

/** Who is warned when a sign-in email or mobile changes: the details the account held before, as many as it had. */
describe('the warnings of a changed email or mobile', () => {
	const warned = (held: { email: string | null; phone: string | null }, field: 'email' | 'phone', to: string) =>
		contactChangeWarnings({ id: 'cus_1', ...held }, field, to).map((one) => [
			one.channel,
			one.destination,
			one.variables,
		]);
	const email = 'ananya@example.test';
	const phone = '+919830012345';

	it('warns the old mobile and the email of a new mobile, by its last four digits', () => {
		expect(warned({ email, phone }, 'phone', '+919831144417')).toEqual([
			['sms', phone, { var: '4417' }],
			['email', email, { field: 'mobile number', masked_value: 'one ending 4417' }],
		]);
	});

	it('warns only what the account held: a first mobile, or an account without an email', () => {
		expect(warned({ email, phone: null }, 'phone', '+919831144417').map(([channel]) => channel)).toEqual(['email']);
		expect(warned({ email: null, phone }, 'phone', '+919831144417').map(([channel]) => channel)).toEqual(['sms']);
	});

	it('warns the old email of a new one, by its first two letters, and nobody of a first email', () => {
		expect(warned({ email, phone }, 'email', 'new.one@example.test')).toEqual([
			['email', email, { field: 'email address', masked_value: 'ne•••@example.test' }],
		]);
		expect(warned({ email: null, phone }, 'email', 'new.one@example.test')).toEqual([]);
	});
});
