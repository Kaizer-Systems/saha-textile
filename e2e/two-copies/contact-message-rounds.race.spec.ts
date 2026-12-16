import { test } from '@playwright/test';

import { WAITS_FOR, needTwoCopies } from './copies';

/**
 * N-01 (NCOPY-DESIGN §3.4): a Contact Us message sent while both copies' rounds run every 5 s (JOB_SPEED=60) lands in
 * the Contact Us mailbox once. The fix landed in 0d298f1e8 (a claim, a fixed Message-ID, a unique gmailMessageId) and
 * the round is leased since 57ac5a1c9; the import count is the mailbox's, so the race waits for a stand-in Gmail.
 */
test.describe('Contact Us messages across two API copies', () => {
	test.beforeEach(needTwoCopies);

	test('one message is imported once while both copies run the round', async () => {
		test.fixme(true, WAITS_FOR.gmail);
	});
});
