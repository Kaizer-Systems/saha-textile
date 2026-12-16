import { test } from '@playwright/test';

import { WAITS_FOR, needTwoCopies } from './copies';

/**
 * N-08 (NCOPY-DESIGN §3.4): PayPal’s webhook reaches one copy while the buyer’s return reaches the other. It must leave one capture per PayPal-Request-Id at the gateway simulator, one payment. Runs in the gateway round of
 * `pnpm e2e:stack -- --two-copies`, where both copies take payments from the gateway simulator.
 */
test.describe('PayPal’s webhook beside the return across two API copies', () => {
	test.beforeEach(needTwoCopies);

	test('PayPal’s webhook reaches one copy while the buyer’s return reaches the other', async () => {
		test.fixme(true, WAITS_FOR.simulatorRace);
	});
});
