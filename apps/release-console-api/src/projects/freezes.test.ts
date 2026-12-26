import { afterEach, describe, expect, it, vi } from 'vitest';

import { freezesFrom, freezesOn, placeOf } from './freezes.js';

const lines = (...details: string[]) => details.map((detail) => ({ detail }));
/** A moment on India's clock. */
const india = (moment: string) => Date.parse(`${moment}+05:30`);
const production = { name: 'production', label: 'Production' };
const staging = { name: 'staging', label: 'Staging' };

afterEach(() => vi.unstubAllEnvs());

describe('a release freeze, read back from the audit', () => {
	it('keeps its two ends, its place and its reason, brackets and all', () => {
		expect(
			freezesFrom(
				lines(
					'Freeze 2026-12-27 18:00 to 2026-12-28 24:00 on Production: Sale event (both shops)',
					'Freeze 2026-11-25 to 2026-11-27 on Staging: Diwali',
					'Freeze 2026-12-01 to 2026-12-02: Year end: books',
					'Freeze 2026-12-01 to 2026-12-02 on every environment: ',
					'Something else',
				),
			),
		).toEqual([
			{ from: '2026-12-27T18:00', to: '2026-12-28T24:00', env: 'Production', why: 'Sale event (both shops)' },
			// Kept before freezes had times: its whole days, the last one to its end.
			{ from: '2026-11-25T00:00', to: '2026-11-27T24:00', env: 'Staging', why: 'Diwali' },
			{ from: '2026-12-01T00:00', to: '2026-12-02T24:00', env: 'every environment', why: 'Year end: books' },
			{ from: '2026-12-01T00:00', to: '2026-12-02T24:00', env: 'every environment', why: '' },
		]);
	});
});

describe('the freezes that are on', () => {
	const sale = freezesFrom(lines('Freeze 2026-12-27 18:00 to 2026-12-28 24:00 on Production: Sale'));

	it.each(['UTC', 'Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Australia/Lord_Howe'])(
		'start with their first minute and end before their last, in India’s time, on a server set to %s',
		(zone) => {
			vi.stubEnv('TZ', zone);
			const on = (moment: string) => freezesOn(sale, india(moment), production).length;
			expect(on('2026-12-27T17:59:59.999')).toBe(0);
			expect(on('2026-12-27T18:00:00')).toBe(1);
			// The end of the 28th is the first moment of the 29th.
			expect(on('2026-12-28T23:59:59.999')).toBe(1);
			expect(on('2026-12-29T00:00:00')).toBe(0);
		},
	);

	it('ends at the minute it says, not a minute later', () => {
		const short = freezesFrom(lines('Freeze 2026-12-27 18:00 to 2026-12-27 18:15 on Production: Switch'));
		expect(freezesOn(short, india('2026-12-27T18:14:59'), production)).toEqual([
			{ env: 'Production', until: '2026-12-27T18:15', why: 'Switch' },
		]);
		expect(freezesOn(short, india('2026-12-27T18:15:00'), production)).toEqual([]);
	});

	it('hold the place they name, by its label or its name, or every one, the last to end first', () => {
		const all = freezesFrom(
			lines(
				'Freeze 2026-12-27 00:00 to 2026-12-27 12:00 on production: By name',
				'Freeze 2026-12-26 00:00 to 2026-12-31 24:00 on every environment: Year end',
				'Freeze 2026-12-27 00:00 to 2026-12-28 24:00 on Production: By label',
			),
		);
		const at = india('2026-12-27T09:00');
		const why = (place?: typeof production) => freezesOn(all, at, place).map((f) => f.why);
		expect(why(production)).toEqual(['Year end', 'By label', 'By name']);
		expect(why(staging)).toEqual(['Year end']);
		// Where the form itself chooses the place, every running one is said.
		expect(why()).toEqual(['Year end', 'By label', 'By name']);
	});
});

describe('the place a release goes to', () => {
	it('is found by its name, its label or the GitHub target it deploys to', () => {
		const eu = { name: 'prod-mumbai', label: 'Mumbai' };
		expect(placeOf([staging, eu], 'staging')).toBe(staging);
		expect(placeOf([staging, eu], 'Mumbai')).toBe(eu);
		expect(placeOf([staging, eu], 'production')).toBe(eu);
		expect(placeOf([staging], 'production')).toEqual({ name: 'production', label: 'production' });
	});
});
