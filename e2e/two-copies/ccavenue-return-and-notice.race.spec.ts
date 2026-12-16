import { test } from '@playwright/test';

import { WAITS_FOR, needTwoCopies } from './copies';

/**
 * N-07 and N-08 (NCOPY-DESIGN §3.4): CCAvenue’s return and its server notice for one payment arrive at different copies at the same moment. It must leave one payment, the bag cleared once, the coupon counted once (one use row), one gift card per bought line, one card notice, one sale journal, one Order confirmed. Runs in the gateway round of
 * `pnpm e2e:stack -- --two-copies`, where both copies take payments from the gateway simulator.
 */
test.describe('CCAvenue’s return and server notice across two API copies', () => {
	test.beforeEach(needTwoCopies);

	test('CCAvenue’s return and its server notice for one payment arrive at different copies at the same moment', async () => {
		test.fixme(true, WAITS_FOR.simulatorRace);
	});
});
