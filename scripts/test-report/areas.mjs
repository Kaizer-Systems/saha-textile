/**
 * The workspaces `pnpm coverage` measures, and the areas CI splits them into (developer, 2026-12-26): a job for each
 * area, so a red one names the part that failed, and an area whose code a change leaves alone is skipped.
 *
 * An area's code is
 *   - its own workspaces,
 *   - every workspace package they are built from, read from their package.json files: a change to the shared rules
 *     (`core-domain`, `contracts`) tests every app that uses them,
 *   - the files elsewhere that its code or tests read (`reads`),
 *   - the set-up every area shares (SETUP).
 * areas.test.mjs fails when a workspace is in no area, or when code or a test reads a file its area doesn't list.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export const WORKSPACES = {
	storefront: { dir: 'apps/storefront', angular: true },
	// The dark-theme spec reads the generated dark stylesheet, which only `styles` (run by the admin's
	// dev and build scripts) makes; a fresh checkout such as CI's coverage job has none.
	admin: {
		dir: 'apps/admin',
		angular: true,
		generated: { file: 'public/assets/css/theme-dark.gen.css', script: 'styles' },
	},
	// test/purchasing-flow.test.ts runs purchases and stock end to end on MongoDB, so the API gets the
	// test login too. Every API test that touches a database names its own `saha_textile_it_*` database.
	api: { dir: 'apps/api', mongo: true },
	'release-console': { dir: 'apps/release-console', angular: true },
	'release-console-api': { dir: 'apps/release-console-api' },
	'release-console-agent': { dir: 'apps/release-console-agent' },
	'server-scaler': { dir: 'apps/server-scaler' },
	'portal-service': { dir: 'apps/portal-service' },
	'adapters-db-mongo': { dir: 'packages/adapters-db-mongo', mongo: true },
	'core-domain': { dir: 'packages/core-domain' },
	contracts: { dir: 'packages/contracts' },
	'http-transport': { dir: 'packages/http-transport' },
	'adapters-notifications-msg91': { dir: 'packages/adapters-notifications-msg91' },
	'adapters-storage-spaces': { dir: 'packages/adapters-storage-spaces' },
	'adapters-auth': { dir: 'packages/adapters-auth' },
	'adapters-queue-bullmq': { dir: 'packages/adapters-queue-bullmq' },
	'adapters-image-sharp': { dir: 'packages/adapters-image-sharp' },
	'adapters-youtube': { dir: 'packages/adapters-youtube' },
	'adapters-payments': { dir: 'packages/adapters-payments' },
	'adapters-cdn-cloudflare': { dir: 'packages/adapters-cdn-cloudflare' },
	'adapters-archive-zip': { dir: 'packages/adapters-archive-zip' },
	'adapters-fx': { dir: 'packages/adapters-fx' },
	'adapters-geo': { dir: 'packages/adapters-geo' },
	'adapters-gst-edocs': { dir: 'packages/adapters-gst-edocs' },
	'adapters-mail-gmail': { dir: 'packages/adapters-mail-gmail' },
	'adapters-pdf-chromium': { dir: 'packages/adapters-pdf-chromium' },
	'email-templates': { dir: 'packages/email-templates' },
	// Test-only: plays CCAvenue and PayPal for local and e2e stacks; never shipped (its own test checks that).
	'gateway-simulator': { dir: 'packages/gateway-simulator' },
	'release-console-contracts': { dir: 'packages/release-console-contracts' },
};

/** Each area with the workspaces it measures. `job` is its job in ci.yml. */
export const AREAS = {
	shop: {
		title: 'Shop',
		job: 'test-shop',
		workspaces: ['storefront'],
		reads: ['apps/api/src/infra/log-masking.ts'],
	},
	admin: { title: 'Admin', job: 'test-admin', workspaces: ['admin'], reads: [] },
	api: {
		title: 'API, workers, Redis and search',
		job: 'test-api',
		workspaces: [
			'api',
			'adapters-notifications-msg91',
			'adapters-storage-spaces',
			'adapters-auth',
			'adapters-queue-bullmq',
			'adapters-image-sharp',
			'adapters-youtube',
			'adapters-payments',
			'adapters-cdn-cloudflare',
			'adapters-archive-zip',
			'adapters-fx',
			'adapters-geo',
			'adapters-gst-edocs',
			'adapters-mail-gmail',
			'adapters-pdf-chromium',
			'email-templates',
			'gateway-simulator',
		],
		reads: [
			'apps/storefront/public/assets/data/',
			'apps/storefront/public/assets/images/data/themes/',
			'docker/production/required-secrets.txt',
			'e2e/fixtures/geo/',
			'scripts/secrets/test-login.mjs',
			'scripts/test-support/',
		],
	},
	database: {
		title: 'Database',
		job: 'test-database',
		workspaces: ['adapters-db-mongo'],
		reads: [
			'apps/api/test/parcel-rows.ts',
			'apps/developer-portal-scalar/src/main.ts',
			'apps/developer-portal/src/css/nextgen-theme.css',
			'apps/storefront/public/assets/data/',
			'docs/_data/instruments/schema-nebula.json',
			'scripts/test-support/',
		],
	},
	console: {
		title: 'Release Console',
		job: 'test-console',
		workspaces: ['release-console', 'release-console-api', 'release-console-agent', 'release-console-contracts'],
		reads: ['.release-console.json', 'packages/core-domain/src/days/'],
	},
	shared: {
		title: 'Shared rules and small services',
		job: 'test-shared',
		workspaces: ['core-domain', 'contracts', 'http-transport', 'server-scaler', 'portal-service'],
		reads: ['docker/production/bin/', 'scripts/ca-questionnaire/', 'scripts/portal/serve.mjs', 'scripts/secrets/'],
	},
};

