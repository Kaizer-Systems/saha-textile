/// <reference types="vitest" />

import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';

import angular from '@analogjs/vite-plugin-angular';
import { defineConfig } from 'vite';

import { stripDarkRules } from './scripts/dark-theme.mjs';

const appPath = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/** Machine-local mkcert pair, or `null` when absent — see the storefront config. */
const localHttps = (() => {
	try {
		return {
			key: readFileSync(appPath('../../certs/localhost-key.pem')),
			cert: readFileSync(appPath('../../certs/localhost-cert.pem')),
		};
	} catch {
		return null;
	}
})();

// AnalogJS (Vite) build for the admin. Platform swap only — the app still uses
// Angular Router config + NGXS + ngx-translate (those migrate in later phases).
/**
 * The build this bundle comes from (Release Console, Client versions): `BUILD_ID` from the image
 * build (a short commit), sent as `x-client-build`; any other value leaves the header off.
 */
const clientBuild = /^[a-z0-9]{7,40}$/.test(process.env['BUILD_ID'] ?? '') ? (process.env['BUILD_ID'] ?? '') : '';

export default defineConfig(() => ({
	define: { __CLIENT_BUILD__: JSON.stringify(clientBuild) },
	server: {
		port: 4300,
		host: 'localhost',
		// TLS locally so operator session cookies carry the same `Secure` + `__Host-`
		// attributes here as in production. `pnpm setup:local-https`.
		...(localHttps ? { https: localHttps } : {}),
	},
	css: {
		// Dark mode is its own file (`public/assets/css/theme-dark.gen.css`, built by the `styles`
		// script and linked only in dark mode), so its rules leave the main stylesheet.
		postcss: { plugins: [stripDarkRules()] },
		preprocessorOptions: {
			scss: {
				// The Fastkart theme + Bootstrap 5.3 lean on Sass APIs Dart Sass marks
				// deprecated; quiet the noise (no behavioural effect).
				quietDeps: true,
				silenceDeprecations: [
					'import',
					'global-builtin',
					'color-functions',
					'mixed-decls',
					'legacy-js-api',
					'slash-div',
				],
			},
		},
	},
	build: {
		target: ['es2020'],
	},
	resolve: {
		mainFields: ['module'],
		// Mirror the tsconfig path aliases so Vite/Nitro resolve + bundle them
		// (otherwise the SSR build externalises '@data-access/*' etc. as if they
		// were npm scoped packages).
		alias: {
			'@layout': appPath('./src/app/layout'),
			'@shared': appPath('./src/app/shared'),
			'@features': appPath('./src/app/features'),
			'@data-access': appPath('./src/app/data-access'),
			'@core': appPath('./src/app/core'),
		},
	},
	// The development server alone reads this; the build takes nothing from it.
	optimizeDeps: {
		include: [
			// Found late, these make Vite rebundle mid-load, and the page then mixes two copies of Angular
			// (NG0203 from the loading bar). Listing them keeps the first bundle complete.
			'@ngx-loading-bar/core',
			'@ngx-loading-bar/http-client',
			'@ngx-loading-bar/router',
		],
	},
	// SPA / client-rendered via the standalone Angular Vite plugin (no Nitro/SSR).
	// The admin is internal (behind login) — SSR adds no SEO/first-paint value and
	// conflicts with the zone.js-based Fastkart app. File-based routing + PWA come
	// in later phases on top of this client build.
	plugins: [angular()],
	test: {
		globals: true,
		environment: 'jsdom',
		setupFiles: ['src/test-setup.ts'],
		include: ['**/*.spec.ts'],
		reporters: ['default'],
		// A worker that holds more is started anew. Without a limit each may take its share of the whole computer's memory (2 Jan
		// 2027: 6 GB after half a minute), and the Mac once restarted for it.
		vmMemoryLimit: '1GB',
		// As in the API's and the database's tests: GitHub's four cores, counting coverage, draw a form of many lists four to
		// five times slower than a desk computer, and a case of one second here ran out of the usual five there.
		testTimeout: 15_000,
	},
}));
