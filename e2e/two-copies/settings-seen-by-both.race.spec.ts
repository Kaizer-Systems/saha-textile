import { test } from '@playwright/test';

import { WAITS_FOR, needTwoCopies } from './copies';

/**
 * N-09, N-11 and N-12 (NCOPY-DESIGN §3.4): a change saved through one copy reaches the other within the change
 * signal's time: e-invoice settings (the order page's Connected label), a sale's prices, the online warehouse.
 */
test.describe('settings seen by both API copies', () => {
	test.beforeEach(needTwoCopies);

	test('e-invoice settings saved through one copy show Connected on the other (N-09)', async () => {
		test.fixme(true, WAITS_FOR.toWrite('6e112b548'));
	});

	test('a sale edited through one copy prices the item the same on the other (N-11)', async () => {
		test.fixme(true, WAITS_FOR.toWrite('480114414'));
	});

	test('a new online warehouse saved through one copy receives the other copy’s stock moves (N-12)', async () => {
		test.fixme(true, WAITS_FOR.toWrite('b95f481be'));
	});
});