/** What every area is installed, built or measured with: a change here runs them all. */
export const SETUP = [
	'.github/actions/',
	'.github/workflows/ci.yml',
	'.nvmrc',
	'package.json',
	'packages/config/',
	'pnpm-lock.yaml',
	'pnpm-workspace.yaml',
	'scripts/coverage.mjs',
	'scripts/test-report/',
	'tsconfig.base.json',
	'turbo.json',
];

/** Every workspace of the repository by its package name: its folder and the workspace packages it asks for. */
export function workspacePackages(root = ROOT) {
	const found = new Map();
	for (const parent of ['apps', 'packages']) {
		for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const dir = `${parent}/${entry.name}`;
			let described;
			try {
				described = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
			} catch {
				continue; // A folder that is no workspace, such as one a build left behind.
			}
			const asked = { ...described.dependencies, ...described.devDependencies };
			found.set(described.name, {
				dir,
				uses: Object.keys(asked).filter((name) => String(asked[name]).startsWith('workspace:')),
			});
		}
	}
	return found;
}

/** The folders (ending in `/`) and files that are an area's code, the shared set-up apart. */
export function areaCode(area, packages = workspacePackages()) {
	const byDir = new Map([...packages.values()].map((entry) => [entry.dir, entry]));
	const dirs = new Set();
	const add = (entry) => {
		if (!entry || dirs.has(entry.dir)) return;
		dirs.add(entry.dir);
		for (const name of entry.uses) add(packages.get(name));
	};
	for (const name of AREAS[area].workspaces)
		add(byDir.get(WORKSPACES[name].dir) ?? { ...WORKSPACES[name], uses: [] });
	return [...[...dirs].map((dir) => `${dir}/`), ...AREAS[area].reads];
}

/** True when a file is one of the paths, or lies in one that is a folder. */
export const covers = (paths, file) =>
	paths.some((path) => (path.endsWith('/') ? file.startsWith(path) : file === path));

/** The areas whose code a list of changed files touches, in their order above. */
export function changedAreas(files, packages = workspacePackages()) {
	const all = Object.keys(AREAS);
	if (files.some((file) => covers(SETUP, file))) return all;
	return all.filter((area) => {
		const code = areaCode(area, packages);
		return files.some((file) => covers(code, file));
	});
}
