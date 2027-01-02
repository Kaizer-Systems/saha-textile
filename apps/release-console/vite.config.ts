/// <reference types="vitest" />

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import angular from '@analogjs/vite-plugin-angular';
import { type Plugin, build, defaultClientConditions, defineConfig } from 'vite';

/**
 * Builds `src/service-worker/sw.ts` to `/sw.js` once the app is built: one plain script (a service worker cannot load
 * modules everywhere), named by the build's fingerprint (the page names every built file, so it changes with them),
 * which is the same 12 characters the console's API reports as its build. Builds only: development has no worker.
 *
 * The worker reads the push contract from its source (`@saha-textile/source` in the contracts' package exports): the
 * compiled contracts are CommonJS, which a bundle keeps whole, zod included; from the source it keeps only the zod/mini
 * pieces that schema uses, so the worker stays a few tens of kilobytes.
 */
function serviceWorker(): Plugin {
	let root = '';
	let outDir = '';
	return {
		name: 'release-console-service-worker',
		apply: 'build',
		configResolved(config) {
			root = config.root;
			outDir = resolve(config.root, config.build.outDir);
		},
		async closeBundle() {
			const page = readFileSync(join(outDir, 'index.html'));
			const fingerprint = createHash('sha256').update(page).digest('hex').slice(0, 12);
			await build({
				configFile: false,
				root,
				logLevel: 'warn',
				publicDir: false,
				define: { __RC_BUILD__: JSON.stringify(fingerprint) },
				resolve: { conditions: ['@saha-textile/source', ...defaultClientConditions] },
				build: {
					outDir,
					emptyOutDir: false,
					target: 'es2022',
					lib: {
						entry: resolve(root, 'src/service-worker/sw.ts'),
						formats: ['iife'],
						name: 'releaseConsoleWorker',
						fileName: () => 'sw.js',
					},
				},
			});
		},
	};
}

// The Release Console: a client-only Angular app on the owner's computer (no server rendering,
// never deployed). Its local API listens on 127.0.0.1:4410.
export default defineConfig(() => ({
	server: { port: 4400, host: 'localhost', strictPort: true },
	preview: { port: 4400, host: 'localhost', strictPort: true },
	build: { target: ['es2022'] },
	resolve: { mainFields: ['module'] },
	// The shared contracts are compiled to CommonJS; pre-bundling turns them into ES modules in dev.
	optimizeDeps: { include: ['@saha-textile/release-console-contracts'] },
	plugins: [angular({ tsconfig: 'tsconfig.app.json' }), serviceWorker()],
	test: {
		// GitHub's four cores, counting coverage, need several times what a desk computer needs: a case of two seconds here ran
		// out of the usual five there. A case that hangs is still stopped.
		testTimeout: 15_000,
		globals: true,
		environment: 'jsdom',
		setupFiles: ['src/test-setup.ts'],
		include: ['**/*.spec.ts'],
		reporters: ['default'],
	},
}));
