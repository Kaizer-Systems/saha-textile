#!/usr/bin/env node
/**
 * Opens each app on its development server, as someone working on it does, and fails when a page does not come alive.
 *
 *   pnpm exec turbo run build --filter='@saha-textile/admin^...' --filter='@saha-textile/storefront^...'
 *   node e2e/stack/dev-servers.mjs             both apps
 *   node e2e/stack/dev-servers.mjs admin       one of them (admin, storefront)
 *
 * The browser suite walks production builds, and the unit tests load one file at a time. Neither sees a loop of imports:
 * the build puts the modules of a chunk in an order that works, while the development server sends each module as the
 * browser asks for it, so a loop leaves a constant unset when it is first read ("Cannot access 'X' before
 * initialization") and the page stays blank. The same goes for a value taken from a workspace package, which the build
 * bundles and the development server sends as it is ("does not provide an export named"). This opens, in the installed
 * Chrome:
 *
 *   the admin's sign-in page, and signed in every page that takes a value from the roots of `contracts` or `core-domain`
 *   the shop's home page, a Page Builder preview link that is live, the same link once it has ended, and home again
 *
 * and fails on:
 *
 *   an error the page did not catch       (a module that would not load, a constant read too early)
 *   a page with nothing on it             (the sign-in form, an admin page or the shop's header and footer never came)
 *   a shop page the browser never took over, which looks right and answers no click
 *   an ended preview link that is not a plain 404, or that stops the shop's server
 *
 * It needs no database and no API. Each server is started on a port of its own (E2E_DEV_ADMIN_PORT, 4301;
 * E2E_DEV_SHOP_PORT, 4201) and stopped at the end, and the script itself stands where the API would be
 * (E2E_DEV_API_PORT, 4109), so a server already running on this computer is never asked anything. It answers who is
 * signed in and what a preview link holds, and "not available" to every other call. The packages both apps read from
 * their `dist` must be built first (the command above).
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

import { chromium } from '@playwright/test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const KEY = resolve(ROOT, 'certs/localhost-key.pem');
const CERT = resolve(ROOT, 'certs/localhost-cert.pem');
/** Both apps' own rule: HTTPS with this computer's certificate, plain HTTP on a checkout that has none. */
const SECURE = existsSync(KEY) && existsSync(CERT);
const originOn = (port) => `${SECURE ? 'https' : 'http'}://localhost:${port}`;

const API = originOn(process.env.E2E_DEV_API_PORT || '4109');

/** A preview link's one-time code, and the session it is swapped for; both mean nothing outside this check. */
const PREVIEW_CODE = 'the-dev-servers-check-opens-this-preview-link-once';
const PREVIEW_SESSION = 'the-dev-servers-check-draws-this-draft-page';
const PREVIEW_WORDS = 'Drawn on the development server';

/**
 * The admin pages that take a value, not only a type, from the roots of the contracts and core-domain packages, which
 * are CommonJS: the build reads such a value where the browser may not, so a page can be complete in one and blank on
 * the other.
 */
const PAGES_WITH_PACKAGE_VALUES = [
	'/order',
	'/order/create',
	'/admin-user',
	'/admin-user/create',
	'/role',
	'/role/create',
	'/setting/notifications',
	'/accounts/settlements',
	'/accounts/import',
	'/accounts/reports/cash-paid-over-limit',
	'/cash/exchange',
	'/payroll/runs',
	'/payroll/advances',
	'/setting/commission-rules/rules',
];

/** The server sends the header and footer; Angular takes the `ngh` marks off as the browser takes them over. */
async function shopPageAlive(page) {
	await page.locator('app-header').first().waitFor({ state: 'visible' });
	await page.locator('app-footer').first().waitFor({ state: 'attached' });
	await page.locator('app-header:not([ngh])').first().waitFor({ state: 'attached' });
}

/**
 * Each app's pages, in the order they are opened, one after another in one browser. `alive` waits until the page has
 * come alive; `status` is what the server must answer, 200 when it is not said.
 */
const APPS = {
	admin: {
		port: process.env.E2E_DEV_ADMIN_PORT || '4301',
		pages: [
			{
				address: '/auth/login',
				/** The sign-in form, drawn by the browser alone. */
				alive: async (page) => {
					await page.locator('form input').first().waitFor({ state: 'visible' });
					await page.locator('form button').first().waitFor({ state: 'visible' });
				},
			},
			...PAGES_WITH_PACKAGE_VALUES.map((address) => ({
				address,
				signedIn: true,
				/** The page itself, inside the admin's frame. Drawn without the frame, it is an error page or the sign-in. */
				alive: async (page) => {
					const drawn = page.locator('.page-body > router-outlet + :not(app-footer)');
					const without = page.locator(
						'app-root > router-outlet + :not(app-idle-lock-modal, :has(.page-body))',
					);
					await drawn.or(without).first().waitFor({ state: 'attached' });
					if (await without.count())
						throw new Error(`instead: ${(await without.innerText()).split('\n')[0]}`);
				},
			})),
		],
	},
	storefront: {
		port: process.env.E2E_DEV_SHOP_PORT || '4201',
		pages: [
			{ address: '/en/', alive: shopPageAlive },
			{
				address: `/en/__preview/home?code=${PREVIEW_CODE}`,
				name: 'a live preview link',
				alive: async (page) => {
					await shopPageAlive(page);
					await page.getByText(PREVIEW_WORDS).waitFor({ state: 'visible' });
					if (page.url().includes(PREVIEW_CODE)) throw new Error('its code stayed in the address');
				},
			},
			{
				address: `/en/__preview/home?code=${PREVIEW_CODE}`,
				name: 'the same preview link, ended',
				status: 404,
				alive: (page) => page.getByText('No such preview').first().waitFor({ state: 'visible' }),
			},
			{ address: '/en/', name: '/en/ after the ended link', alive: shopPageAlive },
		],
	},
};

