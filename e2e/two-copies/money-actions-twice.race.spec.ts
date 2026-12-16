import { test } from '@playwright/test';

import { WAITS_FOR, needTwoCopies } from './copies';

/**
 * N-03 and §1.5 note 8 (NCOPY-DESIGN §3.4): every money action is sent to both copies at once: a refund, a payment request’s cancel, a wallet refund, a refund racing a cancel. It must leave one accepted refund per refund reference at the simulator, one cancel call, one wallet entry and one refund voucher per action. Runs in the gateway round of
 * `pnpm e2e:stack -- --two-copies`, where both copies take payments from the gateway simulator.
 */
test.describe('money actions sent twice across two API copies', () => {
	test.beforeEach(needTwoCopies);

	test('every money action is sent to both copies at once: a refund, a payment request’s cancel, a wallet refund, a refund racing a cancel', async () => {
		test.fixme(true, WAITS_FOR.simulatorRace);
	});
});
