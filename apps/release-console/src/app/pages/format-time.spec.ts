import { expect, it } from 'vitest';

import { day } from './format-time';

/** The day a key or a token ends, as the Connections page writes it. */
it('writes the day in India, and a dash when there is none', () => {
	expect(day('2027-03-31T18:29:59.000Z')).toBe('2027-03-31');
	expect(day('2027-03-31T18:30:00.000Z')).toBe('2027-04-01');
	expect(day('2027-04-01')).toBe('2027-04-01');
	expect([day(null), day(undefined), day('')]).toEqual(['—', '—', '—']);
});
