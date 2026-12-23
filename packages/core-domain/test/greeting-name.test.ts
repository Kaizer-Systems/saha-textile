import { describe, expect, it } from 'vitest';

import { greetingName } from '../src/index';

describe('the name a message greets someone by', () => {
	it('is the first word of the stored name, trimmed', () => {
		expect(greetingName('Ananya Das')).toBe('Ananya');
		expect(greetingName('  Kavita   Rani  Sen ')).toBe('Kavita');
		expect(greetingName('Riya')).toBe('Riya');
	});

	it('is nothing when there is no name', () => {
		expect(greetingName('   ')).toBe('');
		expect(greetingName(null)).toBe('');
		expect(greetingName(undefined)).toBe('');
	});
});
