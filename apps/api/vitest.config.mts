import { defineConfig } from 'vitest/config';

/**
 * Many suites here run the whole API against a real MongoDB, side by side. A case that takes a second alone takes
 * several on a loaded machine, so the limits are the database package's, not Vitest's 5 and 10 seconds: a case stopped
 * by the clock also leaves its rows half written for the next one, which then fails for no reason of its own.
 */
export default defineConfig({
	test: {
		// A developer's settings file holds the key that adds mail to the shop's real Inbox. No test ever gets it: a name
		// set here, blank too, is never read from the file.
		env: { GOOGLE_CONTACT_MAIL_KEY: '', CONTACT_MAIL_ADDRESS: '' },
		hookTimeout: 30_000,
		testTimeout: 15_000,
	},
});
