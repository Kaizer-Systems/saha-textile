import { describe, expect, it } from 'vitest';

import { companyYear, setCompanyYear, yearStartMonth } from './company-year';

/** Owner lock (12 Dec 2026): the admin's one copy of the company's books year, set from /me, never guessed. */
describe('the company’s books year', () => {
	it('answers the month /me sent, and refuses to guess before it has answered', () => {
		const july = { startMonth: 7, current: { from: '2026-07-01', to: '2027-06-30', label: '2026-27' } };
		setCompanyYear(july);
		expect([companyYear(), yearStartMonth()]).toEqual([july, 7]);
		setCompanyYear(null);
		expect(companyYear()).toBeNull();
		expect(() => yearStartMonth()).toThrow('company_year_not_loaded');
	});
});
