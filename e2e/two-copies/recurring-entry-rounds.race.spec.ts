import { expect, test } from '@playwright/test';

import { withDatabase } from '../database';
import { adminOnEveryCopy, expectOnce, needTwoCopies, type CopyApi } from './copies';

/**
 * N-02 (NCOPY-DESIGN §3.4): a recurring entry makes one draft on its day, however many copies run its round. Since
 * b908d3a7e the draft and the entry's move are one transaction and the draft is keyed `recurring:<entry>:<day>`; since
 * 57ac5a1c9 the round is a leased timed job. With JOB_SPEED=60 both copies' hourly rounds come due every minute.
 */

/** Today in India, the day recurring entries are made on. */
const indianToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

test.describe('recurring entries across two API copies', () => {
	test.beforeEach(needTwoCopies);

	let copies: CopyApi[] = [];
	let dispose = async () => {};
	test.beforeAll(async () => {
		({ copies, dispose } = await adminOnEveryCopy());
	});
	test.afterAll(() => dispose());

	test('an entry due today gets one draft while both copies run the round', async () => {
		test.setTimeout(300_000);
		const today = indianToday();
		const day = Number(today.slice(8, 10));
		test.skip(day > 28, 'a day-of-month entry runs on days 1 to 28; today is later');
		const entry = await (copies[0] as CopyApi).ok<{ id: string }>('POST', '/admin/accounts/assets/recurring', {
			what: `Two-copy rent ${Date.now()}`,
			kind: 'journal',
			every: 'monthDay',
			day,
			lines: [{ narration: 'from the last bill' }, { narration: 'from the last bill' }],
			startOn: today,
		});
		const key = `recurring:${entry.id}:${today}`;
		const drafts = () => withDatabase((db) => db.collection('voucherDrafts').countDocuments({ key }));
		try {
			await expect.poll(drafts, { timeout: 180_000, intervals: [5_000] }).toBeGreaterThan(0);
			// Another round on each copy (a minute at JOB_SPEED=60) must find the day already made.
			await new Promise((done) => setTimeout(done, 75_000));
			await expectOnce(drafts, `draft for ${key}`);
		} finally {
			await (copies[1] as CopyApi).call('DELETE', `/admin/accounts/assets/recurring/${entry.id}`);
			await withDatabase((db) => db.collection('voucherDrafts').deleteMany({ key }));
		}
	});
});
