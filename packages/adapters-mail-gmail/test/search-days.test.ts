import { afterEach, describe, expect, it, vi } from 'vitest';

import { indiaSearchDays } from '../src/search-days.js';

const seconds = (at: string) => Date.parse(at) / 1000;

describe('a day in a mail search', () => {
	afterEach(() => void vi.unstubAllEnvs());

	it.each(['UTC', 'Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Australia/Lord_Howe'])(
		'starts at midnight in India on a server in %s',
		(zone) => {
			vi.stubEnv('TZ', zone);
			const april = seconds('2027-04-01T00:00:00+05:30');
			expect(indiaSearchDays('after:2027/04/01 before:2027/04/02')).toBe(
				`after:${april} before:${april + 86_400}`,
			);
			expect(indiaSearchDays('newer:2027-4-1 OLDER:04/01/2027')).toBe(`newer:${april} OLDER:${april}`);
			expect(indiaSearchDays('from:riya -after:2028/02/29 (before:2028/02/29)')).toBe(
				`from:riya -after:${seconds('2028-02-29T00:00:00+05:30')} (before:${seconds('2028-02-29T00:00:00+05:30')})`,
			);
		},
	);

	it('leaves everything else as it was typed', () => {
		for (const typed of [
			'invoice 2027/04/01',
			'subject:"after:2027/04/01"',
			'after:1388552400',
			'after:2027/02/29',
			'after:soon',
			'newer_than:2d',
			'thereafter:2027/04/01',
			'after:2027/04/011',
		])
			expect(indiaSearchDays(typed)).toBe(typed);
	});
});
