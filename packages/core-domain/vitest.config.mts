import { defineConfig } from 'vitest/config';

/**
 * Several cases here try thousands of made-up files, sales and bills one after the other. A case that takes three
 * seconds alone takes more than Vitest's usual five on a loaded or slower machine that also counts the lines, and is
 * then stopped by the clock although nothing is wrong. A case that hangs is still stopped, a little later.
 */
export default defineConfig({
	test: {
		testTimeout: 60_000,
	},
});
