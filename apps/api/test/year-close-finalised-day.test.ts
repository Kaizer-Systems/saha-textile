import type { YearFinalise } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { YearCloseService } from '../src/ledger/year-close';
import { dayChecks, dayRefusal } from './day-checks';

/** The day a closed year was approved, audited or filed: after the year ended, and up to today. */

const YEAR = '2026-27';
const administrator = { userId: 'adm_owner', permissions: ['accounts.lock'] } as never;

/** A closed year, over books that answer only what the mark's day is judged by. */
function build() {
	const save = vi.fn();
	const none = {} as never;
	const service = new YearCloseService(
		{ get: async () => ({ year: YEAR, closedAt: '2027-05-02T06:00:00.000Z', revision: 1 }), save } as never,
		none,
		none,
		none,
		none,
		none,
		none,
		none,
		none,
		none,
		{ getProfile: async () => null } as never,
		none,
		{ isSuperAdmin: async () => true } as never,
		none,
		none,
		none,
		null,
		null,
		dayChecks(),
	);
	return { service, save };
}

describe('marking a year finalised', () => {
	const write = (on: string): YearFinalise => ({ basis: 'audited', on, reference: 'Audit report of 2026-27' });

	it('refuses a day still to come and one inside the year, and changes nothing', async () => {
		const { service, save } = build();
		const now = new Date('2027-06-01T06:00:00.000Z');
		await expect(service.finalise(YEAR, write('2027-06-02'), administrator, now)).rejects.toMatchObject(
			dayRefusal('finalised_day_in_future'),
		);
		await expect(service.finalise(YEAR, write('2027-03-31'), administrator, now)).rejects.toMatchObject(
			dayRefusal('finalised_day_inside_year'),
		);
		expect(save).not.toHaveBeenCalled();
	});
});