/** Longest a server may take to answer, and a page to come alive: the first start prepares the dependencies. */
const START_MS = 180_000;
const PAGE_MS = 180_000;

/** The answers the pages above cannot do without: who is signed in, and what the preview link holds. */
const answers = {
	signedIn: false,
	codeUsed: false,
	/** What a call is answered with; nothing when this check has no answer for it. */
	async to(request) {
		const { pathname, searchParams } = new URL(request.url, API);
		if (pathname === '/auth/admin/me' && this.signedIn) return ADMINISTRATOR;
		if (pathname === '/storefront/preview/exchange') {
			let body = '';
			for await (const chunk of request) body += chunk;
			if (this.codeUsed || JSON.parse(body).code !== PREVIEW_CODE) return null;
			this.codeUsed = true;
			return { token: PREVIEW_SESSION };
		}
		if (pathname === '/storefront/preview/layout' && searchParams.get('token') === PREVIEW_SESSION) return DRAFT;
		return null;
	},
};

/** The administrator, who may open every page. */
const ADMINISTRATOR = {
	user: {
		id: 'usr_dev_servers',
		email: 'dev-servers@saha-textile.test',
		emailVerified: true,
		username: null,
		role: 'admin',
		status: 'active',
		pinConfigured: false,
		preferredLoginMethod: 'password',
		lastLoginAt: null,
	},
	permissions: createRequire(resolve(ROOT, 'apps/admin/package.json'))('@saha-textile/contracts').PERMISSION_CODES,
	administrator: true,
	session: { audience: 'admin', expiresAt: '2100-01-01T00:00:00.000Z', refreshExpiresAt: '2100-01-01T00:00:00.000Z' },
	financialYear: { startMonth: 4, current: { from: '2026-04-01', to: '2027-03-31', label: '2026-27' } },
};

/** A draft of the home page: the newsletter strip alone, under words of this check's own. */
const DRAFT = {
	pageType: 'home',
	revisionId: 'rev_dev_servers',
	refreshAt: null,
	settings: null,
	sections: [
		{
			id: 'news',
			type: 'newsletter',
			look: { spaceAbove: 'none', spaceBelow: 'm', width: 'page', align: 'start', background: 'none' },
			screens: { phone: true, tablet: true, computer: true },
			arrangement: null,
			phoneSides: null,
			pieces: [],
			title: PREVIEW_WORDS,
			description: null,
			subtitle: null,
			source: null,
			sourceIds: [],
			cards: null,
			leaveOutSoldOut: null,
		},
	],
};

/** Stands where the API would be: every call is answered at once, those of `answers` with something in it. */
async function standInForTheApi() {
	const answer = async (request, response) => {
		const asked = request.method === 'OPTIONS' ? null : await answers.to(request);
		response.writeHead(request.method === 'OPTIONS' ? 204 : asked ? 200 : 503, {
			'access-control-allow-origin': request.headers.origin ?? '*',
			'access-control-allow-credentials': 'true',
			'access-control-allow-headers': request.headers['access-control-request-headers'] ?? '*',
			'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE',
			'content-type': 'application/json',
		});
		response.end(request.method === 'OPTIONS' ? '' : JSON.stringify(asked ?? { message: 'No API in this check' }));
	};
	const server = SECURE
		? createHttpsServer({ key: readFileSync(KEY), cert: readFileSync(CERT) }, answer)
		: createHttpServer(answer);
	await new Promise((ready, failed) => {
		server.once('error', failed);
		server.listen(Number(new URL(API).port), 'localhost', ready);
	});
	return server;
}

