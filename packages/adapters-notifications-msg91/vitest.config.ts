import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		// GitHub's four cores, counting coverage, need several times what a desk computer needs: a case of two seconds here ran
		// out of the usual five there. A case that hangs is still stopped.
		testTimeout: 15_000,
		include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
	},
});
