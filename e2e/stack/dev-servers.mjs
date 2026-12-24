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
 * initialization") and the page stays blank. This opens the admin's sign-in page and the shop's home page in the
 * installed Chrome and fails on:
 *
 *   an error the page did not catch       (a module that would not load, a constant read too early)
 *   a page with nothing on it             (the admin's sign-in form or the shop's header and footer never came)
 *   a shop page the browser never took over, which looks right and answers no click
 *
 * It needs no database and no API. Each server is started on a port of its own (E2E_DEV_ADMIN_PORT, 4301;
 * E2E_DEV_SHOP_PORT, 4201) and stopped at the end, and every call for the API is answered "not available" by the script
 * itself (E2E_DEV_API_PORT, 4109), so a server already running on this computer is never asked anything. The packages
 * both apps read from their `dist` must be built first (the command above).
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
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

const APPS = {
	admin: {
		port: process.env.E2E_DEV_ADMIN_PORT || '4301',
		page: '/auth/login',
		/** The sign-in form, drawn by the browser alone. */
		alive: async (page) => {
			await page.locator('form input').first().waitFor({ state: 'visible' });
			await page.locator('form button').first().waitFor({ state: 'visible' });
		},
	},
	storefront: {
		port: process.env.E2E_DEV_SHOP_PORT || '4201',
		page: '/en/',
		/** The server sends the header and footer; Angular takes the `ngh` marks off as the browser takes them over. */
		alive: async (page) => {
			await page.locator('app-header').first().waitFor({ state: 'visible' });
			await page.locator('app-footer').first().waitFor({ state: 'attached' });
			await page.locator('app-header:not([ngh])').first().waitFor({ state: 'attached' });
		},
	},
};

/** Longest a server may take to answer, and a page to come alive: the first start prepares the dependencies. */
const START_MS = 180_000;
const PAGE_MS = 180_000;

/** Stands where the API would be: every call is answered at once, and none with anything in it. */
async function noApi() {
	const answer = (request, response) => {
		response.writeHead(request.method === 'OPTIONS' ? 204 : 503, {
			'access-control-allow-origin': request.headers.origin ?? '*',
			'access-control-allow-credentials': 'true',
			'access-control-allow-headers': request.headers['access-control-request-headers'] ?? '*',
			'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE',
			'content-type': 'application/json',
		});
		response.end(request.method === 'OPTIONS' ? '' : '{"message":"No API in this check"}');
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

/** What is wrong with one app's page, in words; empty when it came alive. */
async function check(name, app, browser) {
	const { child, ready, printed } = startServer(name, app);
	const context = await browser.newContext({ ignoreHTTPSErrors: true });
	const problems = [];
	try {
		await ready;
		const page = await context.newPage();
		page.setDefaultTimeout(PAGE_MS);
		// An error the page did not catch ends the wait, whenever it came: nothing more will.
		const threw = new Promise((resolved) => {
			page.on('pageerror', (error) => {
				problems.push(`the page threw: ${error.message}`);
				resolved();
			});
		});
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
		await page.goto(`${originOn(app.port)}${app.page}`, { timeout: PAGE_MS });
		await Promise.race([app.alive(page), threw]);
		if (!problems.length && !(await page.locator('body').innerText()).trim()) problems.push('the page is empty');
	} catch (error) {
		problems.push(error instanceof Error ? error.message.split('\n')[0] : String(error));
	} finally {
		await context.close();
		await stopServer(child);
	}
	if (problems.length)
		problems.push(`the server printed:\n${printed.join('').trim().split('\n').slice(-20).join('\n')}`);
	return problems;
}

const asked = process.argv.slice(2).filter((argument) => argument !== '--');
const unknown = asked.filter((name) => !(name in APPS));
if (unknown.length) {
	console.error(`dev-servers: no such app: ${unknown.join(', ')} (${Object.keys(APPS).join(', ')})`);
	process.exit(2);
}

const api = await noApi();
const browser = await chromium.launch({ channel: 'chrome' });
let failed = false;
try {
	for (const [name, app] of Object.entries(APPS)) {
		if (asked.length && !asked.includes(name)) continue;
		const from = Date.now();
		const problems = await check(name, app, browser);
		const took = `${((Date.now() - from) / 1000).toFixed(1)} s`;
		if (problems.length) {
			failed = true;
			console.error(`dev-servers: ${name} ${app.page} did not come alive (${took})\n  ${problems.join('\n  ')}`);
		} else console.log(`dev-servers: ${name} ${app.page} came alive (${took})`);
	}
} finally {
	await browser.close();
	api.close();
}
process.exit(failed ? 1 : 0);