/** Starts one app's development server; resolves once it says it is ready. What it printed is kept for a failure. */
function startServer(name, { port }) {
	const printed = [];
	const config = {
		apiUrl: API,
		siteUrl: originOn(APPS.storefront.port),
		adminUrl: originOn(APPS.admin.port),
	};
	const child = spawn('pnpm', ['exec', 'vite', '--port', port, '--strictPort'], {
		cwd: resolve(ROOT, 'apps', name),
		env: {
			...process.env,
			// The shop's server draws pages with these addresses, and calls the API at the second.
			SAHA_TEXTILE_PUBLIC_CONFIG: JSON.stringify(config),
			ST_API_INTERNAL_URL: API,
			NODE_OPTIONS: '--use-system-ca',
			FORCE_COLOR: '0',
		},
		stdio: ['ignore', 'pipe', 'pipe'],
		// Its own process group, so stopping it stops what it started.
		detached: true,
	});
	const ready = new Promise((resolved, failed) => {
		const late = setTimeout(() => failed(new Error(`${name}: no "ready" after ${START_MS / 1000} s`)), START_MS);
		const read = (chunk) => {
			printed.push(stripVTControlCharacters(String(chunk)));
			if (/ready in/.test(printed.join(''))) {
				clearTimeout(late);
				resolved();
			}
		};
		child.stdout.on('data', read);
		child.stderr.on('data', read);
		child.once('error', failed);
		child.once('exit', (code) => {
			clearTimeout(late);
			failed(new Error(`${name}: the development server stopped (${code}) before it was ready`));
		});
	});
	return { child, ready, printed };
}

function stopServer(child) {
	if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
	return new Promise((gone) => {
		child.once('exit', gone);
		process.kill(-child.pid, 'SIGTERM');
	});
}

/** What a module that would not load, or was read too early, says where the app catches it and only prints it. */
const WOULD_NOT_LOAD = /SyntaxError|ReferenceError|dynamically imported module/;

/** What is wrong with one page, in words; empty when it came alive. */
async function open(app, wanted, context) {
	const problems = [];
	const page = await context.newPage();
	page.setDefaultTimeout(PAGE_MS);
	// An error the page did not catch ends the wait, whenever it came: nothing more will.
	const threw = new Promise((resolved) => {
		const say = (what) => {
			problems.push(what);
			resolved();
		};
		page.on('pageerror', (error) => say(`the page threw: ${error.message}`));
		page.on('console', (message) => {
			if (message.type() === 'error' && WOULD_NOT_LOAD.test(message.text()))
				say(`the page printed: ${message.text().split('\n')[0]}`);
		});
	});
	try {
		answers.signedIn = wanted.signedIn === true;
		const answer = await page.goto(`${originOn(app.port)}${wanted.address}`, { timeout: PAGE_MS });
		const status = wanted.status ?? 200;
		if (answer?.status() !== status) problems.push(`the server answered ${answer?.status()}, not ${status}`);
		else await Promise.race([wanted.alive(page), threw]);
		if (!problems.length && !(await page.locator('body').innerText()).trim()) problems.push('the page is empty');
	} catch (error) {
		problems.push(error instanceof Error ? error.message.split('\n')[0] : String(error));
	} finally {
		await page.close();
	}
	return problems;
}

/** Opens an app's pages on its development server; false when one of them did not come alive. */
async function check(name, app, browser) {
	const { child, ready, printed } = startServer(name, app);
	const context = await browser.newContext({ ignoreHTTPSErrors: true });
	let alive = true;
	const say = (page, from, problems) => {
		const took = `${((Date.now() - from) / 1000).toFixed(1)} s`;
		if (!problems.length) return console.log(`dev-servers: ${name} ${page} came alive (${took})`);
		alive = false;
		console.error(`dev-servers: ${name} ${page} did not come alive (${took})\n  ${problems.join('\n  ')}`);
	};
	const start = Date.now();
	try {
		await ready;
		// The app reads its addresses from /config.json, whose committed copy names the local servers: ours instead.
		await context.route('**/config.json', (route) =>
			route.fulfill({
				json: {
					apiUrl: API,
					siteUrl: originOn(APPS.storefront.port),
					adminUrl: originOn(APPS.admin.port),
					defaultLocale: 'en',
					googleClientId: '',
					facebookAppId: '',
				},
			}),
		);
		// Only the two servers above and the stand-in for the API are asked anything: no analytics, no maps, no local API.
		const ours = new Set([originOn(app.port), API]);
		await context.route(
			(url) => !ours.has(url.origin),
			(route) => route.abort(),
		);
		let from = start;
		for (const wanted of app.pages) {
			say(wanted.name ?? wanted.address, from, await open(app, wanted, context));
			from = Date.now();
		}
	} catch (error) {
		say('development server', start, [error instanceof Error ? error.message.split('\n')[0] : String(error)]);
	} finally {
		await context.close();
		await stopServer(child);
	}
	if (!alive) console.error(`the server printed:\n${printed.join('').trim().split('\n').slice(-20).join('\n')}`);
	return alive;
}

const asked = process.argv.slice(2).filter((argument) => argument !== '--');
const unknown = asked.filter((name) => !(name in APPS));
if (unknown.length) {
	console.error(`dev-servers: no such app: ${unknown.join(', ')} (${Object.keys(APPS).join(', ')})`);
	process.exit(2);
}

const api = await standInForTheApi();
const browser = await chromium.launch({ channel: 'chrome' });
let failed = false;
try {
	for (const [name, app] of Object.entries(APPS))
		if (!asked.length || asked.includes(name)) failed = !(await check(name, app, browser)) || failed;
} finally {
	await browser.close();
	api.close();
}
process.exit(failed ? 1 : 0);
