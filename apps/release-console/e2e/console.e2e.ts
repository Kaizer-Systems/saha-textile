import { readFileSync } from 'node:fs';

import { type Locator, type Page, type Route, expect, test } from '@playwright/test';

import { DEV, PIN, lastIdToPin, pinAsked, typeId, unlock } from './sign-in';

/**
 * The console in a browser, against its own API with an empty data folder and no Mac helper
 * (see playwright.config.ts). Desktop and phone share that data, so each step works whether the
 * PIN or the project already exists.
 */
/**
 * The phone app (narrower than 1,024 px: phones and tablets held upright, here Pixel 7) draws its own
 * navigation instead of the top bar and rail.
 */
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) < 1024;

/** Lock now: the owner menu in the top bar on a desktop, More in the bottom tab bar on a phone. */
async function lockNow(page: Page): Promise<void> {
	if (isPhone(page)) {
		await page.getByRole('tablist', { name: 'App sections' }).getByRole('tab', { name: 'More' }).click();
		await page.getByRole('link', { name: /Lock now/ }).click();
	} else {
		await page.getByRole('button', { name: DEV.name }).click();
		await page.getByRole('option', { name: /Lock now/ }).click();
	}
}

/**
 * The one environment switch: the top bar's on a desktop, the one under the title on a phone (shown
 * only on pages about one environment).
 */
async function pickEnvironment(page: Page, label: string): Promise<void> {
	const tab = page.getByRole('tablist', { name: 'Environment' }).getByRole('tab', { name: label, exact: true });
	await tab.click();
	await expect(tab).toHaveAttribute('aria-selected', 'true');
}

/** Whether the environment switch applies here: on a desktop it is always drawn, dimmed and inert where it does not. */
async function expectEnvironmentSwitch(page: Page, on: boolean): Promise<void> {
	const envs = page.getByRole('tablist', { name: 'Environment' });
	if (on) {
		await expect(envs).toBeVisible();
		await expect(envs.getByRole('tab').first()).not.toHaveAttribute('aria-disabled', 'true');
	} else if (isPhone(page)) await expect(envs).toHaveCount(0);
	else await expect(envs.getByRole('tab').first()).toHaveAttribute('aria-disabled', 'true');
}

/** The kit card (a desktop's `.card`, a phone's `.pcard`) nearest around a part of a screen. */
const cardOf = (part: Locator) =>
	part.locator(
		'xpath=ancestor::div[contains(concat(" ", @class, " "), " card ") or contains(concat(" ", @class, " "), " pcard ")][1]',
	);

/** A figure at the top of a screen (the kit's stat tile, two across on a phone), by its label. */
const figure = (page: Page, label: string) =>
	page.locator('.xk, .pcard').filter({ has: page.getByText(label, { exact: true }) });

/** The value beside a key in a key/value list (a `dl`, or on a phone a kit card's list row with the key above it). */
const valueOf = (page: Page, key: string) => {
	const named = new RegExp(`^\\s*${key}\\s*$`);
	return page
		.locator('dt', { hasText: named })
		.locator('xpath=following-sibling::dd[1]')
		.or(page.locator('.li', { has: page.locator('small', { hasText: named }) }));
};

/**
 * A table row with these words. On a phone the kit draws a table as a list: a row per table row with its
 * first cell, the next two cells on the line under it and its status chip.
 */
const rowWith = (page: Page, words: string | RegExp) =>
	isPhone(page)
		? page.locator('.plist .li').filter({ hasText: words }).first()
		: page.getByRole('row', { name: words }).first();

/** A table cell on a desktop; on a phone, the list row that shows its words. */
const cellWith = (page: Page, words: string) =>
	isPhone(page) ? rowWith(page, words) : page.getByRole('cell', { name: words }).first();

/** On a phone a long table shows its first rows and "+ N more"; this shows all of them. */
async function showAllRows(page: Page): Promise<void> {
	if (!isPhone(page)) return;
	for (const more of await page.getByRole('button', { name: /^\+ \d+ more$/ }).all()) await more.click();
}

/**
 * Sample GitHub answers for Connect and the branch list: this test runs without the Mac helper and
 * without a GitHub sign-in, and never uses a real token.
 */
async function sampleGithub(page: Page): Promise<void> {
	const at = new Date().toISOString();
	const job = {
		id: 'github-sample',
		kind: 'github',
		label: 'Connect to GitHub',
		status: 'passed',
		startedAt: at,
		finishedAt: at,
		exitCode: 0,
		lines: [],
	};
	const answers: [string, unknown][] = [
		['**/api/local/github/login', job],
		['**/api/local/jobs/github-sample**', job],
		[
			'**/api/local/github/check**',
			{
				installed: true,
				signedIn: true,
				account: 'test-account',
				repository: 'Kaizer-Systems/saha-textile',
				fullName: 'Kaizer-Systems/saha-textile',
				reachable: true,
				message: '',
			},
		],
		[
			'**/api/repository-branches**',
			{
				defaultBranch: 'main',
				current: null,
				note: '',
				branches: ['main', 'staging', 'dev'].map((name) => ({ name, onGitHub: true, onThisComputer: false })),
			},
		],
		['**/api/repository-file', { state: 'ok', readAt: at, data: { found: false, menus: [] } }],
	];
	for (const [url, body] of answers)
		await page.route(url, (route) => {
			const origin = route.request().headers()['origin'] ?? '*';
			const headers = {
				'access-control-allow-origin': origin,
				'access-control-allow-credentials': 'true',
				'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
				'access-control-allow-methods': 'GET, POST, OPTIONS',
			};
			if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
			return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(body) });
		});
}

test.describe.configure({ mode: 'serial' });

test('the PIN is typed straight into the six boxes; a wrong one is refused; Lock closes the console', async ({
	page,
}) => {
	await unlock(page);
	// Locked on a page inside the console, unlocking opens that page again.
	await page.goto('/console/audit');
	await expect(page).toHaveURL(/\/console\/audit$/);
	await lockNow(page);
	await lastIdToPin(page);
	await page.keyboard.type('000000');
	await expect(page.getByText(/Wrong PIN/i)).toBeVisible();
	await page.keyboard.type(PIN);
	await expect(page).toHaveURL(/\/console\/audit$/);
	// A locked tab that asks for a page goes back to that page after the PIN too.
	await lockNow(page);
	await expect(page.getByLabel('Email or login ID')).toBeVisible();
	await page.goto('/console/projects');
	await lastIdToPin(page);
	await page.keyboard.type(PIN);
	await expect(page.getByRole('heading', { name: 'All projects' })).toBeVisible();
});

test('signing in asks whose console it is first: an unknown ID is refused in place, a known one turns into their PIN', async ({
	page,
}) => {
	await unlock(page);
	await lockNow(page);
	const box = page.getByLabel('Email or login ID');
	await typeId(page, 'nobody');
	await expect(page.getByText('No account uses that email or login ID. Check it and try again.')).toBeVisible();
	await expect(box).toHaveValue('nobody');
	await typeId(page, '');
	await expect(page.getByText('Type your email or login ID.')).toBeVisible();
	await typeId(page, ` ${DEV.email.toUpperCase()} `);
	await pinAsked(page);
	await expect(page.getByRole('img', { name: `${DEV.name}'s picture` })).toBeVisible();
	// Not you? goes back to an empty first step.
	await page.getByRole('button', { name: 'Not you?' }).click();
	await expect(box).toHaveValue('');
	await typeId(page, DEV.login);
	await pinAsked(page);
	await page.keyboard.type(PIN);
	await expect(page.getByLabel('Console PIN')).toHaveCount(0);
});

test('a session that ends in the middle of the work comes back at the person’s picture and PIN, not at their ID', async ({
	page,
}) => {
	await unlock(page);
	await page.goto('/console/devices');
	await expect(page.getByRole('heading', { name: 'Devices and alerts' }).first()).toBeVisible();
	// What 15 idle minutes do: the console's API no longer knows this session.
	const ended = await page.evaluate(
		async (port) => {
			const session = sessionStorage.getItem('release-console-session') ?? '';
			const res = await fetch(`http://127.0.0.1:${port}/api/lock/lock`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-console-session': session },
				body: '{}',
			});
			return res.status;
		},
		Number(new URL(page.url()).port) + 10,
	);
	expect(ended).toBeLessThan(300);
	await page.reload();
	await pinAsked(page);
	await expect(page.getByRole('img', { name: `${DEV.name}'s picture` })).toBeVisible();
	await expect(page.getByLabel('Email or login ID')).toHaveCount(0);
	await page.keyboard.type(PIN);
	await expect(page).toHaveURL(/\/console\/devices$/);
});

test('a second person: added with a code, chooses their PIN on their own device, is named in Audit, and is removed', async ({
	page,
	browser,
}, info) => {
	const login = `rohan-${info.project.name}`;
	const name = `Rohan ${info.project.name}`;
	await unlock(page);
	await page.goto('/console/settings');
	await page.getByRole('button', { name: 'Add an account…' }).click();
	const add = page.getByRole('dialog', { name: 'Add an account' });
	await add.getByLabel('Name').fill(name);
	await add.getByLabel('Email').fill(`${login}@example.com`);
	await add.getByLabel('Login ID').fill(login);
	await add.getByRole('textbox', { name: 'PIN digit 1 of 6' }).click();
	await page.keyboard.type(PIN);
	await add.getByRole('button', { name: 'Make the code' }).click();
	const code = page.getByRole('dialog', { name: `${name} can join` });
	await expect(code.getByRole('img', { name: /QR code/ })).toBeVisible();
	const words = /type ([A-Z2-9]{3}-[A-Z2-9]{3})/.exec((await code.textContent()) ?? '')?.[1] as string;
	expect(words).toBeTruthy();
	// On their own device, without its camera: the code typed on /join, and a PIN of their own.
	const other = await browser.newContext({ baseURL: info.project.use.baseURL });
	const join = await other.newPage();
	await join.goto('/join');
	await join.getByLabel('Code').fill(words.toLowerCase());
	// The sign-in is drawn behind this dialog, out of reach.
	await join.getByRole('dialog', { name: 'Join the console' }).getByRole('button', { name: 'Continue' }).click();
	await expect(join.getByText('Choose your 6-digit PIN')).toBeVisible();
	await expect(code.getByText('Rohan opened it')).toBeVisible();
	await join.keyboard.type('246810');
	await expect(join.getByText('The same 6 digits again')).toBeVisible();
	await join.keyboard.type('246810');
	// This Mac may offer its passkey: not now.
	const later = join.getByRole('button', { name: 'Not now' });
	const inside = join.getByRole('heading', { name: 'All projects' });
	await expect(later.or(inside)).toBeVisible();
	if (await later.isVisible()) await later.click();
	await expect(inside).toBeVisible();
	await expect(code.getByText('Rohan chose a PIN and is signed in.')).toBeVisible();
	await page.screenshot({ path: info.outputPath('account-joined.png') });
	await code.getByRole('button', { name: 'Done' }).click();
	await page.goto('/console/audit');
	await expect(page.getByRole('img', { name: `${name}'s picture` }).first()).toBeVisible();
	await page.screenshot({ path: info.outputPath('audit-names.png') });
	// Removed: their open session ends at once, and their ID opens nothing any more.
	await page.goto('/console/settings');
	if (isPhone(page)) {
		await page.getByRole('button', { name: new RegExp(name) }).click();
		await page.getByRole('dialog', { name }).getByRole('button', { name: 'Remove…' }).click();
	} else await page.getByRole('button', { name: `Remove ${name}` }).click();
	const remove = page.getByRole('dialog', { name: `Remove ${name}` });
	await remove.getByRole('textbox', { name: 'PIN digit 1 of 6' }).click();
	await page.keyboard.type(PIN);
	await remove.getByRole('button', { name: /^Remove/ }).click();
	await expect(remove).toBeHidden();
	await join.goto('/console/audit');
	await expect(join.getByLabel('Email or login ID')).toBeVisible();
	await typeId(join, login);
	await expect(join.getByText('No account uses that email or login ID. Check it and try again.')).toBeVisible();
	await other.close();
});

test('Profile: a photo replaces the default picture everywhere, and the default comes back', async ({ page }, info) => {
	await unlock(page);
	await page.goto('/console/profile');
	await expect(page.getByText('Your default picture')).toBeVisible();
	// A wide photo drawn here: only its middle square is kept.
	const photo = await page.evaluate(async () => {
		const canvas = Object.assign(document.createElement('canvas'), { width: 900, height: 600 });
		const draw = canvas.getContext('2d') as CanvasRenderingContext2D;
		draw.fillStyle = '#b03060';
		draw.fillRect(0, 0, 900, 600);
		draw.fillStyle = '#2f7d4f';
		draw.fillRect(150, 0, 600, 600);
		return canvas.toDataURL('image/png').split(',')[1] as string;
	});
	const chosen = page.locator('input[type=file]');
	await chosen.setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') });
	await expect(page.getByText('Photo saved.')).toBeVisible();
	const pictures = page.locator('rc-picture img');
	await expect(pictures.first()).toBeVisible();
	expect(await pictures.first().evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([
		256, 256,
	]);
	await page.screenshot({ path: info.outputPath('profile-photo.png') });
	await chosen.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a photo') });
	await expect(page.getByText('Choose a JPG, PNG or WebP photo.')).toBeVisible();
	await page.getByRole('button', { name: 'Use the default picture' }).click();
	await expect(page.getByText('Your default picture is back.')).toBeVisible();
	await expect(pictures).toHaveCount(0);
});

test('the wizard adds a project with a GitHub repository and lands on its Connections', async ({ page }, info) => {
	const name = `Browser test ${info.project.name}`;
	await sampleGithub(page);
	await unlock(page);
	if (isPhone(page)) {
		// The phone's title row has no buttons: Search every screen finds Add a project.
		await page.getByRole('button', { name: 'Search every screen' }).click();
		await page.getByRole('searchbox', { name: 'Search' }).fill('Add a project');
		await page.getByRole('option', { name: /^Add a project/ }).click();
	} else
		await page
			.getByRole('button', { name: /Add a project/ })
			.first()
			.click();
	await page.getByLabel('Project').fill(name);
	await page.getByPlaceholder('Clients, Personal…').fill('Tests');
	await page.getByRole('button', { name: /^Next/ }).click();
	await page.getByRole('radio', { name: /GitHub pull requests/ }).click();
	await page.getByPlaceholder('Kaizer-Systems/shop-web').fill('Kaizer-Systems/saha-textile');
	await page.getByPlaceholder('storefront, API, admin…').fill('monorepo');
	await page.getByRole('button', { name: /Add repository/ }).click();
	await expect(page.getByText('Kaizer-Systems/saha-textile', { exact: true })).toBeVisible();
	const next = page.getByRole('button', { name: /^Next/ });
	// Connect always opens its terminal; with the sample answers it signs in at once.
	await page.getByRole('button', { name: 'Connect', exact: true }).click();
	await expect(page.getByText('Close the terminal? [Y/n]')).toBeVisible();
	await page.keyboard.press('y');
	await expect(page.getByText('connected as test-account')).toBeVisible();
	await next.click();
	// Each environment gets a branch: Local and Production the default branch, Staging staging.
	await expect(page.getByLabel('Branch for Staging')).toHaveValue('staging');
	await expect(page.getByLabel('Branch for Production')).toHaveValue('main');
	// Environments: Next waits until every environment has a domain (owner, 20 Nov).
	await expect(next).toBeDisabled();
	await expect(page.getByText('Give Staging at least one domain', { exact: false })).toBeVisible();
	const domains = page.getByPlaceholder('shop.example.com, admin.example.com');
	await domains.nth(1).fill('staging.example.com');
	await domains.nth(2).fill('example.com, www.example.com');
	await next.click();
	// Cloud platforms: the cloud Staging and Production run on is ticked and stays ticked.
	await expect(page.getByText('Staging and Production run here')).toBeVisible();
	await page.getByRole('checkbox', { name: /DigitalOcean/ }).click();
	await expect(page.getByText(/Move them on Environments first/)).toBeVisible();
	await next.click();
	// Edge and DNS: Cloudflare needs the domain it holds.
	await expect(next).toBeDisabled();
	await page.getByPlaceholder('example.com', { exact: true }).fill('example.com');
	await next.click();
	// Secrets: each environment chooses, here no manager.
	await expect(next).toBeDisabled();
	for (const chip of await page.getByRole('radio', { name: 'no manager' }).all()) await chip.click();
	await next.click();
	// Project menus: optional; Search engines is ticked so its screen can be tested below.
	await page.getByRole('checkbox', { name: /Search engines/ }).click();
	await page.getByRole('checkbox', { name: /Client versions/ }).click();
	await page.getByRole('checkbox', { name: /Messages/ }).click();
	await page.getByRole('checkbox', { name: /Payments/ }).click();
	await next.click();
	// The title's tabs say where the wizard is: Done.
	await expect(page.getByRole('heading', { name: 'Add a project' })).toBeVisible();
	await expect(page.getByRole('tab', { name: 'Done' })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByText('Ready to add')).toBeVisible();
	await page.getByRole('button', { name: 'Add project', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Project settings' })).toBeVisible();
	await expect(page.getByRole('tab', { name: 'Connections' })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByText('not connected').first()).toBeVisible();
	await expect(page.getByText('not written yet')).toBeVisible();
	await page.goto('/console/projects');
	await expect(page.getByText(name, { exact: true })).toBeVisible();
});

test('Live deploy without the Mac helper says so and shows what to do', async ({ page }, info) => {
	const id = `browser-test-${info.project.name}`;
	await unlock(page);
	await page.goto(`/p/${id}/r/saha-textile/deploy`);
	await expect(page.getByText(/The Mac helper is not answering/).first()).toBeVisible();
	await expect(page.getByText('What to do')).toBeVisible();
	await expect(page.getByText('pnpm console:up').first()).toBeVisible();
});

test('Watch › Alerts lists the local rules', async ({ page }, info) => {
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/alerts?tab=rules`);
	await expect(page.getByText('Start-up disk filling')).toBeVisible();
	await showAllRows(page);
	for (const rule of ['Start-up disk filling', 'A container stopped', 'Mac helper silent', 'Errors rising'])
		await expect(page.getByText(rule)).toBeVisible();
});

/** Sample answers for a server environment's deploy view and its Infisical names (names only, no values). */
async function sampleServerDeploy(page: Page, environment: string): Promise<void> {
	const at = new Date().toISOString();
	const target = environment === 'production' ? 'production' : 'staging';
	const view = {
		state: 'ok',
		readAt: at,
		data: {
			environment,
			target,
			branch: target === 'production' ? 'main' : 'staging',
			setup: { environmentExists: true, missingVariables: [], missingSecrets: [], workflowOnBranch: true },
			run: null,
			recent: [],
		},
	};
	const row = (name: string, state: string, required = true, mayDeployBlank = false) => ({
		name,
		expected: true,
		devOnly: false,
		optional: false,
		writable: true,
		requiredForRelease: required,
		mayDeployBlank,
		state,
	});
	const secrets = {
		at,
		tier: target,
		project: `saha-textile-${target}`,
		environment: target === 'production' ? 'prod' : 'staging',
		folder: '/',
		folders: [
			{
				folder: 'api',
				rows: [
					row('CCAVENUE_WORKING_KEY', 'empty', false),
					row('COOKIE_DOMAIN', 'set'),
					row('MONGODB_PASSWORD', 'empty'),
					row('MSG91_AUTH_KEY', 'empty', true, true),
					row('SPACES_BUCKET', 'empty', true, true),
					row('SPACES_KEY', 'empty', true, true),
					row('SPACES_SECRET', 'empty', true, true),
				],
			},
		],
		errors: [],
	};
	for (const [url, body] of [
		[`**/server-deploy/${environment}`, view],
		['**/api/local/secrets?**', secrets],
	] as const)
		await page.route(url, (route) => {
			const origin = route.request().headers()['origin'] ?? '*';
			const headers = {
				'access-control-allow-origin': origin,
				'access-control-allow-credentials': 'true',
				'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
				'access-control-allow-methods': 'GET, POST, OPTIONS',
			};
			if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
			return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(body) });
		});
}

test('a server deploy reads blank values on opening and can allow them (screen 12)', async ({ page }, info) => {
	await sampleServerDeploy(page, 'staging');
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/deploy`);
	await pickEnvironment(page, 'Staging');
	// A server environment's branch is fixed here, and the screen says where it changes.
	await expect(page.getByText('locked · change it in Project settings › Repositories')).toBeVisible();
	// Payment keys never stop a deploy, so they are not counted.
	await expect(page.getByText('5 required values are blank in saha-textile-staging · staging')).toBeVisible();
	await page.getByRole('button', { name: 'Allow all 4' }).click();
	const runs = page.getByText(/→ release staging/);
	for (const n of ['MSG91_AUTH_KEY', 'SPACES_BUCKET', 'SPACES_KEY', 'SPACES_SECRET'])
		await expect(runs).toContainText(`--allow-blank ${n}`);
	await expect(
		page.getByText(/sign-in codes and texts are not sent \(MSG91\); photo uploads are off \(Spaces\)/),
	).toBeVisible();
	// The Spaces keys go together: ✕ on one puts all three back; picking one brings all three.
	const chip = (n: string) => page.getByRole('button', { name: `Put ${n} back in the list` });
	await chip('SPACES_KEY').click();
	await expect(chip('SPACES_SECRET')).toHaveCount(0);
	await expect(chip('MSG91_AUTH_KEY')).toBeVisible();
	// A required value that may not be blank says why; payment keys are never offered.
	await expect(page.getByText('cannot be blank: the database will not start')).toBeVisible();
	await expect(page.getByRole('button', { name: /CCAVENUE/ })).toHaveCount(0);
	// The search narrows the names offered.
	await page.getByLabel('Search blank values to allow').fill('bucket');
	await expect(page.getByRole('button', { name: 'Allow SPACES_KEY blank' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Allow SPACES_BUCKET blank' }).click();
	for (const n of ['SPACES_BUCKET', 'SPACES_KEY', 'SPACES_SECRET']) await expect(chip(n)).toBeVisible();
});

test('On the console’s server, Live deploy’s start shows what changes, waits 5 seconds, then sends its confirm token (msg 64)', async ({
	page,
}, info) => {
	await sampleServerDeploy(page, 'staging');
	// This browser is told the console runs on its server; what the start changes, and its token, come from the API.
	await answerWith(page, '**/api/console/mode', {
		mode: 'server',
		helper: false,
		infisical: true,
		infisicalWrites: false,
		access: true,
		fleetFromServer: false,
	});
	const cors = (route: Route) => ({
		'access-control-allow-origin': route.request().headers()['origin'] ?? '*',
		'access-control-allow-credentials': 'true',
		'access-control-allow-headers': 'content-type, x-console-session, x-console-idle, x-console-confirm',
		'access-control-allow-methods': 'GET, POST, OPTIONS',
	});
	const previews: unknown[] = [];
	await page.route('**/api/cloud-change', async (route) => {
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors(route) });
		previews.push(route.request().postDataJSON());
		await route.fulfill({
			headers: cors(route),
			json: {
				applies: true,
				token: 'e'.repeat(64),
				waitMs: 5000,
				rows: [
					{
						label: 'Release',
						now: { text: 'staging-20261206', chip: null },
						after: { text: 'this commit', chip: 'c' },
					},
				],
				where: 'staging · deploy.yml',
				means: 'the servers take this commit',
				askedFrom: 'a browser',
			},
		});
	});
	const started: { token: string | undefined; body: Record<string, unknown> }[] = [];
	await page.route('**/server-deploy/staging', async (route) => {
		const method = route.request().method();
		if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors(route) });
		if (method !== 'POST') return route.fallback();
		started.push({ token: route.request().headers()['x-console-confirm'], body: route.request().postDataJSON() });
		await route.fulfill({ headers: cors(route), json: { ok: true } });
	});
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/deploy`);
	await pickEnvironment(page, 'Staging');
	await expect(page.getByText('5 required values are blank in saha-textile-staging · staging')).toBeVisible();
	// Nothing is asked before the PIN is typed.
	expect(previews).toEqual([]);
	await page.getByRole('textbox', { name: 'PIN digit 1 of 6' }).first().click();
	await page.keyboard.type(PIN);
	await expect
		.poll(() => previews)
		.toEqual([
			{ method: 'POST', path: expect.stringMatching(/\/server-deploy\/staging$/), body: { allowBlank: [] } },
		]);
	await expect(page.getByText('the servers take this commit')).toBeVisible();
	const start = page.getByRole('button', { name: /^Start the deploy · / }).last();
	await expect(start).toBeDisabled();
	await expect(start).toHaveText(/Start the deploy · \d s/);
	await expect(start).toHaveText('Start the deploy · PIN', { timeout: 10_000 });
	await expect(start).toBeEnabled();
	await start.click();
	await expect
		.poll(() => started)
		.toEqual([{ token: 'e'.repeat(64), body: expect.objectContaining({ pin: PIN, allowBlank: [] }) }]);
	await page.screenshot({ path: info.outputPath('deploy-start-wait.png'), fullPage: true });
});

test('Settings in a repository is Console settings; on the phone Ship is P9, Watch opens Alerts, Run opens Fleet', async ({
	page,
}, info) => {
	const at = new Date().toISOString();
	const deployView = (environment: string, run: unknown, tags: unknown[] = []) => ({
		state: 'ok',
		readAt: at,
		data: {
			environment,
			target: environment,
			branch: environment === 'production' ? 'main' : 'staging',
			setup: { environmentExists: true, missingVariables: [], missingSecrets: [], workflowOnBranch: true },
			run,
			recent: [],
			tags,
		},
	});
	const run = (status: string, waiting: number[], jobs: unknown[] = []) => ({
		id: 7,
		url: 'https://github.com/o/r/actions/runs/7',
		branch: 'main',
		commit: 'c71d03a',
		status,
		conclusion: null,
		createdAt: at,
		waiting,
		jobs,
	});
	const tag = (name: string, commit: string) => ({ name, commit, at });
	await answerWith(
		page,
		'**/server-deploy/production',
		deployView('production', run('waiting', [41]), [
			tag('production-20261206-120000-4b1c9e2a', '4b1c9e2'),
			tag('production-20261201-120000-0123abcd', '0123abc'),
		]),
	);
	const images = { name: 'Images for this commit', status: 'completed', conclusion: 'success', steps: [] };
	const live = run('in_progress', [], [{ ...images, startedAt: at, completedAt: at }]);
	await answerWith(page, '**/server-deploy/staging', {
		...deployView('staging', live),
		// The deploy's waves (deploy-layout.sh's markers, read by the API).
		data: {
			...deployView('staging', live).data,
			waves: [
				{ number: 1, words: 'data servers', state: 'done', servers: [{ name: 'db-1', state: 'done' }] },
				{ number: 3, words: 'apps', state: 'now', servers: [{ name: 'app-1', state: 'now' }] },
			],
		},
	});
	await answerWith(page, '**/github/code/compare?**', {
		state: 'ok',
		readAt: at,
		data: {
			base: '4b1c9e2',
			head: 'c71d03a',
			status: 'ahead',
			ahead: 6,
			behind: 0,
			commits: [],
			files: { total: 1, source: 'github', note: '', files: [] },
			pull: null,
		},
	});
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/overview`);
	if (!isPhone(page)) {
		// The rail's Settings inside a repository opens Console settings (owner, 7 Dec 2026).
		await page.getByRole('navigation', { name: 'Console menus' }).getByRole('button', { name: 'Settings' }).click();
		await expect(page).toHaveURL(/\/console\/settings$/);
		return;
	}
	const tabs = page.getByRole('tablist', { name: 'App sections' });
	await tabs.getByRole('tab', { name: 'Ship' }).click();
	const ship = page.locator('rc-ship-cards');
	await expect(ship.getByRole('heading', { name: 'Ship' })).toBeVisible();
	await expect(ship.getByText('Waiting for you')).toBeVisible();
	await expect(ship).toContainText('production · 4b1c9e2 → c71d03a · 6 changes · layout unchanged');
	await expect(ship.getByRole('button', { name: /^Approve with / })).toBeVisible();
	await expect(ship.getByText('Staging · live now')).toBeVisible();
	await expect(ship.getByRole('button', { name: /^Roll back production · / })).toBeVisible();
	// The list of Ship screens follows the cards.
	await expect(page.getByRole('link', { name: 'Approvals' })).toBeVisible();
	await ship.getByRole('button', { name: /^Approve with / }).click();
	await expect(page.getByRole('dialog', { name: 'Approve the deploy' })).toBeVisible();
	await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
	// Roll back production (round-7 brief Q9 A): its own sheet here, production typed, then the device check.
	const rolled: unknown[] = [];
	await page.route('**/server-deploy/production', async (route) => {
		if (route.request().method() !== 'POST') return route.fallback();
		rolled.push(route.request().postDataJSON());
		await route.fulfill({
			json: { ok: true },
			headers: { 'access-control-allow-origin': route.request().headers()['origin'] ?? '*' },
		});
	});
	await ship.getByRole('button', { name: /^Roll back production · / }).click();
	const sheet = page.getByRole('dialog', { name: 'Roll back production' });
	await expect(sheet.getByText(/The server swaps the previous release back in; production serves it/)).toBeVisible();
	await sheet.getByRole('textbox', { name: 'Type production to roll back' }).fill('production');
	await sheet.getByRole('textbox', { name: 'PIN digit 1 of 6' }).click();
	await page.keyboard.type(PIN);
	await expect
		.poll(() => rolled)
		.toEqual([expect.objectContaining({ pin: PIN, confirm: 'production', action: 'rollback' })]);
	await expect(sheet).toHaveCount(0);
	await tabs.getByRole('tab', { name: /Watch/ }).click();
	await expect(page).toHaveURL(/\/r\/saha-textile\/alerts$/);
	await tabs.getByRole('tab', { name: 'Run' }).click();
	await expect(page).toHaveURL(/\/r\/saha-textile\/fleet$/);
	// Tapped again on its own page, a tab opens its list.
	await tabs.getByRole('tab', { name: 'Run' }).click();
	await expect(page.getByRole('heading', { name: 'Run' })).toBeVisible();
	// More › Settings is Console settings.
	await tabs.getByRole('tab', { name: 'More' }).click();
	await page.getByRole('link', { name: /^Settings/ }).click();
	await expect(page).toHaveURL(/\/console\/settings$/);
});

test('Search engines shows the sitemap check and the shop’s missing pages (screen 5)', async ({ page }, info) => {
	const at = new Date().toISOString();
	const result = {
		origin: 'https://local.saha-textile.localhost:8443',
		sitemap: '/sitemap.xml',
		at,
		listed: 4,
		checked: 4,
		ok: 2,
		redirects: 1,
		notFound: 1,
		other: 0,
		failures: [
			{ path: '/collections/silk-old', status: 404 },
			{ path: '/sale', status: 301 },
		],
		paths: ['/', '/collections/silk', '/collections/silk-old', '/sale'],
		note: '',
	};
	const job = {
		id: 'seo-sample',
		kind: 'seo',
		label: 'Check the sitemap of this computer',
		status: 'passed',
		startedAt: at,
		finishedAt: at,
		exitCode: 0,
		lines: [{ seq: 1, stream: 'out', text: '', event: { result } }],
	};
	const answers: [string, unknown][] = [
		['**/api/local/jobs', [job]],
		['**/api/local/jobs/seo-sample**', job],
		[
			'**/api/local/not-found**',
			{
				source: 'edge',
				since: at,
				total: 30,
				paths: [
					{ route: '/collections/silk-old', count: 21, from: ['google.com'], lastAt: at },
					{ route: '/product/banarasi-red', count: 9, from: ['instagram.com', 'this site'], lastAt: at },
				],
			},
		],
	];
	for (const [url, body] of answers)
		await page.route(url, (route) => {
			const origin = route.request().headers()['origin'] ?? '*';
			const headers = {
				'access-control-allow-origin': origin,
				'access-control-allow-credentials': 'true',
				'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
				'access-control-allow-methods': 'GET, POST, OPTIONS',
			};
			if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
			return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(body) });
		});
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/seo`);
	await expect(page.getByText('2 / 4')).toBeVisible();
	// The title row repeats the Sitemap card's button (a phone has no title row).
	await expect(page.getByRole('button', { name: 'Check the sitemap' })).toHaveCount(isPhone(page) ? 1 : 2);
	await expect(page.getByRole('button', { name: 'Check the sitemap' }).first()).toBeEnabled();
	await expect(cellWith(page, '/collections/silk-old')).toBeVisible();
	await expect(cellWith(page, 'google.com')).toBeVisible();
	await expect(cellWith(page, 'instagram.com, this site')).toBeVisible();
	await expect(page.getByText('needs the Search Console key')).toBeVisible();
});

test('Client versions lists the builds still calling, newest first (screen 4)', async ({ page }, info) => {
	const at = new Date().toISOString();
	await page.route('**/api/local/client-builds**', (route) => {
		const origin = route.request().headers()['origin'] ?? '*';
		const headers = {
			'access-control-allow-origin': origin,
			'access-control-allow-credentials': 'true',
			'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
			'access-control-allow-methods': 'GET, POST, OPTIONS',
		};
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		return route.fulfill({
			status: 200,
			contentType: 'application/json',
			headers,
			body: JSON.stringify({
				source: 'edge',
				since: at,
				apps: [
					{
						service: 'storefront',
						builds: [
							{
								build: 'ea27a021',
								requests: 12480,
								installed: 3869,
								lastHour: 610,
								firstAt: at,
								lastAt: at,
							},
							{ build: '471b5c40', requests: 910, installed: 582, lastHour: 12, firstAt: at, lastAt: at },
						],
					},
				],
			}),
		});
	});
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/clients`);
	await expect(page.getByText('ea27a021 (newest)')).toBeVisible();
	await expect(cellWith(page, '31%')).toBeVisible();
	await expect(cellWith(page, '64%')).toBeVisible();
});

test('Job queues and Messages read the shop API’s operations address (screens 8 and 3)', async ({ page }, info) => {
	const at = new Date().toISOString();
	const answer = async (url: string, data: unknown) =>
		page.route(url, (route) => {
			const origin = route.request().headers()['origin'] ?? '*';
			const headers = {
				'access-control-allow-origin': origin,
				'access-control-allow-credentials': 'true',
				'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
				'access-control-allow-methods': 'GET, POST, OPTIONS',
			};
			if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
			return route.fulfill({
				status: 200,
				contentType: 'application/json',
				headers,
				body: JSON.stringify({ state: 'ok', readAt: at, data }),
			});
		});
	await answer('**/ops/local/jobs', {
		at,
		queues: [{ queue: 'saha-textile-media', waiting: 0, active: 1, delayed: 0, failed: 2, completed: 40 }],
	});
	await answer('**/ops/local/messages', {
		at,
		since: at,
		channels: [{ channel: 'sms', total: 8, sent: 5, delivered: 1, failed: 1, suppressed: 1, queued: 0 }],
		recent: [{ at, channel: 'sms', category: 'transactional', template: 'sign-in-code', status: 'sent' }],
	});
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/queues`);
	await expect(cellWith(page, 'saha-textile-media')).toBeVisible();
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/messages`);
	await expect(page.getByText('75% sent or delivered · 1 failed · 1 held back')).toBeVisible();
	await expect(cellWith(page, 'sign-in-code')).toBeVisible();
});

/**
 * A made-up DigitalOcean account for Create droplet, shaped as its API answers: `/v2/sizes` (what this account may
 * create, with DigitalOcean's descriptions) and each region's own size list (which also names the plans above the
 * account's limit: s-8vcpu-16gb, so-2vcpu-16gb). No real key or account is used.
 */
const sampleCatalog = {
	regions: [
		{
			slug: 'blr1',
			name: 'Bangalore 1',
			available: true,
			sizes: [
				's-1vcpu-1gb',
				's-2vcpu-4gb',
				's-4vcpu-8gb',
				's-8vcpu-16gb',
				's-2vcpu-4gb-amd',
				's5-2vcpu-4gb-50gb',
				's5-4vcpu-8gb-50gb',
				'g-2vcpu-8gb',
				'so-2vcpu-16gb',
			],
			features: [],
		},
		{ slug: 'sgp1', name: 'Singapore 1', available: true, sizes: ['s-2vcpu-4gb', 's-4vcpu-8gb'], features: [] },
		{ slug: 'sfo1', name: 'San Francisco 1', available: false, sizes: [], features: [] },
	],
	sizes: [
		['s-1vcpu-1gb', 'regular', 1024, 1, 25, 6, 'Basic'],
		['s-2vcpu-4gb', 'regular', 4096, 2, 80, 24, 'Basic'],
		['s-4vcpu-8gb', 'regular', 8192, 4, 160, 48, 'Basic'],
		['s-2vcpu-4gb-amd', 'amd', 4096, 2, 80, 28, 'Basic AMD'],
		['s5-2vcpu-4gb-50gb', 'v5shared', 4096, 2, 50, 26, 'v5 Shared'],
		['s5-4vcpu-8gb-50gb', 'v5shared', 8192, 4, 50, 50, 'v5 Shared'],
		['g-2vcpu-8gb', 'general', 8192, 2, 25, 63, 'General Purpose'],
	].map(([slug, family, memoryMb, vcpus, diskGb, price, description]) => ({
		slug,
		description,
		family,
		memoryMb,
		vcpus,
		diskGb,
		transferTb: 4,
		priceMonthly: price,
		priceHourly: Number(price) / 672,
		regions: ['blr1', 'sgp1'],
		available: true,
	})),
	images: [
		['ubuntu-26-04-x64', 'Ubuntu', '26.04 (LTS) x64', 'os', '2026-04-30'],
		['ubuntu-24-04-x64', 'Ubuntu', '24.04 (LTS) x64', 'os', '2024-04-30'],
		['debian-13-x64', 'Debian', '13 x64', 'os', '2025-08-10'],
		['docker-20-04', 'Ubuntu', 'Docker on Ubuntu', 'app', '2025-01-01'],
		[null, 'Ubuntu', 'before-upgrade', 'snapshot', '2026-11-01'],
	].map(([slug, distribution, name, kind, made], n) => ({
		id: n + 1,
		slug,
		name,
		distribution,
		kind,
		regions: ['blr1'],
		minDiskGb: 10,
		sizeGb: kind === 'snapshot' ? 3.2 : null,
		createdAt: `${made}T00:00:00Z`,
		of: null,
	})),
	sshKeys: [{ id: 7, name: 'example key', fingerprint: 'aa:bb:cc' }],
	vpcs: [],
	projects: [{ id: 'p1', name: 'first-project', isDefault: true }],
	missing: [],
};

test('Create droplet is DigitalOcean’s page in its order: live plans and prices, the Summary and the request', async ({
	page,
}, info) => {
	await page.route('**/cloud/*/catalog', async (route) => {
		const origin = route.request().headers()['origin'] ?? '*';
		const headers = {
			'access-control-allow-origin': origin,
			'access-control-allow-credentials': 'true',
			'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
		};
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		// Slow on purpose: the screen must say it is reading, never sit blank (owner, 21 Nov).
		await new Promise((r) => setTimeout(r, 1200));
		const body = { state: 'ok', readAt: new Date().toISOString(), data: sampleCatalog };
		return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(body) });
	});
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/droplets?tab=region`);
	// The content area's loader (brief N5kmX6DLJv1ECitVUPFHJ8): the droplets' own drawing, who and what.
	const loader = page.locator('rc-load-overlay.on:not(.full)');
	await expect(loader.getByText('Reading DigitalOcean')).toBeVisible();
	await expect(loader.locator('.rc-load-what')).toContainText('Droplets');
	await expect(loader.locator('rc-load-piece svg .led').first()).toBeAttached();
	await expect(page.getByText('New droplet for staging')).toBeVisible();
	await expect(page.locator('rc-load-overlay.on')).toHaveCount(0);
	if (info.project.name === 'phone') {
		// The phone: our own design, one step at a time with the price bar (phone frames 2–10).
		await expect(page.getByRole('heading', { name: 'New droplet' })).toBeVisible();
		await page.getByRole('tab', { name: 'Plan', exact: true }).click();
		await expect(page.getByText('3 plans · SSD · shared CPU')).toBeVisible();
		await expect(page.getByText('1 bigger plan above your limit')).toBeVisible();
		const bar = page.locator('.pcard').filter({ hasText: 'Next ›' });
		await expect(bar).toContainText('$24');
		await page.getByRole('radio', { name: /4 vCPU · 8 GB/ }).click();
		await expect(bar).toContainText('$48');
		await page.getByRole('button', { name: 'Compare two plans' }).click();
		const sheet = page.getByRole('dialog', { name: 'Compare · BLR1' });
		await expect(sheet).toContainText("the shop's production");
		await sheet.getByRole('button', { name: 'Use $24' }).click();
		await expect(bar).toContainText('$24');
		await page.getByRole('tab', { name: 'Storage-Optimized' }).click();
		await expect(page.getByText('No Storage-Optimized plan here')).toBeVisible();
		await page.getByRole('button', { name: 'Back to Basic' }).click();
		await page.getByRole('radio', { name: 'Singapore · SGP1' }).click();
		await expect(bar).toContainText('staging · SGP1');
		return;
	}
	await expect(page.getByRole('tab', { name: 'Create droplet' })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByLabel('Datacenter region')).toContainText('Bangalore · Datacenter 1 · BLR1');
	// The Summary, always in view: the plan in DigitalOcean's words, the total, and the request.
	const summary = page.locator('.card').filter({ has: page.locator('.ch', { hasText: /^\s*Summary/ }) });
	const total = summary.locator('.xk .n');
	const request = page.getByText(/POST https:\/\/api\.digitalocean\.com\/v2\/droplets/);
	await expect(total).toContainText('$24.00');
	await expect(summary).toContainText('s-2vcpu-4gb');
	await expect(summary).toContainText('Select an SSH key to create this droplet.');

	// Region: one list grouped by continent.
	await page.getByLabel('Datacenter region').click();
	await expect(page.getByRole('listbox', { name: 'Datacenter regions' })).toContainText('Asia');
	await page.getByRole('option', { name: /Singapore/ }).click();
	await expect(summary).toContainText('Singapore · SGP1');
	await page.getByLabel('Datacenter region').click();
	await page.getByRole('option', { name: /Bangalore/ }).click();

	// Image: one row per OS, its versions in a list.
	await page.getByRole('radio', { name: 'Debian' }).click();
	await expect(request).toContainText('"image": "debian-13-x64"');
	await page.getByLabel('Ubuntu version').selectOption({ label: '24.04 (LTS) x64' });
	await expect(request).toContainText('"image": "ubuntu-24-04-x64"');
	await page.getByLabel('Ubuntu version').selectOption({ label: '26.04 (LTS) x64' });

	// Plan: DigitalOcean's tabs and plans, read live; the plan above the limit is dimmed with its reason.
	await expect(page.getByRole('tab', { name: /Storage-Optimized/ })).toBeVisible();
	await expect(page.getByText("s-8vcpu-16gb · above this account's limit")).toBeVisible();
	await page.getByRole('radio', { name: /\$48\.00/ }).click();
	await expect(total).toContainText('$48.00');
	await page.getByRole('tab', { name: /General Purpose/ }).click();
	await expect(summary).toContainText('General Purpose');
	await expect(total).toContainText('$63.00');
	await page.getByRole('tab', { name: /Storage-Optimized/ }).click();
	await expect(
		page.getByText('None of the Storage-Optimized plans can be made with this account in BLR1.'),
	).toBeVisible();
	await expect(summary).toContainText('so the Summary keeps your last plan');
	await page.getByRole('tab', { name: /Basic/ }).click();
	await expect(request).toContainText('"size": "s-1vcpu-1gb"');
	await page.getByRole('radio', { name: /\$24\.00/ }).click();
	await expect(request).toContainText('"size": "s-2vcpu-4gb"');

	// Backups ticked: Weekly by default, priced from the plan.
	await page.getByRole('checkbox', { name: /Enable automated backups/ }).click();
	await expect(total).toContainText('$28.80');
	await expect(request).toContainText('"plan": "weekly"');
	await page.getByRole('checkbox', { name: /Enable automated backups/ }).click();

	// Authentication, then name and Create.
	await page.getByRole('checkbox', { name: /example key/ }).click();
	await expect(summary).toContainText('Create asks your PIN.');
	await expect(summary).not.toContainText('Select an SSH key');
	await expect(request).toContainText(`"name": "browser-test-${info.project.name}-staging"`);
	await expect(request).toContainText('"user_data": "(docker/production/first-boot.yaml');
	await expect(summary.getByRole('button', { name: 'Create Droplet' })).toBeEnabled();

	// Networking: a public IPv4 address is optional (owner, 7 Dec 2026); untick it and IPv6 goes with it, and the
	// shop's own server says why it keeps one.
	const ipv4 = page.getByRole('checkbox', { name: /Public IPv4 address/ });
	await expect(ipv4).toContainText('Untick to keep the droplet inside its VPC.');
	await ipv4.click();
	await expect(request).toContainText('"public_networking": false');
	await expect(request).toContainText('"ipv6": false');
	await expect(page.getByRole('checkbox', { name: /Public IPv6 address/ })).toHaveAttribute('aria-disabled', 'true');
	await expect(summary).toContainText("the shop's server needs its public IPv4 address");
	await ipv4.click();
	await expect(request).not.toContainText('public_networking');
	await expect(summary.getByRole('button', { name: 'Create Droplet' })).toBeEnabled();
});

test('Create droplet’s tools choice is the console’s own server: $6, its volume, its first-boot file', async ({
	page,
}, info) => {
	const cors = (origin: string) => ({
		'access-control-allow-origin': origin,
		'access-control-allow-credentials': 'true',
		'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
	});
	await page.route('**/cloud/*/catalog', (route) =>
		route.request().method() === 'OPTIONS'
			? route.fulfill({ status: 204, headers: cors(route.request().headers()['origin'] ?? '*') })
			: route.fulfill({
					status: 200,
					contentType: 'application/json',
					headers: cors(route.request().headers()['origin'] ?? '*'),
					body: JSON.stringify({ state: 'ok', readAt: new Date().toISOString(), data: sampleCatalog }),
				}),
	);
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/droplets?tab=region`);
	// The banner's third choice (tools brief, T1 A); the volume is not on DigitalOcean yet, so it is made (T2 A).
	await page.getByRole('radio', { name: 'tools' }).click();
	await expect(page.getByText("New droplet for the Release Console's own server (tools)")).toBeVisible();
	if (info.project.name === 'phone') {
		await page.getByRole('tab', { name: 'Storage', exact: true }).click();
		await expect(page.getByText("Attach the console's volume saha-textile-release-console-data")).toBeVisible();
		await expect(page.getByText('made here, 10 GB, $1.00/mo')).toBeVisible();
		const bar = page.locator('.pcard').filter({ hasText: 'Next ›' });
		await expect(bar).toContainText('tools · BLR1');
		await expect(bar).toContainText('$7');
		await expect(bar).toContainText('volume $1.00');
		return;
	}
	await expect(page.getByText('tools plan · console · minimum')).toBeVisible();
	await expect(page.getByText("Attach the console's volume saha-textile-release-console-data")).toBeVisible();
	await expect(
		page.getByText('docker/release-console/first-boot.yaml (scripts/release-console/tools-first-boot.mjs)'),
	).toBeVisible();
	const summary = page.locator('.card').filter({ has: page.locator('.ch', { hasText: /^\s*Summary/ }) });
	await expect(summary.locator('.xk .n')).toContainText('$7.00');
	await expect(summary).toContainText('10 GB · $1.00/mo · saha-textile-release-console-data');
	await expect(page.getByLabel('Droplet name')).toHaveValue(`browser-test-${info.project.name}-tools`);
	await expect(page.getByText(/POST https:\/\/api\.digitalocean\.com\/v2\/droplets/)).toContainText(
		'(the volume saha-textile-release-console-data, found or made just before)',
	);
});

test('Create asks for the typed name, the admin password and the PIN, then follows each step', async ({
	page,
}, info) => {
	const base = `browser-test-${info.project.name}`;
	const at = new Date().toISOString();
	const steps = (upto: number) =>
		[
			['tunnel', 'Cloudflare tunnel for the server'],
			['first-boot', 'First-boot file filled in on this Mac'],
			['droplet', 'Request accepted by DigitalOcean'],
			['active', 'Server built and switched on'],
		].map(([key, label], n) => ({
			key,
			label,
			detail: n < upto ? 'done (sample)' : '',
			state: n < upto ? 'done' : n === upto ? 'running' : 'queued',
			ms: n < upto ? 1000 : null,
		}));
	const job = (upto: number, state: string) => ({
		id: 'job-sample',
		kind: 'create',
		environment: 'staging',
		name: `${base}-staging`,
		state,
		startedAt: at,
		finishedAt: state === 'running' ? null : at,
		steps: steps(upto),
		dropletId: 42,
		ipv4: '203.0.113.9',
		ipv6: null,
		privateIp: null,
		monthly: 24,
		hourly: 0.036,
		error: null,
	});
	let created: Record<string, unknown> | null = null;
	let reads = 0;
	const cors = (origin: string) => ({
		'access-control-allow-origin': origin,
		'access-control-allow-credentials': 'true',
		'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
		'access-control-allow-methods': 'GET, POST, OPTIONS',
	});
	await page.route('**/cloud/*/catalog', (route) =>
		route.fulfill({
			status: 200,
			contentType: 'application/json',
			headers: cors(route.request().headers()['origin'] ?? '*'),
			body: JSON.stringify({ state: 'ok', readAt: at, data: sampleCatalog }),
		}),
	);
	await page.route('**/droplet-jobs/**', (route) => {
		const headers = cors(route.request().headers()['origin'] ?? '*');
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		if (route.request().method() === 'POST') {
			created = route.request().postDataJSON() as Record<string, unknown>;
			return route.fulfill({
				status: 202,
				contentType: 'application/json',
				headers,
				body: JSON.stringify(job(0, 'running')),
			});
		}
		reads += 1;
		const body = reads < 2 ? job(2, 'running') : job(4, 'done');
		return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(body) });
	});
	await unlock(page);
	await page.goto(`/p/${base}/r/saha-textile/droplets?tab=region`);
	if (info.project.name === 'phone') {
		// Sign-in is behind "+3"; then Next to the last step, whose bar button is Create Droplet.
		await page.getByRole('button', { name: '+3' }).click();
		await page.getByRole('checkbox', { name: /example key/ }).click();
		await page.getByRole('button', { name: 'Next ›' }).click();
		await page.getByRole('button', { name: 'Next ›' }).click();
	} else await page.getByRole('checkbox', { name: /example key/ }).click();
	await page.getByRole('button', { name: 'Create Droplet' }).click();
	const box = page.getByRole('dialog', { name: `Create ${base}-staging` });
	await expect(box).toBeVisible();
	const go = box.getByRole('button', { name: /Create and pay/ });
	await expect(box.getByText('Type staging to confirm.')).toBeVisible();
	await box.getByLabel('Type staging to confirm').fill('staging');
	await box.getByLabel('Admin password for the Recovery Console').fill('example only words');
	await box.getByLabel('Admin password again').fill('example only words');
	await expect(box.getByText('Add at least one person who may sign in over SSH.')).toBeVisible();
	await box.getByLabel('Add a person who may sign in over SSH').fill('owner@example.com');
	await page.keyboard.press('Enter');
	await expect(box.getByText('Type your console PIN.')).toBeVisible();
	await expect(go).toBeDisabled();
	await box.getByLabel('PIN digit 1 of 6').click();
	await page.keyboard.type(PIN);
	await expect(go).toBeEnabled();
	await go.click();
	await expect(page.getByText('Each step, as it happens')).toBeVisible();
	await expect(page.getByText(`${base}-staging is ready`)).toBeVisible();
	expect(created).toMatchObject({
		confirm: 'staging',
		pin: PIN,
		sshEmails: ['owner@example.com'],
		draft: { environment: 'staging', sshKeyIds: [7] },
	});

	// Owner, 23 Nov: when a create finishes, a pop-up asks which environment the server is for, with the
	// repository's own environments; saving keeps the tag in the console (the real API, with the PIN).
	const name = `${base}-staging`;
	const tag = page.getByRole('dialog', { name: `Which environment is ${name} for?` });
	await expect(tag).toBeVisible();
	await expect(tag.getByLabel('Environment', { exact: true })).toHaveValue('staging');
	await expect(tag.getByRole('option')).toHaveText(['No environment', 'Local', 'Staging', 'Production']);
	await tag.getByLabel('PIN digit 1 of 6').click();
	await page.keyboard.type(PIN);
	await tag.getByRole('button', { name: 'Save' }).click();
	await expect(tag).toBeHidden();
	await expect(valueOf(page, 'Environment tag')).toContainText('staging');

	// Later, from DigitalOcean › Droplets: the list shows the tag, and the same box changes or clears it.
	await page.route('**/cloud/*/droplets', (route) =>
		route.fulfill({
			status: 200,
			contentType: 'application/json',
			headers: cors(route.request().headers()['origin'] ?? '*'),
			body: JSON.stringify({
				state: 'ok',
				readAt: at,
				data: [
					{
						id: 42,
						name,
						status: 'active',
						region: 'blr1',
						size: 's-2vcpu-4gb',
						vcpus: 2,
						memoryMb: 4096,
						diskGb: 80,
						ipv4: '203.0.113.9',
						tags: [base],
						createdAt: at,
					},
				],
			}),
		}),
	);
	await page.goto(`/p/${base}/r/saha-textile/droplets?tab=list`);
	// The Environment cell's button names the tag, or says Tag environment.
	const env = rowWith(page, new RegExp(name)).getByRole('button');
	await expect(env).toHaveText(/staging/);
	await env.click();
	await tag.getByLabel('Environment', { exact: true }).selectOption('');
	await tag.getByLabel('PIN digit 1 of 6').click();
	await page.keyboard.type(PIN);
	await tag.getByRole('button', { name: 'Save' }).click();
	await expect(tag).toBeHidden();
	await expect(env).toHaveText(/Tag environment/);
});

test('pages without the environment switch label each row with its environment', async ({ page }, info) => {
	const base = `browser-test-${info.project.name}`;
	const at = new Date().toISOString();
	await sampleGithub(page);
	await page.route(/\/github\/pulls\?state=/, (route) => {
		const headers = {
			'access-control-allow-origin': route.request().headers()['origin'] ?? '*',
			'access-control-allow-credentials': 'true',
			'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
			'access-control-allow-methods': 'GET, POST, OPTIONS',
		};
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		return route.fulfill({
			status: 200,
			contentType: 'application/json',
			headers,
			body: JSON.stringify({
				state: 'ok',
				readAt: at,
				data: [
					{
						number: 7,
						title: 'Sale banner',
						author: 'a',
						branch: 'feat/sale',
						base: 'staging',
						draft: false,
						state: 'open',
						updatedAt: at,
						url: 'https://github.com/example/pull/7',
						commits: 1,
						additions: 1,
						deletions: 0,
						checks: null,
						review: 'none',
					},
					{
						number: 8,
						title: 'Release',
						author: 'a',
						branch: 'staging',
						base: 'main',
						draft: false,
						state: 'open',
						updatedAt: at,
						url: 'https://github.com/example/pull/8',
						commits: 1,
						additions: 1,
						deletions: 0,
						checks: null,
						review: 'none',
					},
				],
			}),
		});
	});
	await unlock(page);
	// The switch is gone on Ship › Code; a pull request's target branch names its environments.
	await page.goto(`/p/${base}/r/saha-textile/pulls?tab=list`);
	await expect(rowWith(page, /Sale banner/)).toContainText('Staging');
	await expect(rowWith(page, /Release/)).toContainText('Production');
	await expectEnvironmentSwitch(page, false);
	// Run pages are about one environment and keep the switch.
	await page.goto(`/p/${base}/r/saha-textile/services`);
	await expectEnvironmentSwitch(page, true);
});

test('a DigitalOcean product screen lists, opens its create form with the price, and sends it with the PIN', async ({
	page,
}, info) => {
	const base = `browser-test-${info.project.name}`;
	const at = new Date().toISOString();
	const field = (key: string, label: string, type: string, value: unknown) => ({
		key,
		label,
		type,
		options: [],
		value,
		help: '',
		required: true,
		min: null,
		max: null,
		readOnly: false,
	});
	const list = {
		type: 'view',
		picker: null,
		view: {
			head: null,
			stats: [{ label: 'Volumes', value: '1', sub: '' }],
			notes: [],
			facts: [],
			tables: [
				{
					title: 'Block storage volumes',
					columns: [
						{ key: 'name', label: 'Volume', mono: false },
						{ key: 'size', label: 'Size', mono: true },
					],
					rows: [
						{
							id: 'vol-1',
							name: 'example-data',
							cells: { name: 'example-data', size: '100 GiB' },
							tone: null,
						},
					],
					empty: 'No volumes on this account.',
					opens: true,
				},
			],
			links: [],
			actions: [{ label: 'Create volume', form: 'create', tone: 'primary' }],
		},
	};
	const create = {
		type: 'form',
		picker: null,
		form: {
			key: 'create',
			title: 'Create a volume',
			submit: 'Create volume',
			fields: [field('name', 'Name', 'text', 'example-new'), field('size', 'Size (GiB)', 'number', 50)],
			cost: '$5.00 a month for 50 GiB, billed by the hour.',
			notes: [],
			confirmName: null,
			danger: false,
			blocked: null,
		},
	};
	const job = {
		id: 'product-job-sample',
		screen: 'volumes',
		form: 'create',
		target: 'Creating volume example-new',
		startedAt: at,
		finishedAt: at,
		state: 'done',
		message: 'Done.',
		productId: 'vol-2',
		steps: [{ label: 'Sent to DigitalOcean with the PIN', detail: 'Creating volume example-new', state: 'done' }],
	};
	let sent: Record<string, unknown> | null = null;
	await page.route('**/products/volumes/**', (route) => {
		const headers = {
			'access-control-allow-origin': route.request().headers()['origin'] ?? '*',
			'access-control-allow-credentials': 'true',
			'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
			'access-control-allow-methods': 'GET, POST, OPTIONS',
		};
		const url = route.request().url();
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		const json = (status: number, body: unknown) =>
			route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) });
		if (route.request().method() === 'POST') {
			sent = route.request().postDataJSON() as Record<string, unknown>;
			return json(202, job);
		}
		if (url.includes('/jobs')) return json(200, sent ? [job] : []);
		if (url.includes('/tab/create')) return json(200, { state: 'ok', readAt: at, data: create });
		return json(200, { state: 'ok', readAt: at, data: list });
	});
	await unlock(page);
	await page.goto(`/p/${base}/r/saha-textile/volumes`);
	await expect(page.getByText('example-data', { exact: true })).toBeVisible();
	// The create form is the screen's New volume tab.
	await page.getByRole('tab', { name: 'New volume' }).click();
	await expect(page.getByText('$5.00 a month for 50 GiB, billed by the hour.')).toBeVisible();
	await page.getByLabel('Size (GiB)').fill('60');
	// The title row repeats the form's main button; the form's own sends it.
	await page.getByRole('button', { name: 'Create volume', exact: true }).last().click();
	const box = page.getByRole('dialog', { name: 'Create a volume' });
	await expect(box).toBeVisible();
	const go = box.getByRole('button', { name: 'Create volume' });
	await expect(go).toBeDisabled();
	await box.getByLabel('PIN digit 1 of 6').click();
	await page.keyboard.type(PIN);
	await go.click();
	await expect(page.getByRole('tab', { name: 'Creating' })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByText('Creating volume example-new').first()).toBeVisible();
	expect(sent).toMatchObject({ pin: PIN, values: { name: 'example-new', size: 60 } });
});

/** A made-up answer for one console API address (no real account is read). */
async function answerWith(page: Page, url: string, body: unknown): Promise<void> {
	await page.route(url, (route) => {
		const origin = route.request().headers()['origin'] ?? '*';
		const headers = {
			'access-control-allow-origin': origin,
			'access-control-allow-credentials': 'true',
			'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
			'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
		};
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(body) });
	});
}

const rotationWaiting = {
	environment: 'staging',
	tier: 'staging',
	state: {
		pending: ['redis'],
		pendingAt: new Date().toISOString(),
		requestedAt: null,
		graceAt: null,
		graceNames: [],
		lastAt: new Date().toISOString(),
		lastChanged: ['REDIS_PASSWORD'],
	},
	graceDaysLeft: null,
};

test('Release Path: a refused deploy, the rotation section and the reachable card on Live deploy', async ({
	page,
}, info) => {
	const at = new Date().toISOString();
	await sampleServerDeploy(page, 'staging');
	await answerWith(page, '**/server-deploy/staging', {
		state: 'ok',
		readAt: at,
		data: {
			environment: 'staging',
			target: 'staging',
			branch: 'staging',
			setup: { environmentExists: true, missingVariables: [], missingSecrets: [], workflowOnBranch: true },
			run: {
				id: 9,
				url: 'https://github.com/example/actions/runs/9',
				branch: 'staging',
				commit: '08ac015',
				status: 'completed',
				conclusion: 'failure',
				createdAt: at,
				waiting: [],
				jobs: [],
			},
			recent: [],
			failure: {
				kind: 'refused-secrets',
				step: null,
				message: 'This release changes secrets the database, Redis or search already run with: redis-password.',
				names: ['redis-password'],
			},
			tags: [],
		},
	});
	await answerWith(page, '**/rotation/staging', rotationWaiting);
	await answerWith(page, '**/droplet-jobs/reachable/staging', {
		environment: 'staging',
		checks: [
			{ key: 'health', label: 'Health through Cloudflare', ok: true, detail: 'answered 200', fix: null },
			{
				key: 'origin-pulls',
				label: 'Origin pulls certificate on api-staging.example.com',
				ok: false,
				detail: 'missing on api-staging.example.com',
				fix: 'origin-pulls',
			},
		],
	});
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/deploy`);
	await pickEnvironment(page, 'Staging');
	await expect(page.getByText('Redis password in Infisical differs from what the server runs with.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Deploy again with rotation' })).toBeVisible();
	await expect(page.getByText('Through Cloudflare · not reachable')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Turn origin pulls on again' })).toBeVisible();
	await expect(page.getByText('1 value in Infisical differs from what the server runs.')).toBeVisible();
	await expect(page.getByText('→ release staging --rotate')).toBeVisible();
	// The title row repeats the card's main button; both wait for the typed name and the PIN.
	const go = page.getByRole('button', { name: 'Deploy and rotate' });
	for (const b of [go.first(), go.last()]) await expect(b).toBeDisabled();
	await page.getByLabel('Type staging to confirm').fill('staging');
	await page.getByLabel('Console PIN to deploy').getByLabel('PIN digit 1 of 6').click();
	await page.keyboard.type(PIN);
	for (const b of [go.first(), go.last()]) await expect(b).toBeEnabled();
});

test('Release Path: Rotate, the ready card, the server panels, the database monitor and traces', async ({
	page,
}, info) => {
	const base = `/p/browser-test-${info.project.name}/r/saha-textile`;
	const at = new Date().toISOString();
	await answerWith(page, '**/rotation/staging', rotationWaiting);
	await answerWith(page, '**/droplet-jobs/job-ready', {
		id: 'job-ready',
		kind: 'create',
		environment: 'staging',
		name: 'browser-test-staging',
		state: 'failed',
		startedAt: at,
		finishedAt: at,
		steps: [{ key: 'ready', label: 'What is left for you', detail: 'Not finished', state: 'failed', ms: 1 }],
		dropletId: 42,
		ipv4: '203.0.113.9',
		ipv6: null,
		privateIp: null,
		sshHost: null,
		monthly: 24,
		hourly: 0.036,
		error: 'Not finished: 1 thing left before staging can deploy. Fix it, then Finish setup.',
		left: [{ text: 'GitHub’s staging environment has no required reviewer.', blocking: true }],
	});
	await answerWith(page, '**/server-state/staging', {
		environment: 'staging',
		machine: { state: 'ok', message: 'monitoring', cpuPercent: 14, memoryPercent: 72, diskPercent: 31 },
		shop: { state: 'ok', message: 'queues empty', queues: [] },
		containers: {
			state: 'ok',
			message: '1 running · 0 restarting',
			items: [
				{
					service: 'api',
					name: 'api-1',
					state: 'running',
					health: 'healthy',
					restarts: 0,
					cpuPercent: 3,
					memBytes: 262 * 1024 ** 2,
					memLimitBytes: 768 * 1024 ** 2,
				},
			],
		},
		readAt: at,
	});
	await answerWith(page, '**/server-state/staging/db-report', { error: 'The monitor login is not set up.' });
	await answerWith(page, '**/api/local/tracing', {
		state: 'on',
		store: true,
		address: true,
		apps: ['API', 'Worker', 'Shop'].map((label) => ({
			label,
			service: `saha-textile-${label === 'Shop' ? 'storefront' : label.toLowerCase()}`,
			sending: true,
			note: 'sending · 3 traces in the last hour',
			tone: 'ok',
		})),
	});
	await answerWith(page, '**/api/local/traces?view=slowest', {
		state: 'ok',
		message: '1 traces in the last hour',
		services: ['saha-textile-api'],
		traces: [
			{
				id: 'abcdef0123456789',
				name: 'GET /catalog/products/{{slug}}',
				service: 'saha-textile-api',
				ms: 288,
				status: 200,
				error: false,
				at,
				spans: 2,
				requestId: null,
				build: null,
			},
		],
		edges: [{ from: 'API', to: 'MongoDB', calls: 1, ms: 181 }],
	});
	await answerWith(page, '**/api/local/traces/abcdef0123456789', {
		id: 'abcdef0123456789',
		name: 'GET /catalog/products/{{slug}}',
		service: 'saha-textile-api',
		ms: 288,
		status: 200,
		error: false,
		at,
		requestId: null,
		build: null,
		spans: [
			{
				id: 'a',
				parentId: null,
				name: 'GET /catalog/products/{{slug}}',
				service: 'saha-textile-api',
				where: 'API',
				startMs: 0,
				ms: 288,
				depth: 0,
				error: false,
				query: null,
			},
			{
				id: 'b',
				parentId: 'a',
				name: 'variants.find',
				service: 'saha-textile-api',
				where: 'MongoDB',
				startMs: 30,
				ms: 181,
				depth: 1,
				error: false,
				query: '{ productId: ? }',
			},
		],
		diagnose: [{ rule: 'slow-database', text: 'variants.find on MongoDB took 181 ms', spanId: 'b' }],
	});
	await unlock(page);
	// Run › Secrets › Rotate on Staging: what waits for a deploy with rotation, and the values to pick.
	await page.goto(`${base}/secrets?tab=rotate`);
	await pickEnvironment(page, 'Staging');
	await expect(page.getByText('Waiting for a deploy with rotation:')).toBeVisible();
	await expect(page.getByText('Database monitor password', { exact: true })).toBeVisible();
	const make = page.getByRole('button', { name: /Make new values/ });
	for (const b of [make.first(), make.last()]) await expect(b).toBeDisabled();
	// The create job's ready card: what is left, and Finish setup.
	await page.goto(`${base}/droplets?tab=creating&job=job-ready`);
	await expect(page.getByText('Left for you', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Finish setup' })).toBeVisible();
	// Run › Infrastructure on Staging: DigitalOcean monitoring, /ops and the observer's containers.
	await page.goto(`${base}/infra`);
	await pickEnvironment(page, 'Staging');
	for (const [label, value] of [
		['CPU', '14%'],
		['Memory', '72%'],
		['Disk', '31%'],
	])
		await expect(figure(page, label)).toContainText(value);
	await expect(
		isPhone(page) ? rowWith(page, /^\s*api\b/) : page.getByRole('cell', { name: 'api', exact: true }),
	).toBeVisible();
	await page.goto(`${base}/queries`);
	await pickEnvironment(page, 'Staging');
	await expect(page.getByText('The monitor login is not set up.')).toBeVisible();
	// Watch › Traces on Local: the slowest request, its waterfall and Diagnose.
	await page.goto(`${base}/traces?tab=list`);
	await pickEnvironment(page, 'Local');
	// A desktop's row has its Waterfall button; a phone's row opens it.
	await (
		isPhone(page)
			? page.getByRole('link', { name: /GET \/catalog\/products/ })
			: page.getByRole('button', { name: 'Waterfall' }).first()
	).click();
	await expect(page.getByText('variants.find on MongoDB took 181 ms')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Open in Database monitor' })).toBeVisible();
});

test('Tracing switch: off, Turn tracing on with the PIN and its output, then the Sending list and Turn tracing off', async ({
	page,
}, info) => {
	const base = `/p/browser-test-${info.project.name}/r/saha-textile`;
	const at = new Date().toISOString();
	const apps = (shop: { sending: boolean; note: string; tone: string }) => [
		{
			label: 'API',
			service: 'saha-textile-api',
			sending: true,
			note: 'sending · 12 traces in the last hour',
			tone: 'ok',
		},
		{
			label: 'Worker',
			service: 'saha-textile-worker',
			sending: true,
			note: 'sending · 2 traces in the last hour',
			tone: 'ok',
		},
		{ label: 'Shop', service: 'saha-textile-storefront', ...shop },
	];
	await answerWith(page, '**/api/local/jobs', []);
	await answerWith(page, '**/api/local/tracing', { state: 'off', store: false, address: false, apps: [] });
	const job = {
		id: 'job-trace',
		kind: 'stack',
		label: 'Turn tracing on for this Mac',
		status: 'passed',
		startedAt: at,
		finishedAt: at,
		exitCode: 0,
		lines: [
			{
				seq: 1,
				stream: 'out',
				text: '17:42:03 Trace store started · 127.0.0.1:10428 · keeps 7 days, at most 2 GiB',
				event: null,
			},
			{
				seq: 2,
				stream: 'out',
				text: '17:42:05 Local stack: address set · restarting api, worker, storefront…',
				event: null,
			},
			{ seq: 3, stream: 'out', text: '17:42:41 First traces: API ✓ · worker ✓ · shop —', event: null },
		],
	};
	await answerWith(page, '**/api/local/run/tracing-on', job);
	await answerWith(page, '**/api/local/jobs/job-trace*', job);
	await unlock(page);
	await page.goto(`${base}/traces?tab=list`);
	await pickEnvironment(page, 'Local');
	await expect(page.getByText('Tracing is off on this Mac.')).toBeVisible();
	await expect(page.getByText('http://127.0.0.1:10428/insert/opentelemetry/v1/traces')).toBeVisible();
	// Pressed again if the first press did not reach the page while this Mac was busy (seen once, 23 Nov).
	// Turn tracing on asks for the PIN over the page.
	const output = page.getByText('Output · Turn tracing on for this Mac');
	const ask = page.getByRole('dialog', { name: 'Turn tracing on' });
	await expect(async () => {
		if (!(await output.isVisible())) {
			if (!(await ask.isVisible())) await page.getByRole('button', { name: 'Turn tracing on' }).first().click();
			await ask.getByLabel('Console PIN to turn tracing on').getByLabel('PIN digit 1 of 6').click();
			await page.keyboard.type('123456');
			await ask.getByRole('button', { name: 'Turn tracing on' }).click();
		}
		await expect(output).toBeVisible({ timeout: 5000 });
	}).toPass({ timeout: 30_000 });
	await expect(page.getByText('17:42:03', { exact: true })).toBeVisible();
	await expect(page.getByText('First traces: API ✓ · worker ✓ · shop —')).toBeVisible();
	// On, with the shop started in a terminal before the address: the Sending list says why.
	await answerWith(page, '**/api/local/tracing', {
		state: 'on',
		store: true,
		address: true,
		apps: apps({
			sending: false,
			note: 'runs on :4200, started outside the console before tracing was turned on · it sends from its next start',
			tone: 'amber',
		}),
	});
	await answerWith(page, '**/api/local/traces?view=slowest', {
		state: 'ok',
		message: '1 traces in the last hour',
		services: ['saha-textile-api'],
		traces: [],
		edges: [],
	});
	await page.reload();
	await pickEnvironment(page, 'Local');
	await expect(page.getByText('Sending · the last hour')).toBeVisible();
	await expect(page.getByText(/started outside the console before tracing was turned on/)).toBeVisible();
	await expect(page.getByRole('button', { name: 'Turn tracing off' }).first()).toBeVisible();
	// The store stopped by itself: the amber banner and Start it again.
	await answerWith(page, '**/api/local/tracing', { state: 'stopped', store: false, address: true, apps: [] });
	await page.reload();
	await pickEnvironment(page, 'Local');
	await expect(page.getByText('The trace store has stopped,')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Start it again' }).first()).toBeVisible();
});

/**
 * Ship › Code › Coverage (brief CRmpBdP3ce62g1JoCAhh23). The answers are real: this Mac's coverage of the
 * console API and contracts folders, run through the console's own coverage model when the fixtures were
 * made (two runs listed, one still going), with one failure added so the failure card can be checked.
 */
async function sampleCoverage(page: Page): Promise<void> {
	const fixture = (name: string) => readFileSync(new URL(`fixtures/coverage-${name}.json`, import.meta.url), 'utf8');
	await page.route('**/coverage/runs', (route) =>
		route.fulfill({ contentType: 'application/json', body: fixture('runs') }),
	);
	await page.route('**/coverage/tree?**', (route) =>
		route.fulfill({ contentType: 'application/json', body: fixture('tree') }),
	);
	await page.route('**/coverage/file?**', (route) => {
		const path = new URL(route.request().url()).searchParams.get('path') ?? '';
		const body = path.endsWith('github-deploys.ts')
			? fixture('file-deploys')
			: path.endsWith('zip.ts')
				? fixture('file-zip')
				: JSON.stringify({
						state: 'ok',
						readAt: '2026-11-24T03:00:00.000Z',
						data: {
							path,
							sha: 'f00d',
							counts: null,
							text: ['// a test file'],
							lines: [{ h: null, c: 'none', notes: [] }],
							gaps: [],
							specs: [],
							failures: [],
							changed: [],
							note: 'Not measured: this file has no code the tests run (styles, templates, data, docs or settings).',
						},
					});
		return route.fulfill({ contentType: 'application/json', body });
	});
}

test('Coverage shows the tree with every folder’s numbers, a file at the side, its gaps, a failure and the map', async ({
	page,
}, info) => {
	await sampleCoverage(page);
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/coverage?tab=tree`);
	await expect(page.getByRole('heading', { name: 'Coverage' })).toBeVisible();
	// The newest run with reports opens; a run still going cannot be chosen.
	const from = page.getByRole('radiogroup', { name: 'Coverage from' });
	await expect(from.locator('[data-run="901"]')).toHaveAttribute('aria-checked', 'true');
	await expect(from.locator('[data-run="902"]')).toBeDisabled();
	// The root row: a desktop names it the whole codebase; a phone's row shows its four figures under it.
	if (isPhone(page)) await expect(page.locator('[data-path=""]')).toContainText(/S [\d.]+ · B [\d.]+ · F/);
	else await expect(page.getByText('whole codebase', { exact: true })).toBeVisible();
	// The run's tests, by the tree's title.
	await expect(page.getByText('● 1 failed', { exact: true }).first()).toBeVisible();
	// Compare with is the console's own field, and sits in its row, clear of the tree below it.
	const compare = page.getByRole('combobox', { name: 'Compare with' });
	await expect(compare).toHaveClass(/\bin\b/);
	// One arrow: Chrome's own on the kit's field, or, on a customisable select, its picker icon hidden.
	const [look, icon] = await compare.evaluate((el) => [
		getComputedStyle(el).appearance,
		getComputedStyle(el, '::picker-icon').display,
	]);
	expect(look !== 'base-select' || icon === 'none').toBe(true);
	await compare.scrollIntoViewIfNeeded();
	const tree = page.getByRole('treegrid', { name: 'Code tree with coverage' });
	const [box, table] = await Promise.all([compare.boundingBox(), tree.boundingBox()]);
	// The console's 12 px between parts, so the row never sits on the table's border.
	expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual((table?.y ?? 0) - 8);
	// The console's loader shows for a second on every page; the picture waits for it to lift.
	await expect(page.locator('rc-load-overlay.on')).toHaveCount(0);
	const screen = page.viewportSize() ?? { width: 1280, height: 720 };
	const top = Math.max(0, (box?.y ?? 0) - 120);
	await page.screenshot({
		path: info.outputPath('coverage-compare-with.png'),
		clip: { x: 0, y: top, width: screen.width, height: Math.min(screen.height, (table?.y ?? 0) + 80) - top },
	});
	// A folder opens one level; a workspace whose tests failed says so.
	await tree.locator('[data-path="apps"]').click();
	await expect(tree.locator('[data-path="apps/release-console-api"]')).toContainText(/1 (test )?failed/);
	// Find a file, open it at the side (on a phone, in the tree's place).
	await page.keyboard.press('/');
	await page.getByLabel('Find a file').fill('github-deploys');
	await tree.locator('[data-path="apps/release-console-api/src/vendors/github-deploys.ts"]').click();
	// Its lines: red where a line never ran, and the words of each gap under its line.
	const lines = page.getByLabel("The file's lines");
	await expect(lines.locator('[data-ln]').first()).toBeVisible();
	await expect(lines.locator('[data-ln].e').first()).toBeVisible();
	await expect(lines.locator('[data-notes]').first()).toContainText(/never/);
	await expect(page).toHaveURL(/file=apps%2Frelease-console-api%2Fsrc%2Fvendors%2Fgithub-deploys\.ts/);
	// n steps to the first gap, puts its line in the address and lights its number.
	await lines.click();
	await page.keyboard.press('n');
	await expect(page).toHaveURL(/line=\d+/);
	await expect(lines.locator('[data-ln]:has(> b)')).toHaveCount(1);
	// The gap list, then the failure with expected against received.
	await page.getByRole('tab', { name: /^Gaps/ }).click();
	await expect(
		page.getByRole('button', { name: /never (true|false|called|ran|reached|needed)/ }).first(),
	).toBeVisible();
	await page.getByRole('tab', { name: /^Tests/ }).click();
	await expect(page.getByText("expected 'waiting' to be 'approved'")).toBeVisible();
	// Run on This Mac takes the PIN; this browser test has no Mac helper, so it says so.
	await page.getByLabel('Console PIN to run a test file on this Mac').fill(PIN);
	await page.getByRole('button', { name: /Run github-deploys\.test\.ts on This Mac/ }).click();
	await expect(page.getByText(/Mac helper/).first()).toBeVisible();
	await expect(page.getByText("'approved'", { exact: true })).toBeVisible();
	await expect(page.getByText("'waiting'", { exact: true })).toBeVisible();
	// A step of the failure opens that line in the same pane.
	await page.getByRole('button', { name: 'apps/release-console-api/src/vendors/github-deploys.ts:40' }).click();
	await expect(lines.locator('[data-ln="40"] > b')).toBeVisible();
	await page.getByRole('tab', { name: /^Tests/ }).click();
	await page.getByRole('button', { name: /github-deploys\.test\.ts:12/ }).click();
	await expect(page.getByText(/Not measured: /)).toBeVisible();
	// Esc closes the file and takes it out of the address.
	await page.keyboard.press('Escape');
	await expect(lines).toHaveCount(0);
	await expect(page).not.toHaveURL(/file=/);
	// The run's slowest test files.
	await page.getByRole('button', { name: 'Slowest tests', exact: true }).click();
	await expect(page.getByText('Slowest test files · this run')).toBeVisible();
	await expect(
		page
			.locator('dl')
			.filter({ hasText: /\.test\.ts/ })
			.first(),
	).toContainText(/\d+\.\d s/);
	// The map: each folder's contents as cells; a folder cell goes inside, its trail above.
	await page.getByRole('tab', { name: 'Map', exact: true }).click();
	const api = page.getByRole('button', { name: /^apps\/release-console-api · [\d.]+% of/ });
	await expect(api).toBeVisible();
	await api.click();
	await expect(
		page.getByRole('button', { name: /^apps\/release-console-api\/src\/\S+ · [\d.]+% of/ }).first(),
	).toBeVisible();
	await expect(page.getByRole('button', { name: 'apps', exact: true })).toBeVisible();
});

test('Pull requests: a row opens its page with the whole description, the conversation, commits, checks and changed lines', async ({
	page,
}, info) => {
	const at = new Date().toISOString();
	const title =
		'feat: everything since PR #6 — shop, admin, orders, accounts, media, Page Builder, Release Console, deployment, and the long tail of fixes';
	const section = (n: number) =>
		`<h2>Section ${n}</h2><p>${'Everything built since PR #6, from 7 to 23 November 2026: <strong>1,139 commits</strong> across the shop, the admin and the API. '.repeat(6)}</p><h3>Part ${n}.1</h3><ul><li>One</li><li>Two with <code>code</code></li></ul>`;
	const body =
		Array.from({ length: 22 }, (_, i) => section(i + 1)).join('') +
		'<p>See <a href="https://github.com/o/r/pull/6">#6</a>.</p>';
	const check = (id: number, name: string, status: string, actionsJob = true) => ({
		id,
		name,
		app: actionsJob ? 'GitHub Actions' : 'SonarCloud',
		status,
		startedAt: at,
		completedAt: status === 'running' ? null : at,
		url: 'https://github.com/o/r/runs/1',
		actionsJob,
	});
	const pr = {
		number: 7,
		title,
		state: 'open',
		draft: false,
		author: 'kaizer03',
		base: 'dev',
		head: 'feat/combined-after-pr6',
		baseSha: 'base0001',
		headSha: '33d575f3aaaabbbb',
		url: 'https://github.com/o/r/pull/7',
		createdAt: at,
		updatedAt: at,
		mergedAt: null,
		mergedBy: '',
		closedAt: null,
		bodyHtml: body,
		bodyLength: 37071,
		commits: 1339,
		additions: 623963,
		deletions: 41288,
		changedFiles: 4105,
		mergeable: true,
		mergeableState: 'blocked',
		autoMerge: false,
		canAutoMerge: true,
		checks: { total: 3, running: 1, passed: 1, failed: 1 },
		checkList: [
			check(1, 'Lint & Typecheck', 'passed'),
			check(2, 'Browser tests on production builds', 'failed'),
			check(3, 'Sonar', 'running', false),
		],
		review: 'required',
		reviewers: [],
		labels: [],
		events: [
			{
				kind: 'opened',
				who: 'kaizer03',
				at,
				text: 'opened this pull request',
				html: '',
				tone: null,
				sha: '',
				checkId: null,
				url: '',
			},
			{
				kind: 'pushed',
				who: 'kaizer03',
				at,
				text: 'pushed 14 commits d932b3e5 … 33d575f3',
				html: '',
				tone: null,
				sha: '',
				checkId: null,
				url: '',
			},
			{
				kind: 'commented',
				who: 'kaizer03',
				at,
				text: 'commented',
				html: '<p>Please check the media <code>.zip</code> test first.</p>',
				tone: null,
				sha: '',
				checkId: null,
				url: '',
			},
			{
				kind: 'check-failed',
				who: '',
				at,
				text: 'Browser tests on production builds failed on 33d575f3',
				html: '',
				tone: 'red',
				sha: '',
				checkId: 2,
				url: '',
			},
		],
	};
	const row = {
		number: 7,
		title,
		author: 'kaizer03',
		branch: pr.head,
		base: 'dev',
		draft: false,
		state: 'open',
		updatedAt: at,
		url: pr.url,
		commits: 1339,
		additions: 623963,
		deletions: 41288,
		checks: { total: 12, running: 10, passed: 2, failed: 0 },
		review: 'required',
	};
	const files = [
		'apps/release-console/src/app/screens/vendor-screens.ts',
		'apps/release-console/src/styles.css',
		'docs/release-console/pulls.md',
	].map((path) => ({
		path,
		previous: null,
		status: 'modified',
		additions: 6,
		deletions: 1,
		binary: false,
	}));
	const diff = {
		path: files[0]?.path,
		previous: null,
		status: 'modified',
		binary: false,
		sizeBefore: null,
		sizeAfter: null,
		whole: false,
		source: 'copy',
		lines: [
			{ kind: 'hunk', old: null, new: null, text: '@@ -112,7 +112,12 @@ export class VendorState {' },
			{ kind: 'ctx', old: 112, new: 112, text: '\t\t@for (p of rows(); track p.number) {' },
			{ kind: 'del', old: 113, new: null, text: '\t\t\t<tr>' },
			{ kind: 'add', old: null, new: 113, text: '\t\t\t<tr' },
			{ kind: 'add', old: null, new: 114, text: '\t\t\t\ttabindex="0"' },
			{ kind: 'add', old: null, new: 115, text: '\t\t\t\t(click)="open(p.number)"' },
		],
	};
	const answers: Array<[string | RegExp, unknown]> = [
		[/\/github\/pulls\?state=/, { state: 'ok', readAt: at, data: [row] }],
		[/\/github\/pulls\/7$/, { state: 'ok', readAt: at, data: pr }],
		[
			/\/github\/pulls\/7\/commits\?/,
			{
				state: 'ok',
				readAt: at,
				data: {
					total: 1339,
					page: 1,
					pages: 14,
					commits: [
						{
							sha: '33d575f3aaaabbbb',
							headline: 'test(e2e): the media .zip test waits for the .zip’s own answer',
							author: 'kaizer03',
							date: at,
							checks: 'running',
						},
					],
				},
			},
		],
		[
			/\/github\/pulls\/7\/files$/,
			{
				state: 'ok',
				readAt: at,
				data: {
					total: 4105,
					source: 'copy',
					note: '4,105 files. GitHub lists a pull request’s first 3,000, so this list and every change come from the console’s own copy of the repository.',
					files,
				},
			},
		],
		[/\/github\/pulls\/7\/diff\?/, { state: 'ok', readAt: at, data: diff }],
		[
			/\/checks\/2\/log$/,
			{
				state: 'ok',
				readAt: at,
				data: {
					lines: [
						{ n: 1331, text: '1) [admin] › e2e/media-page.admin.spec.ts:122:6', bad: false },
						{ n: 1334, text: 'Error: expect(locator).toBeVisible() failed', bad: true },
					],
				},
			},
		],
	];
	await page.route(/\/api\/projects\/.*\/github\/pulls/, (route) => {
		const origin = route.request().headers()['origin'] ?? '*';
		const headers = {
			'access-control-allow-origin': origin,
			'access-control-allow-credentials': 'true',
			'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
			'access-control-allow-methods': 'GET, POST, OPTIONS',
		};
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		const url = route.request().url();
		const body = answers.find(([re]) => (re instanceof RegExp ? re.test(url) : url.includes(re)))?.[1] ?? {
			state: 'error',
			message: 'not stubbed',
		};
		return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(body) });
	});
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/pulls`);
	await expect(page.getByText('10 running')).toBeVisible();
	// The list switches between open and closed pull requests with the card's own chips.
	await expect(page.getByRole('button', { name: 'open', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'closed and merged', exact: true })).toBeVisible();
	// The console's loader shows for a second on every page; the picture waits for it to lift.
	await expect(page.locator('rc-load-overlay.on')).toHaveCount(0);
	await page.screenshot({ path: info.outputPath('pull-requests-list.png'), fullPage: true });
	// The whole row opens the pull request's page, as GitHub's list does.
	const phone = info.project.name === 'phone';
	const opens = new RegExp(title.slice(0, 30));
	await (phone ? page.getByRole('link', { name: opens }) : page.getByRole('cell', { name: opens })).click();
	await expect(page).toHaveURL(/pr=7/);
	await expect(page).toHaveURL(/tab=overview/);
	const head = page.getByRole('region', { name: 'The pull request' });
	await expect(head).toContainText('the long tail of fixes');
	// Two boxes overlap when neither lies wholly beside or below the other.
	const apart = async (a: Locator, b: Locator) => {
		const [x, y] = [await a.boundingBox(), await b.boundingBox()];
		if (!x || !y) throw new Error('not drawn');
		return (
			x.x + x.width <= y.x + 0.5 ||
			y.x + y.width <= x.x + 0.5 ||
			x.y + x.height <= y.y + 0.5 ||
			y.y + y.height <= x.y + 0.5
		);
	};
	const badge = head.getByText(/merge blocked$/);
	await expect(badge).toBeVisible();
	for (const name of ['Merge', 'Review', 'Close, reopen or update'])
		expect(await apart(badge, page.getByRole('button', { name, exact: true }))).toBe(true);
	const merge = page.locator('[data-merge]');
	await expect(merge).toContainText('1 of 3 checks running');
	await expect(page.getByRole('button', { name: 'Merge', exact: true })).toBeDisabled();
	// The branch boxes keep the console's 12 px clear of the merge status box (owner, 24 Nov: they sat on its border),
	// the base has its ▾ and the head its copy button (brief 7Hu1SuB3A8qiJzeDwvFZLR, A1–A4).
	const branchBox = await head.locator('[data-pair]').last().boundingBox();
	const mergeBox = await cardOf(merge).boundingBox();
	if (!branchBox || !mergeBox) throw new Error('not drawn');
	expect(mergeBox.y - (branchBox.y + branchBox.height)).toBeGreaterThanOrEqual(11.5);
	await expect(page.getByRole('button', { name: 'Change the base branch' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Copy the branch name' })).toBeVisible();
	await head.screenshot({ path: info.outputPath('pull-request-header.png') });
	// The whole description, with its outline; the last section is there too.
	await expect(page.getByText('Description · 37,071 characters · as GitHub draws it')).toBeVisible();
	const description = page.locator('[data-md]').first();
	await expect(description.getByRole('heading', { name: 'Section 22', level: 2 })).toHaveCount(1);
	const outline = page.getByRole('navigation', { name: 'Outline of the description' });
	// On a phone the outline opens under the description with Outline ▾; picking a heading closes it.
	if (phone) await page.getByRole('button', { name: 'Outline ▾' }).click();
	await expect(outline.getByRole('button')).toHaveCount(44);
	if (phone) await page.getByRole('button', { name: 'Outline ▾' }).click();
	const box = await description.boundingBox();
	const panel = await cardOf(description).boundingBox();
	expect(box && panel && box.x + box.width <= panel.x + panel.width + 0.5).toBe(true);
	// The console's loader shows for a second on every page; the picture waits for it to lift.
	await expect(page.locator('rc-load-overlay.on')).toHaveCount(0);
	await page.screenshot({ path: info.outputPath('pull-request-overview.png'), fullPage: true });
	if (phone) await page.getByRole('button', { name: 'Outline ▾' }).click();
	await outline.getByRole('button', { name: 'Section 20' }).click();
	if (phone) {
		await expect(outline).toBeHidden();
		await page.getByRole('button', { name: 'Outline ▾' }).click();
	}
	await expect(outline.getByRole('button', { name: 'Section 20' })).toHaveAttribute('aria-current', 'true');
	if (phone) await page.getByRole('button', { name: 'Outline ▾' }).click();
	// A failed check in the conversation opens its log on the Checks tab.
	await page.getByRole('button', { name: 'open its log' }).click();
	await expect(page).toHaveURL(/tab=checks/);
	await expect(page.getByText('Error: expect(locator).toBeVisible() failed')).toBeVisible();
	// The console's loader shows for a second on every page; the picture waits for it to lift.
	await expect(page.locator('rc-load-overlay.on')).toHaveCount(0);
	await page.screenshot({ path: info.outputPath('pull-request-checks.png'), fullPage: true });
	// Keys: 2 opens Commits; 4 opens Files changed, read from the console's own copy past GitHub's 3,000.
	await page.keyboard.press('2');
	await expect(page.getByText('1,339 commits, all from GitHub')).toBeVisible();
	await page.keyboard.press('4');
	await expect(page.getByText('4,105 files. GitHub lists a pull request’s first 3,000')).toBeVisible();
	const changed = page.getByLabel('Changed lines');
	await expect(changed.locator('[data-kind="add"]')).toHaveCount(3);
	await expect(changed.locator('[data-kind="del"]')).toHaveCount(1);
	// The console's loader shows for a second on every page; the picture waits for it to lift.
	await expect(page.locator('rc-load-overlay.on')).toHaveCount(0);
	await page.screenshot({ path: info.outputPath('pull-request-files.png'), fullPage: true });
	await page.keyboard.press('Escape');
	await expect(page).not.toHaveURL(/pr=7/);
});

test('Code: the repository’s home, a folder, a file with marked lines, Go to file, branches and search', async ({
	page,
}, info) => {
	const at = new Date().toISOString();
	const head = {
		sha: '10217986aaaabbbbcccc',
		headline: 'fix(gst): the API starts again, and the GSTR-2B and GSTR-3B pages',
		author: 'Moulik Patra',
		login: 'kaizer03',
		date: at,
		checks: 'passed',
	};
	const last = { sha: head.sha, headline: head.headline, date: at };
	const coverage = Array.from({ length: 40 }, (_, i) =>
		i === 34 ? 'const COVERAGE_FLOOR = 10;' : `// line ${i + 1} of scripts/coverage.mjs`,
	).join('\n');
	const ok = (data: unknown) => ({ state: 'ok', readAt: at, data });
	const branch = (name: string, over: Record<string, unknown> = {}) => ({
		name,
		isDefault: false,
		rule: false,
		sha: head.sha,
		date: at,
		author: 'Moulik Patra',
		login: 'kaizer03',
		behind: 0,
		ahead: 0,
		pull: null,
		checks: 'none',
		...over,
	});
	const answer = (url: URL): unknown => {
		const action = url.pathname.split('/github/code/')[1];
		const path = url.searchParams.get('path') ?? '';
		const ref = url.searchParams.get('ref') ?? 'main';
		if (action === 'repo')
			return ok({
				owner: 'Kaizer-Systems',
				name: 'saha-textile',
				url: 'https://github.com/Kaizer-Systems/saha-textile',
				visibility: 'public',
				description: null,
				homepage: null,
				topics: [],
				stars: 0,
				watchers: 0,
				forks: 0,
				defaultBranch: 'main',
				viewer: 'kaizer03',
				license: null,
				watching: 'none',
				starred: false,
				branches: 4,
				tags: 0,
				releases: { total: 0, latest: null },
				environments: [
					{ name: 'staging', deployedAt: null, state: null },
					{ name: 'production', deployedAt: null, state: null },
				],
				contributors: { total: 1, people: [{ login: 'kaizer03', contributions: 1700 }] },
				languages: [
					{ name: 'TypeScript', color: '#3178c6', share: 69.5 },
					{ name: 'JavaScript', color: '#f1e05a', share: 29.4 },
					{ name: 'CSS', color: '#563d7c', share: 1.1 },
				],
				community: [{ key: 'readme', label: 'README', path: 'README.md' }],
			});
		if (action === 'tree')
			return ok({
				ref,
				sha: head.sha,
				path,
				head,
				commits: path ? 120 : 1700,
				entries: path
					? [{ name: 'coverage.mjs', path: 'scripts/coverage.mjs', kind: 'file', last }]
					: [
							{ name: 'apps', path: 'apps', kind: 'dir', last },
							{ name: 'docs', path: 'docs', kind: 'dir', last },
							{ name: 'scripts', path: 'scripts', kind: 'dir', last },
							{ name: 'README.md', path: 'README.md', kind: 'file', last },
						],
				readme: path
					? null
					: {
							path: 'README.md',
							html: '<h1>Saha Textile</h1><p>Custom rebuild of sahatextile.com off WooCommerce, as a pnpm + Turborepo monorepo.</p>',
						},
			});
		if (action === 'refs')
			return ok({
				defaultBranch: 'main',
				branches: [
					{ name: 'main', rule: true },
					{ name: 'dev', rule: true },
					{ name: 'staging', rule: true },
					{ name: 'feat/combined-after-pr6', rule: false },
				],
				tags: [],
			});
		if (action === 'paths')
			return ok({
				ref,
				sha: head.sha,
				paths: ['README.md', 'scripts/coverage.mjs', 'apps/release-console/src/app/screens/coverage-file.ts'],
			});
		if (action === 'file')
			return ok({
				ref,
				sha: head.sha,
				path,
				size: coverage.length,
				kind: 'text',
				text: coverage,
				lines: 40,
				html: null,
				last: head,
			});
		if (action === 'branches')
			return ok({
				defaultBranch: 'main',
				viewer: 'kaizer03',
				rows: [
					branch('main', { isDefault: true, rule: true }),
					branch('feat/combined-after-pr6', { ahead: 1699, pull: { number: 7, state: 'open' } }),
					branch('dev', { rule: true, ahead: 316 }),
				],
			});
		if (action === 'search')
			return ok({
				total: 1,
				cut: false,
				files: [{ path: 'scripts/coverage.mjs', lines: [{ n: 35, text: 'const COVERAGE_FLOOR = 10;' }] }],
			});
		if (action === 'packages') return ok({ packages: [] });
		return { state: 'error', message: 'not stubbed' };
	};
	await page.route(/\/api\/projects\/.*\/github\/code\//, (route) => {
		const origin = route.request().headers()['origin'] ?? '*';
		const headers = {
			'access-control-allow-origin': origin,
			'access-control-allow-credentials': 'true',
			'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
			'access-control-allow-methods': 'GET, POST, OPTIONS',
		};
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		const body = answer(new URL(route.request().url()));
		return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(body) });
	});
	const noSideScroll = async () =>
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
	await unlock(page);
	const phone = isPhone(page);
	// A branch name on a pull request opens this page on that branch (brief 7Hu1SuB3A8qiJzeDwvFZLR, Q2 C).
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/code?tab=files&ref=feat%2Fcombined-after-pr6`);
	await expect(page.getByText('Kaizer-Systems / saha-textile')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Switch branches or tags: feat/combined-after-pr6' })).toBeVisible();
	// The folder's entries: a desktop's table rows, a phone's list rows.
	const files = page.getByLabel('Files', { exact: true });
	const entries = files.locator('tbody tr, [role="link"]');
	await expect(entries).toHaveCount(4);
	await expect(page.getByRole('heading', { name: 'Saha Textile', level: 1 })).toBeVisible();
	await expect(page.getByText('TypeScript 69.5%')).toBeVisible();
	await expect(page.locator('rc-load-overlay.on')).toHaveCount(0);
	await noSideScroll();
	await page.screenshot({ path: info.outputPath('code-home.png'), fullPage: true });
	// The switcher lists the branches, the one shown ticked.
	await page.getByRole('button', { name: 'Switch branches or tags: feat/combined-after-pr6' }).click();
	const switcher = page.getByRole('dialog', { name: 'Switch branches or tags' });
	await expect(switcher.getByRole('option', { name: /^main\b/ })).toBeVisible();
	await page.screenshot({ path: info.outputPath('code-switcher.png') });
	await page.keyboard.press('Escape');
	await expect(switcher).toBeHidden();
	// A folder, then a file in it; a line number marks the line in the address.
	// The name opens the entry; the middle column is its last commit's link, as on GitHub.
	const open = (name: RegExp) => {
		const row = entries.filter({ hasText: name });
		return (phone ? row : row.getByRole('cell').first()).click();
	};
	await open(/scripts/);
	await expect(page).toHaveURL(/path=scripts(&|$)/);
	// Up a level is GitHub's folder named "..", saying where it leads; every row lights up under the pointer.
	const up = files.locator('[title^="Up to"]');
	await expect(up).toHaveAttribute('title', 'Up to saha-textile');
	await expect(up.locator('i.ic')).toHaveCount(1);
	const lit = phone ? up : up.locator('td').first();
	const wash = () => lit.evaluate((el) => getComputedStyle(el).backgroundColor);
	const resting = await wash();
	await up.hover();
	await expect.poll(wash).not.toBe(resting);
	expect(await up.evaluate((el) => getComputedStyle(el).cursor)).toBe('pointer');
	await open(/coverage\.mjs/);
	await expect(page).toHaveURL(/path=scripts%2Fcoverage\.mjs/);
	await expect(page.getByText(/40 lines/)).toBeVisible();
	const code = page.getByRole('table', { name: 'Code' });
	await code.locator('[data-line="35"] > span').first().click();
	await expect(page).toHaveURL(/#L35$/);
	await expect(code.locator('[data-line].w')).toHaveCount(1);
	// On a phone the file tree folds away behind Files ▾.
	if (phone) await page.getByRole('button', { name: 'Files ▾' }).click();
	const tree = page.getByLabel('Files of this branch');
	// The file tree and the code hand the scroll over to the page at their end (owner, 26 Nov).
	for (const box of [phone ? tree : tree.locator('xpath=..'), code])
		expect(await box.evaluate((el) => getComputedStyle(el).overscrollBehaviorY)).toBe('auto');
	// The file tree tells folders from files by their icons, as the file list does.
	const treeIcons = tree.locator('i.ic');
	await expect(treeIcons.first()).toBeVisible();
	const drawn = await treeIcons.evaluateAll(
		(icons) => new Set(icons.map((icon) => (icon as HTMLElement).style.getPropertyValue('--i'))).size,
	);
	expect(drawn).toBe(2);
	// A hover name sits above the page, whole, under its button and inside the window (owner, 26 Nov).
	const copyPath = page.getByRole('button', { name: 'Copy the path' });
	await copyPath.hover();
	const tip = page.getByRole('tooltip');
	await expect(tip).toHaveText('Copy the path');
	const [named, under] = await Promise.all([tip.boundingBox(), copyPath.boundingBox()]);
	expect(named?.x ?? -1).toBeGreaterThanOrEqual(0);
	expect((named?.x ?? 0) + (named?.width ?? 0)).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
	expect(named?.y ?? 0).toBeGreaterThanOrEqual((under?.y ?? 0) + (under?.height ?? 0));
	await page.mouse.move(0, 0);
	await expect(tip).toBeHidden();
	await expect(page.locator('rc-load-overlay.on')).toHaveCount(0);
	await noSideScroll();
	await page.screenshot({ path: info.outputPath('code-file.png'), fullPage: true });
	// t opens Go to file; letters in order find a file anywhere in the branch.
	await page.keyboard.press('t');
	const finder = page.getByRole('dialog', { name: 'Go to file' });
	await finder.getByRole('searchbox', { name: 'Go to file' }).fill('covfile');
	await expect(finder.getByRole('option')).toHaveCount(1);
	await page.screenshot({ path: info.outputPath('code-finder.png') });
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/coverage-file\.ts/);
	// Branches: the default, its rules and the pull request of a branch.
	await page.getByRole('tab', { name: /Branches/ }).click();
	await expect(page).toHaveURL(/tab=branches/);
	// The overview lists a branch under both Your branches and Active branches, as GitHub's does; a phone's
	// row opens the branch's actions, its pull request among them.
	if (phone) {
		const rows = page.getByRole('link', { name: /^feat\/combined-after-pr6 / });
		await expect(rows).toHaveCount(2);
		// The name opens the branch's actions; the row's own button at its right opens the pull request.
		await rows.first().click({ position: { x: 12, y: 12 } });
		// The row shows the pull request's button too; this is the one in the branch's sheet.
		const pull = page.getByRole('dialog').getByRole('button', { name: '#7 open' });
		await expect(pull).toBeVisible();
		// Escape inside the sheet closes it.
		await pull.focus();
		await page.keyboard.press('Escape');
		await expect(pull).toBeHidden();
	} else await expect(page.getByRole('button', { name: '#7 open' })).toHaveCount(2);
	await expect(page.locator('rc-load-overlay.on')).toHaveCount(0);
	await noSideScroll();
	await page.screenshot({ path: info.outputPath('code-branches.png'), fullPage: true });
	// Search finds the line, which opens the file there.
	await page.getByRole('searchbox', { name: 'Search this repository' }).fill('COVERAGE_FLOOR');
	await page.getByRole('searchbox', { name: 'Search this repository' }).press('Enter');
	await expect(page).toHaveURL(/tab=search/);
	// The word is marked on its own in the matching line.
	await expect(
		page.getByRole('table', { name: 'Matches' }).getByText('COVERAGE_FLOOR', { exact: true }).first(),
	).toBeVisible();
	await page.screenshot({ path: info.outputPath('code-search.png'), fullPage: true });
});

/**
 * Sample answers for this Mac's figures on Fleet's pages (Servers Anywhere brief D2.2–D2.4): no Mac
 * helper runs in these tests. Setting names only, never a value.
 */
async function sampleFleet(page: Page): Promise<string[]> {
	const at = new Date().toISOString();
	const MIB = 1024 ** 2;
	const stat = (name: string, cpu: number, mem: number, limit: number) => ({
		name,
		cpuPercent: cpu,
		memoryBytes: mem * MIB,
		memoryLimitBytes: limit * MIB,
		netRxBytes: 0,
		netTxBytes: 0,
		blockReadBytes: 0,
		blockWriteBytes: 0,
		pids: 3,
	});
	const box = (name: string, image: string) => ({
		name,
		image,
		state: 'running',
		status: 'Up 3 hours (healthy)',
		ports: '',
		restarts: 0,
		startedAt: at,
		health: 'healthy',
		oomKilled: false,
	});
	const restarts: string[] = [];
	const answers: [string | RegExp, unknown][] = [
		[
			'**/api/local/docker',
			{
				at,
				reachable: true,
				version: '29.1',
				cpus: 4,
				memoryTotal: 8192 * MIB,
				containers: [
					box('saha-textile-edge', 'nginx:1.30'),
					box('saha-textile-api', 'api:local'),
					box('saha-textile-mongo', 'mongo:9.0.4'),
				],
				stats: [
					stat('saha-textile-edge', 1, 22, 128),
					stat('saha-textile-api', 46, 412, 768),
					stat('saha-textile-mongo', 18, 900, 8192),
				],
			},
		],
		[
			'**/api/local/mac',
			{
				at,
				cpu: { user: 10, sys: 5, idle: 85, used: 15 },
				memory: { total: 16384 * MIB, used: 9000 * MIB, compressed: 0, wired: 0 },
				swapUsed: 0,
				load: { one: 1.2, five: 1, fifteen: 1 },
				disk: { total: 500_000 * MIB, free: 200_000 * MIB, used: 300_000 * MIB },
				network: { rx: 0, tx: 0 },
				cpus: 10,
			},
		],
		['**/api/local/cores', { cores: [12, 30, 8, 5] }],
		['**/api/local/disk', { images: 9000 * MIB, containers: 0, volumes: 3000 * MIB, buildCache: 0 }],
		[
			'**/api/local/links',
			{
				links: [
					{ from: 'saha-textile-edge', to: 'saha-textile-api', port: 4000, connections: 3 },
					{ from: 'saha-textile-api', to: 'saha-textile-mongo', port: 27017, connections: 5 },
				],
			},
		],
		[
			/\/api\/local\/container\?/,
			{
				facts: {
					name: 'saha-textile-api',
					image: 'api:local',
					started: at,
					status: 'running',
					restarts: 0,
					oomKilled: false,
					health: 'healthy',
					ports: ['4000/tcp → not published'],
					networks: ['saha-textile_private 172.30.0.2'],
					mounts: ['bind /run/secrets/api.env (read only)'],
					envNames: ['MONGODB_HOST', 'REDIS_HOST', 'SHOP_ORIGIN', 'MEILISEARCH_HOST'],
					imageId: 'sha256:91f2c0d4aaaabbbbe7',
					finished: null,
					memoryLimit: 768 * MIB,
					cpuLimit: 2,
				},
				processes: [
					{
						pid: 1,
						cpu: 38,
						mem: 4,
						rssKb: 400_000,
						elapsed: '3:00:00',
						command: 'node',
						args: 'node dist/main.js',
					},
				],
			},
		],
		[
			'**/api/local/logs**',
			{ container: 'saha-textile-api', lines: [`${at} {"level":"warn","message":"slow query"}`] },
		],
	];
	for (const [url, body] of answers) await page.route(url, (route) => route.fulfill({ json: body }));
	await page.route('**/api/local/container/restart', async (route) => {
		restarts.push(String(route.request().postDataJSON()?.container));
		await route.fulfill({ json: { restarted: 'saha-textile-api' } });
	});
	return restarts;
}

test('Fleet: this Mac, its containers and one container open in turn; Restart asks the PIN; the Live map shows a box', async ({
	page,
}, info) => {
	const restarts = await sampleFleet(page);
	await unlock(page);
	const repo = `/p/browser-test-${info.project.name}/r/saha-textile`;
	await page.goto(`${repo}/fleet`);
	await expect(page.getByRole('heading', { name: /^Fleet/ })).toBeVisible();
	if (isPhone(page)) {
		// P1 → P3 → P4 → P5: the server card, the Containers card, a row; the row's Restart behind ←.
		await page.getByRole('link', { name: /this Mac/ }).click();
		await expect(page.getByRole('heading', { name: 'this Mac' })).toBeVisible();
		await page.getByRole('link', { name: /^Containers/ }).click();
		await expect(page.getByRole('heading', { name: 'Containers' })).toBeVisible();
		const api = page.getByRole('link', { name: /^Open api/ });
		await api.focus();
		await page.keyboard.press('ArrowLeft');
		await api
			.locator('xpath=..')
			.getByRole('button', { name: /Restart/ })
			.click();
	} else {
		// D2.1 → D2.3 → D2.4: the server card, then the API's row.
		await page.getByRole('link', { name: 'Open this Mac' }).click();
		await expect(page.getByRole('heading', { name: /^this Mac/ })).toBeVisible();
		// Each core named, or one line for them all when the bars are too narrow for names.
		await expect(page.getByText(/core 2 · 30%|4 cores · average 14% · busiest 30%/)).toBeVisible();
		await page.getByRole('row', { name: 'Open api' }).click();
		await expect(page.getByRole('heading', { name: /^api/ })).toBeVisible();
		await expect(valueOf(page, 'settings')).toHaveText('4 names · values never shown');
		await expect(page.getByText('node dist/main.js')).toBeVisible();
		await page.getByRole('button', { name: /Restart · device check/ }).click();
	}
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByText(/Requests to it fail for a few seconds/)).toBeVisible();
	await page.keyboard.type(PIN);
	await dialog.getByRole('button', { name: 'Restart' }).click();
	await expect(dialog).toHaveCount(0);
	expect(restarts).toEqual(['saha-textile-api']);
	await page.screenshot({ path: info.outputPath('fleet-container.png'), fullPage: true });

	await page.goto(`${repo}/livemap`);
	if (isPhone(page)) {
		// P2: the honeycomb; a tapped cell names its figures.
		await expect(page.getByRole('heading', { name: 'Map' })).toBeVisible();
		await page.getByRole('button', { name: /saha-textile-edge/ }).click();
		await expect(page.getByText(/CPU 0% · RAM 17%/)).toBeVisible();
	} else {
		// D2.2: the boxes and their lines; a box shows its vitals at the right.
		await expect(page.getByRole('heading', { name: /^Live map/ })).toBeVisible();
		await page.getByRole('button', { name: 'Show edge' }).click();
		await expect(valueOf(page, 'to api')).toHaveText('3 open');
	}
	await page.screenshot({ path: info.outputPath('fleet-map.png'), fullPage: true });
});

test('Live logs merges the streams; an alert is acknowledged; ⌘K restarts a container behind the PIN', async ({
	page,
}, info) => {
	const restarts = await sampleFleet(page);
	const at = new Date().toISOString();
	const disk = {
		id: 1,
		rule: 'disk',
		subject: 'start-up disk',
		level: 'amber',
		title: 'Start-up disk 88% full',
		detail: '100 GB free.',
		firedAt: at,
		resolvedAt: null,
		acknowledgedAt: null,
		snoozedUntil: null,
	};
	const acknowledged: string[] = [];
	await page.route('**/api/local/alerts', (route) =>
		route.fulfill({ json: { checkedAt: at, rules: [], firing: [disk], recent: [] } }),
	);
	await page.route('**/api/local/alerts/1/acknowledge', async (route) => {
		acknowledged.push(route.request().method());
		await route.fulfill({ json: { ...disk, acknowledgedAt: at } });
	});
	await unlock(page);
	const repo = `/p/browser-test-${info.project.name}/r/saha-textile`;

	// D2.5 / P6: the merged stream with its level counters.
	await page.goto(`${repo}/tail`);
	await expect(page.getByRole('heading', { name: isPhone(page) ? 'Logs' : /^Live logs/ })).toBeVisible();
	await expect(page.getByText('slow query').first()).toBeVisible();
	if (!isPhone(page)) await expect(page.getByRole('button', { name: /^WARN \d/ })).toBeVisible();

	// D2.6 / P8: the alert's page and Acknowledge.
	await page.goto(`${repo}/alerts?tab=firing`);
	if (isPhone(page)) await page.getByRole('button', { name: /Start-up disk 88% full/ }).click();
	await expect(page.getByText(/raised · 100 GB free\./)).toBeVisible();
	await page.getByRole('button', { name: 'Acknowledge' }).click();
	await expect.poll(() => acknowledged).toEqual(['POST']);
	await page.screenshot({ path: info.outputPath('fleet-alert.png'), fullPage: true });

	// D2.7: ⌘K's actions (a desktop's keyboard).
	if (!isPhone(page)) {
		await page.goto(`${repo}/fleet`);
		await expect(page.getByRole('heading', { name: /^Fleet/ })).toBeVisible();
		await page.keyboard.press('ControlOrMeta+k');
		await page.getByRole('searchbox', { name: 'Search' }).fill('rest');
		await expect(page.getByRole('option', { name: /Restart api on this Mac/ })).toBeVisible();
		await page.getByRole('option', { name: /Restart api on this Mac/ }).click();
		const dialog = page.getByRole('dialog');
		await expect(dialog.getByText(/Requests to it fail for a few seconds/)).toBeVisible();
		await page.keyboard.type(PIN);
		await dialog.getByRole('button', { name: 'Restart' }).click();
		await expect.poll(() => restarts).toEqual(['saha-textile-api']);
	}
});

test('Restart on a server: the device check starts the Deploy workflow’s restart; “Waiting for you”, then a second check approves it', async ({
	page,
}, info) => {
	const at = new Date().toISOString();
	const worker = {
		name: 'saha-textile-worker-1',
		service: 'worker',
		image: 'ghcr.io/example/api',
		digest: 'sha256:a',
		state: 'running',
		health: 'healthy',
		restarts: 0,
		startedAt: at,
		release: null,
		oomKilled: false,
		cpu: 1,
		mem: 100_000_000,
		memLimit: null,
		netRx: 0,
		netTx: 0,
		blkRead: 0,
		blkWrite: 0,
	};
	const host = { cores: [10], cpu: 10, memTotal: 4e9, memUsed: 1e9, diskTotal: 8e10, diskUsed: 2e10 };
	const frame = {
		v: 1,
		server: 'app-1',
		environment: 'staging',
		at,
		seq: 1,
		host: { ...host, netRx: 0, netTx: 0, load1: 0.1, uptimeS: 3600 },
		containers: [worker],
		links: [],
	};
	// The agents' live stream stays shut (this test's API has none): the console then reads them every 2 s instead.
	await page.route('**/api/agents/stream**', (route) => route.abort());
	await answerWith(page, '**/api/agents?**', {
		everyMs: 30_000,
		agents: [{ environment: 'staging', server: 'app-1', enrolledAt: at, lastAt: at, silent: false, frame }],
	});
	await answerWith(page, '**/api/local/alerts', {
		checkedAt: at,
		rules: [],
		firing: [
			{
				id: 7,
				rule: 'container-memory',
				subject: 'staging/app-1/saha-textile-worker-1',
				level: 'amber',
				title: 'Memory near limit',
				detail: '91% of its limit.',
				firedAt: at,
				resolvedAt: null,
				acknowledgedAt: null,
				snoozedUntil: null,
			},
		],
		recent: [],
	});
	// The console API's restart routes: the start, the run (waiting for you until approved), the approval.
	const asked: string[] = [];
	await page.route('**/server-restart/staging**', (route) => {
		const request = route.request();
		const headers = {
			'access-control-allow-origin': request.headers()['origin'] ?? '*',
			'access-control-allow-credentials': 'true',
			'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
			'access-control-allow-methods': 'GET, POST, OPTIONS',
		};
		if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		const body = (request.postDataJSON() ?? {}) as {
			server?: string;
			part?: string;
			runId?: number;
			request?: string;
		};
		let answer: unknown;
		if (request.method() === 'POST' && request.url().includes('/review')) {
			// The approval names the restart the check showed (review R1 #9).
			asked.push(`approve run ${body.runId}: ${body.part} on ${body.server} · ${body.request}`);
			answer = { ok: true };
		} else if (request.method() === 'POST') {
			asked.push(`restart ${body.part} on ${body.server}`);
			answer = { request: '0123456789ab' };
		} else {
			// The run is found by the restart's own request id (review R1 #2).
			if (new URL(request.url()).searchParams.get('request') !== '0123456789ab')
				return route.fulfill({ status: 400, headers });
			const approved = asked.some((a) => a.startsWith('approve'));
			answer = {
				run: {
					id: 9,
					url: 'https://github.com/o/r/actions/runs/9',
					status: approved ? 'completed' : 'waiting',
					conclusion: approved ? 'success' : null,
					createdAt: at,
					waiting: approved ? [] : [41],
					job: null,
					failure: null,
				},
			};
		}
		return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(answer) });
	});
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/fleet`);
	await pickEnvironment(page, 'Staging');
	if (isPhone(page)) {
		// P8: the alert's container, restarted on its server (Watch opens Alerts).
		await page.getByRole('tablist', { name: 'App sections' }).getByRole('tab', { name: /Watch/ }).click();
		await page.getByText('Memory near limit').first().click();
		await page.getByRole('button', { name: '↻ Restart worker-1 · PIN' }).click();
	} else {
		// D2.7: ⌘K names the server.
		await page.keyboard.press('ControlOrMeta+k');
		await page.getByRole('searchbox', { name: 'Search' }).fill('rest');
		await page.getByRole('option', { name: /Restart worker-1 on app-1/ }).click();
	}
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByText(/Requests to it fail for a few seconds/)).toBeVisible();
	await page.keyboard.type(PIN);
	await dialog.getByRole('button', { name: 'Restart' }).click();
	// Staging's GitHub environment waits for its reviewer: P9's words, and a second check approves it.
	await expect(dialog.getByText('Waiting for you')).toBeVisible();
	await expect(dialog.getByText('APPROVAL')).toBeVisible();
	await expect(dialog.getByText('staging · worker-1 on app-1')).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Approve' })).toBeDisabled();
	await page.screenshot({ path: info.outputPath('restart-on-server-waiting.png') });
	await page.keyboard.type(PIN);
	await dialog.getByRole('button', { name: 'Approve' }).click();
	await expect
		.poll(() => asked)
		.toEqual(['restart worker-1 on app-1', 'approve run 9: worker-1 on app-1 · 0123456789ab']);
	await expect(page.getByRole('dialog')).toHaveCount(0);
});

/**
 * Run › Layout's answers (layouts brief D1–D5, P1–P2): the brief's four servers, search moving from db-1 to the new
 * db-2, one warning; a save sends the layout with its acceptance. No GitHub, helper or server is reached.
 */
async function sampleLayout(
	page: Page,
	db2Droplet = true,
	edit: (view: Record<string, unknown>) => void = () => undefined,
): Promise<unknown[]> {
	const server = (name: string, parts: string[], more: Record<string, unknown> = {}) => ({
		name,
		region: 'blr1',
		size: name === 'db-2' ? 's-1vcpu-1gb' : 's-2vcpu-4gb',
		volume: null,
		parts,
		edge: false,
		link: true,
		leaving: false,
		forwards: [],
		services: [],
		outbound: [],
		inbound: [],
		aliases: {},
		certificate: [],
		secrets: [],
		images: [],
		env: {},
		dataVolume: null,
		...more,
	});
	const file = (servers: Record<string, string[]>) => ({
		version: 1,
		environment: 'production',
		servers: Object.fromEntries(
			Object.entries(servers).map(([n, parts]) => [
				n,
				{ region: 'blr1', size: n === 'db-2' ? 's-1vcpu-1gb' : 's-2vcpu-4gb', parts },
			]),
		),
		copies: { api: 2, shop: 2 },
		accepted: [],
	});
	const live = file({ 'web-1': ['shop', 'admin'], 'app-1': ['api', 'worker'], 'db-1': ['mongo', 'redis', 'search'] });
	const layout = file({
		'web-1': ['shop', 'admin'],
		'app-1': ['api', 'worker'],
		'db-1': ['mongo', 'redis'],
		'db-2': ['search'],
	});
	const warning = 'db-2 has 1 GB; its parts used 1.1 GB at peak last week.';
	const plan = {
		environment: 'production',
		source: 'file',
		committed: layout,
		layout,
		problems: [],
		previous: live,
		plan: {
			environment: 'production',
			source: 'file',
			multi: true,
			servers: [
				server('web-1', ['shop', 'admin'], {
					edge: true,
					outbound: [{ part: 'api', server: 'app-1', port: 4000, names: [] }],
				}),
				server('app-1', ['api', 'worker'], {
					edge: true,
					outbound: [{ part: 'search', server: 'db-2', port: 7700, names: [] }],
				}),
				server('db-1', ['mongo', 'redis']),
				server('db-2', ['search'], { inbound: [{ part: 'search', port: 7700, from: ['app-1'] }] }),
			],
			waves: [],
			changes: [],
			dns: [],
			findings: [
				{
					check: 'server-memory',
					level: 'warn',
					wording: warning,
					why: 'Containers may be stopped for running out of memory.',
					accepted: null,
				},
			],
			notes: [],
			verdict: 'stop',
			searchKeyUid: null,
			moving: null,
		},
		firewall: [
			{ server: 'db-2', name: 'n', tag: 't', inbound: [{ port: 7700, from: { servers: ['app-1'], tags: [] } }] },
		],
		text: 'version: 1\n',
	};
	const view = {
		environment: 'production',
		label: 'Production',
		target: 'production',
		branch: 'main',
		live: { release: 'production-20261202-091200-4b1c9e2a', at: '2026-12-02T09:12:00Z' },
		plan,
		servers: [
			{ name: 'web-1', droplet: true, privateIp: '10.0.0.11', cpu: 22, ram: 41, diskFreeGb: 40, running: [] },
			{
				name: 'db-2',
				droplet: db2Droplet,
				privateIp: '10.0.0.22',
				cpu: null,
				ram: null,
				diskFreeGb: 18,
				running: [],
			},
		],
		dataGb: { search: 1.1 },
		versions: { search: 'meilisearch v1.16.0' },
		moves: [],
		kept: [],
		scheduled: [],
		quiet: null,
	};
	edit(view);
	const saved: unknown[] = [];
	await page.route('**/api/projects/*/repos/*/layout/production', (route) =>
		route.fulfill({ json: { state: 'ok', readAt: new Date().toISOString(), data: view } }),
	);
	await page.route('**/api/projects/*/repos/*/layout/production/save', async (route) => {
		saved.push(route.request().postDataJSON());
		await route.fulfill({
			json: { message: 'Pull request #42 opened into main', url: 'https://github.com/o/r/pull/42' },
		});
	});
	return saved;
}

/** A server's agent frame for the round-7 pieces (its system and Docker's version, a data part). */
function round7Frame(server: string, environment: string, at: string) {
	const box = (service: string) => ({
		name: `saha-textile-${service}`,
		service,
		image: `ghcr.io/example/${service}`,
		digest: 'sha256:a',
		state: 'running',
		health: 'healthy',
		restarts: 0,
		startedAt: at,
		release: null,
		oomKilled: false,
		cpu: 2,
		mem: 100_000_000,
		memLimit: null,
		netRx: 0,
		netTx: 0,
		blkRead: 0,
		blkWrite: 0,
	});
	return {
		v: 1,
		server,
		environment,
		at,
		seq: 1,
		host: {
			cores: [10, 20],
			cpu: 15,
			memTotal: 4e9,
			memUsed: 1.9e9,
			diskTotal: 8e10,
			diskUsed: 2e10,
			netRx: 0,
			netTx: 0,
			load1: 0.1,
			uptimeS: 3 * 86_400,
			os: 'Ubuntu 24.04',
			docker: '29.1.2',
		},
		containers: environment === 'tools' ? [box('release-console'), box('portal')] : [box('search')],
		links: [],
	};
}

test('Round 7: Fleet keeps an accepted warning in sight, Watch mode, Tools in the switch, and RECONNECTING', async ({
	page,
}, info) => {
	const at = new Date().toISOString();
	// The saved layout accepts db-2's memory warning in writing (part B).
	await sampleLayout(page, true, (view) => {
		const findings = (view['plan'] as { plan: { findings: { wording: string; accepted: unknown }[] } }).plan
			.findings;
		const f = findings[0] as { wording: string; accepted: unknown };
		f.accepted = {
			check: 'server-memory',
			by: 'owner',
			date: '2026-12-07',
			reason: 'Search on its own small server for two days.',
			warning: f.wording,
		};
	});
	// The agents' live stream stays shut (this test's API has none): the console reads them every 2 s instead.
	await page.route('**/api/agents/stream**', (route) => route.abort());
	const agent = (environment: string, server: string) => ({
		environment,
		server,
		enrolledAt: at,
		lastAt: at,
		silent: false,
		frame: round7Frame(server, environment, at),
	});
	await answerWith(page, '**/api/agents?environment=production', {
		everyMs: 2000,
		agents: [agent('production', 'db-2')],
	});
	await answerWith(page, '**/api/agents?environment=tools', {
		everyMs: 2000,
		agents: [agent('tools', 'saha-textile-tools')],
	});
	// A browser that grants the screen wake lock (a headless page is never visible, so Chrome refuses one).
	await page.addInitScript(() =>
		Object.defineProperty(navigator, 'wakeLock', {
			configurable: true,
			value: { request: async () => ({ release: async () => undefined, addEventListener: () => undefined }) },
		}),
	);
	await unlock(page);
	const repo = `/p/browser-test-${info.project.name}/r/saha-textile`;
	await page.goto(`${repo}/fleet`);
	await expect(page.getByRole('heading', { name: /^Fleet/ })).toBeVisible();
	await pickEnvironment(page, isPhone(page) ? 'Prod' : 'Production');
	// B-D2, B-P1: the server card's amber pill; its hover says which warning and when.
	const pill = page.getByText('ACCEPTED WARNING', { exact: true }).first();
	await expect(pill).toBeVisible();
	await expect(pill).toHaveAttribute(
		'title',
		'db-2 has 1 GB; its parts used 1.1 GB at peak last week · accepted 7 Dec',
	);
	if (isPhone(page)) await expect(page.getByText('1 accepted', { exact: true })).toBeVisible();
	else await expect(page.getByText('1 accepted warning')).toBeVisible();
	// D-P2, D-D1: Watch mode, on this screen only.
	const watch = page.getByRole('switch', { name: /Watch mode/ });
	await expect(watch).toHaveText(/Watch mode · off/);
	await watch.click();
	await expect(watch).toHaveText(/Watch mode · on/);
	await expect(watch).toHaveAttribute('aria-checked', 'true');
	// Q11-A1, Q11-A2: Tools, after Production, once its agent is linked.
	await pickEnvironment(page, 'Tools');
	if (!isPhone(page)) await expect(page.getByRole('heading', { name: /Tools · saha-textile-tools/ })).toBeVisible();
	await expect(page.getByText('saha-textile-tools').first()).toBeVisible();
	await page.screenshot({ path: info.outputPath('fleet-tools.png'), fullPage: true });
	// D-P1, D-D1: the console stops answering: RECONNECTING, the time last seen, the figures held.
	const silence = (route: Route) => route.abort();
	await page.route('**/api/**', silence);
	await expect(page.getByText(/^\s*RECONNECTING/)).toBeVisible({ timeout: 25_000 });
	await expect(
		page.getByText(
			isPhone(page)
				? /Reconnecting · last seen \d\d:\d\d:\d\d · figures held, not stored/
				: /The console stopped answering at \d\d:\d\d:\d\d\./,
		),
	).toBeVisible();
	await page.screenshot({ path: info.outputPath('fleet-reconnecting.png'), fullPage: true });
	// It answers again: LIVE on its first answer.
	await page.unroute('**/api/**', silence);
	await expect(page.getByText(/^\s*RECONNECTING/)).toHaveCount(0, { timeout: 45_000 });
	// Review R7 L5: Cloudflare Access answers instead of the console (its sign-in ended): say so and offer Reload.
	await page.route('**/api/**', silence);
	const accessRefuses = (route: Route) =>
		route.fulfill({
			status: 403,
			headers: { 'access-control-allow-origin': route.request().headers()['origin'] ?? '*' },
		});
	await page.route('**/api/lock/status', accessRefuses);
	await expect(page.getByText(/^\s*SIGN IN AGAIN/)).toBeVisible({ timeout: 25_000 });
	await expect(page.getByRole('button', { name: 'Reload to sign in again' })).toBeVisible();
	await page.unroute('**/api/lock/status', accessRefuses);
	await page.unroute('**/api/**', silence);
	await expect(page.getByText(/^\s*SIGN IN AGAIN/)).toHaveCount(0, { timeout: 45_000 });
	if (isPhone(page)) return;
	// B-D3: the Live map's box takes the amber outline and its pill; the pill opens the warning and Open Layout.
	await page.goto(`${repo}/livemap`);
	await pickEnvironment(page, 'Production');
	await page.getByRole('button', { name: 'Show the accepted warning on DATA · DB-2' }).click();
	await expect(valueOf(page, 'reason')).toHaveText('Search on its own small server for two days.');
	await expect(valueOf(page, 'accepted')).toHaveText('7 Dec, in writing');
	await page.getByRole('button', { name: 'Open Layout' }).click();
	await expect(page).toHaveURL(/\/layout$/);
});

test('Round 7: an alert says on each device what happened there (Told)', async ({ page }, info) => {
	const at = new Date().toISOString();
	const told = (device: string, sentAt: string | null, more: Record<string, unknown> = {}) => ({
		device,
		sentAt,
		clearedAt: null,
		acknowledgedAt: null,
		method: null,
		held: null,
		...more,
	});
	await answerWith(page, '**/api/local/alerts', {
		checkedAt: at,
		rules: [],
		firing: [
			{
				id: 25,
				rule: 'disk',
				subject: 'start-up disk',
				level: 'amber',
				title: 'Start-up disk 89% full',
				detail: '101.1 GB free of 926.4 GB.',
				firedAt: at,
				resolvedAt: null,
				acknowledgedAt: null,
				snoozedUntil: null,
				deliveries: [
					told('iPhone 16 Pro', at),
					told('Windows PC', null, { held: 'critical-only' }),
					told('Ubuntu desktop', null, { held: 'quiet-hours' }),
				],
			},
		],
		recent: [],
	});
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/alerts?alert=25`);
	await expect(page.getByText(/pushed to iPhone 16 Pro · 1 device told/)).toBeVisible();
	await expect(page.getByText('Told', { exact: true })).toBeVisible();
	if (isPhone(page)) {
		await expect(page.getByText('critical only, not sent')).toBeVisible();
		await expect(page.getByText('quiet hours, waits')).toBeVisible();
	} else {
		await expect(page.getByText('iPhone 16 Pro · shown')).toBeVisible();
		await expect(page.getByText('Windows PC · critical only, not sent')).toBeVisible();
		await expect(page.getByText('Ubuntu desktop · quiet hours, waits')).toBeVisible();
	}
	await page.screenshot({ path: info.outputPath('alert-told.png'), fullPage: true });
});

test('Run › Layout: the servers and their parts, a warning accepted in writing, Move… and the plan', async ({
	page,
}, info) => {
	const saved = await sampleLayout(page);
	await unlock(page);
	const repo = `/p/browser-test-${info.project.name}/r/saha-textile`;
	await page.goto(`${repo}/layout`);
	await pickEnvironment(page, 'Production');
	if (isPhone(page)) {
		// P1: each server a list; a data part opens Move search to… (P2), an app part Move to….
		await expect(page.getByText('1 warning: db-2 has 1 GB')).toBeVisible();
		await expect(page.getByText('tap · Move to…').first()).toBeVisible();
		await page.locator('.plist .li', { hasText: 'search → db-2' }).click();
		await expect(page.getByRole('dialog', { name: 'Move search to…' })).toBeVisible();
		await expect(page.getByText(/Tue|no traffic figures from last week yet/).first()).toBeVisible();
		await page.getByRole('button', { name: 'Cancel' }).click();
		await page
			.locator('.plist .li', { hasText: /^\s*admin/ })
			.first()
			.click();
		await expect(page.getByRole('dialog', { name: 'Move admin to…' })).toBeVisible();
		await page.getByRole('button', { name: 'Cancel' }).click();
		await page.getByRole('button', { name: 'Save layout · device check' }).click();
	} else {
		// D1: the figures, the warning, the cards with their parts; Move a part… (D5) offers db-2 with its checks.
		await expect(figure(page, 'Servers')).toContainText('3 live · 1 new');
		await expect(page.getByText('search → db-2').first()).toBeVisible();
		await expect(page.getByText('New: its first part arrives with this release.')).toBeVisible();
		await page.getByRole('button', { name: /Move a part/ }).click();
		const move = page.getByRole('dialog', { name: 'Move a part · db-1' });
		await expect(move.getByText('checks pass')).toBeVisible();
		await expect(move.getByText('18 GB free · blr1 · meilisearch v1.16.0')).toBeVisible();
		await move.getByRole('button', { name: 'Cancel' }).click();
		await page.getByRole('button', { name: 'Accept…' }).click();
	}
	// D4: the reason, the tick and the PIN; the save carries the acceptance in the warning's exact words.
	const sheet = page.getByRole('dialog', { name: 'Save layout · Production · 1 warning' });
	await expect(sheet.getByText('db-2 has 1 GB; its parts used 1.1 GB at peak last week.')).toBeVisible();
	await sheet
		.getByLabel('Why are you doing this? (kept with the release)')
		.fill('Search on its own small server for two days.');
	await sheet.getByRole('button', { name: /I understand search may be stopped for memory/ }).click();
	await sheet.getByRole('textbox', { name: 'PIN digit 1 of 6' }).click();
	await page.keyboard.type(PIN);
	await sheet.getByRole('button', { name: 'Accept and save · PIN' }).click();
	await expect(page.getByText('Pull request #42 opened into main')).toBeVisible();
	expect(saved).toEqual([
		expect.objectContaining({
			pin: PIN,
			layout: expect.objectContaining({
				accepted: [
					expect.objectContaining({
						check: 'server-memory',
						by: 'owner',
						reason: 'Search on its own small server for two days.',
						warning: 'db-2 has 1 GB; its parts used 1.1 GB at peak last week.',
					}),
				],
			}),
		}),
	]);
	await page.screenshot({ path: info.outputPath('layout-servers.png'), fullPage: true });
	// D2, D3: the links between servers and each server's Cloud Firewall.
	await page.getByRole('tab', { name: 'Plan', exact: true }).click();
	await expect(page.getByText('Firewall db-2: 7700 open to app-1 only.')).toBeVisible();
	await page.getByRole('tab', { name: 'Firewall', exact: true }).click();
	await expect(page.getByText(/SSH stays closed/)).toBeVisible();
	await expect(cellWith(page, 'db-2')).toBeVisible();
});

test('Run › Layout’s Create this server opens Create droplet set for that server; its Creating ends without First deploy', async ({
	page,
}, info) => {
	// Layout-server brief (approved 7 Dec): db-2 is in the branch's layout with no droplet yet. No GitHub,
	// DigitalOcean or Cloudflare is reached: the layouts, the catalog and the job are this test's own.
	const base = `browser-test-${info.project.name}`;
	await sampleLayout(page, false);
	await page.route(/\/layout\/(?!production)[^/?]+$/, (route) =>
		route.fulfill({ json: { state: 'error', message: 'No layout in this test.' } }),
	);
	const cors = (origin: string) => ({
		'access-control-allow-origin': origin,
		'access-control-allow-credentials': 'true',
		'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
	});
	await page.route('**/cloud/*/catalog', (route) =>
		route.fulfill({
			status: 200,
			contentType: 'application/json',
			headers: cors(route.request().headers()['origin'] ?? '*'),
			body: JSON.stringify({ state: 'ok', readAt: new Date().toISOString(), data: sampleCatalog }),
		}),
	);
	const at = new Date().toISOString();
	const job = {
		id: 'job-layout',
		kind: 'create',
		environment: 'production',
		name: `${base}-production-db-2`,
		state: 'done',
		startedAt: at,
		finishedAt: at,
		steps: [
			{
				key: 'private-ip',
				label: 'PRIVATE_IP saved in Infisical /servers',
				detail: 'sample',
				state: 'done',
				ms: 5,
			},
		],
		dropletId: 61,
		ipv4: '203.0.113.30',
		ipv6: null,
		privateIp: '10.104.0.7',
		sshHost: null,
		monthly: 6,
		hourly: 0.009,
		error: null,
		left: [
			{
				text: "Run the layout's deploy on Ship › Live: db-2's parts, its Cloud Firewall and its public names come with it.",
				blocking: false,
			},
		],
		layoutServer: 'db-2',
	};
	await page.route('**/droplet-jobs/job-layout', (route) =>
		route.request().method() === 'OPTIONS'
			? route.fulfill({ status: 204, headers: cors(route.request().headers()['origin'] ?? '*') })
			: route.fulfill({
					status: 200,
					contentType: 'application/json',
					headers: cors(route.request().headers()['origin'] ?? '*'),
					body: JSON.stringify(job),
				}),
	);
	await unlock(page);
	await page.goto(`/p/${base}/r/saha-textile/layout`);
	await pickEnvironment(page, 'Production');
	if (isPhone(page)) await page.locator('.plist .li', { hasText: 'Create this server' }).click();
	else await page.getByRole('button', { name: 'Create this server' }).click();
	await expect(
		page.getByText("New droplet for db-2, a server of production's layout (main) with no droplet yet"),
	).toBeVisible();
	await expect(page.getByRole('radio', { name: 'layout · production · db-2' })).toHaveAttribute(
		'aria-checked',
		'true',
	);
	await expect(page).not.toHaveURL(/layout=/);
	if (isPhone(page)) await expect(page.locator('.pcard').filter({ hasText: 'Next ›' })).toContainText('db-2 · BLR1');
	else {
		await expect(page.getByText('layout plan · db-2')).toBeVisible();
		await expect(page.getByLabel('Droplet name')).toHaveValue(`${base}-production-db-2`);
	}
	// LS3 A: the job stops when PRIVATE_IP is saved; Left for you names the layout's deploy, with no First deploy.
	await page.goto(`/p/${base}/r/saha-textile/droplets?tab=creating&job=job-layout`);
	await expect(page.getByText(`${base}-production-db-2 is ready`)).toBeVisible();
	await expect(page.getByText("Run the layout's deploy on Ship › Live")).toBeVisible();
	await expect(page.getByRole('button', { name: 'First deploy ›' })).toHaveCount(0);
});

/** Round 7 (B-D1, C-D1, C-D2, C-P1): Run › Layout's move in its 30-minute watch, as its answer gives it. */
function inWatch(worse: string | null) {
	return (view: Record<string, unknown>) => {
		const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
		const keys = ['check', 'backup', 'copy', 'verify', 'switch', 'watch', 'keep'];
		const line = (key: string, name: string, since: string, before: string, verdict: string) => ({
			key,
			name,
			since,
			before,
			verdict,
		});
		view['moves'] = [
			{
				id: 77,
				url: 'https://github.com/o/r/actions/runs/77',
				action: 'move',
				part: 'search',
				status: 'in_progress',
				conclusion: null,
				createdAt: at(20),
				waiting: false,
				from: 'db-1',
				to: 'db-2',
				steps: keys.map((key, i) => ({
					key,
					state: i < 5 ? 'done' : i === 5 ? (worse ? 'failed' : 'now') : 'todo',
					words: '',
					at: i <= 5 ? at(17 - i) : null,
				})),
				failure: null,
				putBack: worse ? { state: 'now', at: at(0.3) } : null,
			},
		];
		view['shop'] = { shop: true, checkout: true };
		view['watch'] = {
			runId: 77,
			since: at(12),
			done: 12,
			left: 18,
			lines: [
				line('errors', 'Errors (5xx)', '0.04%', '0.05%', 'same'),
				line('slow', 'Slow queries (over 100 ms)', '2', '3 per half hour', 'same'),
				line(
					'failures',
					'Job failures',
					worse ? '7 of 88' : '0 of 96',
					'1 of 210 per half hour',
					worse ? 'worse' : 'same',
				),
				line('waiting', 'Jobs waiting', worse ? '41' : '3', '4 on average', worse ? 'higher' : 'same'),
			],
			readAt: new Date().toISOString(),
			worse,
			putBackAt: worse ? at(0.3) : null,
		};
	};
}

test('Run › Layout, round 7: an accepted warning in sight, the move’s watch with Undo move, and a worse one put back', async ({
	page,
}, info) => {
	const repo = `/p/browser-test-${info.project.name}/r/saha-textile`;
	// B-D1: the warning accepted in writing keeps its server amber, with its chip and its line.
	await sampleLayout(page, true, (view) => {
		const plan = view['plan'] as { plan: { findings: Record<string, unknown>[] } };
		const finding = plan.plan.findings[0] as Record<string, unknown>;
		finding['accepted'] = {
			check: 'server-memory',
			by: 'owner',
			date: '2026-12-07',
			reason: 'Search on its own small server for two days.',
			warning: finding['wording'],
		};
	});
	await unlock(page);
	await page.goto(`${repo}/layout`);
	await pickEnvironment(page, 'Production');
	if (!isPhone(page)) {
		await expect(figure(page, 'Checks')).toContainText('1 accepted in writing');
		const chip = page.locator('.card.hot .ch .chipg.a', { hasText: 'accepted warning' });
		await expect(chip).toHaveAttribute(
			'title',
			'db-2 has 1 GB; its parts used 1.1 GB at peak last week · accepted 7 Dec',
		);
		await expect(
			page.getByText(
				'Accepted in writing on 7 Dec: db-2 has 1 GB; its parts used 1.1 GB at peak last week. Reason: “Search on its own small server for two days.” It ends on its own once its parts fit its memory.',
			),
		).toBeVisible();
		await expect(page.getByRole('button', { name: 'Accept…' })).toHaveCount(0);
	}

	// C-D1, C-P1: step 6 watching, the four lines against the hour before, Undo move · PIN at hand.
	await page.unrouteAll({ behavior: 'ignoreErrors' });
	await sampleLayout(page, true, inWatch(null));
	const undone: unknown[] = [];
	await page.route('**/api/projects/*/repos/*/layout/production/undo', async (route) => {
		undone.push(route.request().postDataJSON());
		await route.fulfill({ json: { message: 'Putting search back on db-1', url: null } });
	});
	await page.reload();
	// On the phone a move under way takes the whole top (P3), so the switch goes once Production is picked.
	if (isPhone(page))
		await page
			.getByRole('tablist', { name: 'Environment' })
			.getByRole('tab', { name: 'Production', exact: true })
			.click();
	else await pickEnvironment(page, 'Production');
	if (isPhone(page)) {
		await expect(page.getByText('Since the switch, against the hour before')).toBeVisible();
		await expect(page.locator('.plist .li', { hasText: 'Job failures' })).toContainText(
			'0 of 96 · before 1 of 210 per half hour',
		);
		await expect(page.locator('.plist .li', { hasText: /Watch/ })).toContainText(/30 minutes · 1\d done, 1\d left/);
		await expect(
			page.getByText('Clearly worse on any line, and the console puts search back on its own.'),
		).toBeVisible();
	} else {
		await expect(page.getByText(/watching · 1\d min left/)).toBeVisible();
		await expect(page.getByText('step 6 of 7')).toBeVisible();
		await expect(page.locator('table.tb tr', { hasText: 'Errors (5xx)' })).toContainText('0.04%0.05%same');
		await expect(page.getByText('Shop up · checkout up · background jobs running')).toBeVisible();
	}
	await page.getByRole('button', { name: 'Undo move · PIN' }).click();
	const undo = page.getByRole('dialog', { name: 'Undo move · search' });
	await expect(undo.getByText(/Stops the move during its watch: search goes back on db-1/)).toBeVisible();
	await undo.getByRole('textbox', { name: 'PIN digit 1 of 6' }).click();
	await page.keyboard.type(PIN);
	await undo.getByRole('button', { name: 'Undo move · PIN' }).click();
	await expect(page.getByText('Putting search back on db-1')).toBeVisible();
	expect(undone).toEqual([{ pin: PIN, part: 'search' }]);
	await page.screenshot({ path: info.outputPath('layout-watch.png'), fullPage: true });

	// C-D2: worse — putting it back on its own, no Undo.
	await page.unrouteAll({ behavior: 'ignoreErrors' });
	await sampleLayout(page, true, inWatch('job failures up'));
	await page.reload();
	// On the phone a move under way takes the whole top (P3), so the switch goes once Production is picked.
	if (isPhone(page))
		await page
			.getByRole('tablist', { name: 'Environment' })
			.getByRole('tab', { name: 'Production', exact: true })
			.click();
	else await pickEnvironment(page, 'Production');
	if (isPhone(page)) {
		await expect(page.locator('.plist .li', { hasText: /Watch/ })).toContainText(
			'job failures up · putting it back',
		);
		await expect(
			page.getByText('The watch found job failures up: the console puts search back on its own.'),
		).toBeVisible();
	} else {
		await expect(page.getByText('putting it back', { exact: true })).toBeVisible();
		await expect(page.getByText('Watch 30 minutes: job failures up · putting it back')).toBeVisible();
		await expect(page.getByText('Shop up · checkout up · search goes back to db-1')).toBeVisible();
	}
	await expect(page.getByRole('button', { name: 'Undo move · PIN' })).toHaveCount(0);
});

test('Run › Layout on the console’s server: saving a new server is On the Mac only (E-D3)', async ({ page }, info) => {
	await sampleLayout(page);
	await page.route('**/api/console/mode', (route) =>
		route.fulfill({
			json: {
				mode: 'server',
				helper: false,
				infisical: false,
				infisicalWrites: false,
				access: true,
				fleetFromServer: false,
			},
		}),
	);
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/layout`);
	await pickEnvironment(page, 'Production');
	await expect(page.getByText(/db-2 is new\. Its SSH keys and its four names in Infisical/)).toBeVisible();
	await expect(page.getByRole('button', { name: 'Save layout · device check' })).toBeDisabled();
	await expect(page.getByText('On the Mac only', { exact: true })).toBeVisible();
});

test('Console settings › Where the console runs: hand the data over, save the copy, bring it in again', async ({
	page,
}, info) => {
	await unlock(page);
	await page.goto('/console/settings');
	// The card's heading (a desktop's `.ch`, a phone's `.pgh`), with its chip beside it.
	await expect(page.locator('.ch, .pgh').filter({ hasText: 'Where the console runs' })).toBeVisible();
	await expect(page.getByText('takes the agents', { exact: true })).toBeVisible();
	await expect(valueOf(page, 'Runs on')).toHaveText(/this Mac/);
	// D2: what happens, how the copy travels (straight across stays dimmed, M1 A), the PIN.
	await page.getByRole('button', { name: 'Move to its server…' }).click();
	const out = page.getByRole('dialog', { name: 'Move the console to its server' });
	await expect(out.getByRole('button', { name: /Send it straight there/ })).toBeDisabled();
	await page.keyboard.type(PIN);
	const download = page.waitForEvent('download');
	await out.getByRole('button', { name: 'Hand over · PIN' }).click();
	// D3: the agents held, the copy made and saved on this device.
	const saved = await download;
	expect(saved.suggestedFilename()).toMatch(/^copy-\d{8}-\d{6}-[0-9a-f]{6}\.db\.gz$/);
	const file = info.outputPath(saved.suggestedFilename());
	await saved.saveAs(file);
	const moving = page.getByRole('dialog', { name: 'Handing the console over' });
	await expect(moving.getByText(/Saved it on this device/)).toBeVisible();
	await moving.getByRole('button', { name: 'Done' }).click();
	// D4: the amber banner, the card handed over, Bring a copy in.
	await expect(page.getByText(/This console handed its data over on/)).toBeVisible();
	await expect(page.getByText('handed over', { exact: true })).toBeVisible();
	// D5, D6: the same copy brought back in: read first (same version), then with the PIN.
	await page.getByRole('button', { name: 'Bring a copy in…' }).click();
	const bring = page.getByRole('dialog', { name: 'Bring a copy in' });
	await bring.locator('input[type=file]').setInputFiles(file);
	await expect(valueOf(page, 'Same version')).toHaveText('yes');
	await bring.getByRole('textbox', { name: 'PIN digit 1 of 6' }).click();
	await page.keyboard.type(PIN);
	await bring.getByRole('button', { name: 'Bring it in · PIN' }).click();
	const done = page.getByRole('dialog', { name: 'Copy brought in' });
	await expect(done.getByText('This console takes the agents’ frames now.')).toBeVisible();
	await page.screenshot({ path: info.outputPath('console-move-brought-in.png') });
	await done.getByRole('button', { name: 'Done' }).click();
	await expect(page.getByText('takes the agents', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Undo the last copy…' })).toBeVisible();
});

test('Devices and alerts: another device joins by its code with its own passkey, is approved here, and quiet hours change', async ({
	page,
	browser,
}, info) => {
	await unlock(page);
	await page.goto('/console/devices');
	// A-D1: the QR code of a one-time link, and its code for a device without a camera.
	await page.getByRole('button', { name: 'Add another device…' }).click();
	const add = page.getByRole('dialog', { name: 'Add another device' });
	await expect(add.getByRole('img', { name: /^QR code for http/ })).toBeVisible();
	const code = (await add.locator('.xkv dd .mono').nth(1).textContent())?.trim() as string;
	expect(code).toMatch(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
	// A-P1 on the new device: the code typed on /join, and its own passkey made there (Chrome's virtual
	// authenticator stands in for its Face ID or fingerprint).
	const other = await browser.newContext({ baseURL: info.project.use.baseURL });
	const join = await other.newPage();
	const cdp = await other.newCDPSession(join);
	await cdp.send('WebAuthn.enable');
	await cdp.send('WebAuthn.addVirtualAuthenticator', {
		options: {
			protocol: 'ctap2',
			transport: 'internal',
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
	await join.goto('/join');
	await join.getByLabel('Code').fill(code.toLowerCase());
	// The sign-in is drawn behind this dialog, out of reach.
	await join.getByRole('dialog', { name: 'Join the console' }).getByRole('button', { name: 'Continue' }).click();
	await expect(join.getByText(/asked to add this device/)).toBeVisible();
	await expect(join.getByText(`${code} · the same as on the`)).toBeVisible();
	await join.getByRole('button', { name: /^Make its passkey · / }).click();
	await expect(join.getByText(/Keep this page open/)).toBeVisible();
	// A-D2 here: the new device, its code, approved with the PIN; the new device opens the console by itself.
	const approve = page.getByRole('dialog', { name: 'Approve the new device' });
	await expect(approve.getByText(`${code} · the same on its screen`)).toBeVisible();
	await expect(approve.getByText(/^Its passkey is made: /)).toBeVisible();
	await approve.getByRole('textbox', { name: 'PIN digit 1 of 6' }).click();
	await page.keyboard.type(PIN);
	await approve.getByRole('button', { name: 'Approve · PIN' }).click();
	await expect(approve).toBeHidden();
	await expect(join).toHaveURL(/\/console\/devices$/);
	await expect(join.getByRole('heading', { name: 'Devices and alerts' }).first()).toBeVisible();
	await other.close();
	// B: Change quiet hours… with the device check; D2.8's line reads the new hours.
	await page.getByRole('button', { name: 'Change quiet hours…' }).click();
	const quiet = page.getByRole('dialog', { name: 'Quiet hours' });
	await quiet.getByLabel('From').fill('22:30');
	await quiet.getByLabel('Until').fill('07:00');
	await quiet.getByRole('textbox', { name: 'PIN digit 1 of 6' }).click();
	await page.keyboard.type(PIN);
	await quiet.getByRole('button', { name: 'Save · PIN' }).click();
	await expect(quiet).toBeHidden();
	await expect(page.getByText(/22:30 – 07:00 · warnings and info wait until morning/)).toBeVisible();
	await page.screenshot({ path: info.outputPath('devices-joined-and-quiet-hours.png') });
});

/** Answers one console API read with a sample body (a glob or a pattern), as the tests above do. */
async function sampleRead(page: Page, url: string | RegExp, body: unknown): Promise<void> {
	await page.route(url, (route) => {
		const origin = route.request().headers()['origin'] ?? '*';
		const headers = {
			'access-control-allow-origin': origin,
			'access-control-allow-credentials': 'true',
			'access-control-allow-headers': 'content-type, x-console-session, x-console-idle',
			'access-control-allow-methods': 'GET, POST, OPTIONS',
		};
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		return route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(body) });
	});
}

test('R2 (G-21, G-P3): a wrong PIN turns the six boxes red and shakes them, says so over them, then empties them', async ({
	page,
}) => {
	await unlock(page);
	await lockNow(page);
	await lastIdToPin(page);
	await page.keyboard.type('000000');
	await expect(page.getByText('Wrong PIN. Try again.')).toBeVisible();
	const first = page.locator('.pinbox i').first();
	await expect(first).toHaveCSS('border-top-color', 'rgb(255, 79, 109)');
	// Then the boxes empty, lose their red and take the next try.
	await expect(first).not.toHaveCSS('border-top-color', 'rgb(255, 79, 109)');
	await expect(page.locator('.pinbox i.f')).toHaveCount(0);
	await page.keyboard.type(PIN);
	await expect(page.getByText('Wrong PIN. Try again.')).toBeHidden();
});

test('R2 families (G-13 to G-24): per-core bars, bucket rings, policy rows, security events, deliveries, audit, costs, crawl bars, the wizard ring', async ({
	page,
}, info) => {
	const at = new Date().toISOString();
	const ok = (data: unknown) => ({ state: 'ok', readAt: at, data });
	const GB = 1024 ** 3;
	await sampleRead(page, '**/api/local/helper', { reachable: true, root: '/repo', message: '', devServers: {} });
	await sampleRead(page, '**/api/local/mac', {
		at,
		cpu: { user: 50, sys: 27, idle: 23, used: 77 },
		memory: { total: 48 * GB, used: 31 * GB, compressed: 0, wired: 0 },
		swapUsed: 0,
		load: null,
		disk: { total: 926 * GB, free: 87 * GB, used: 839 * GB },
		network: { rx: 0, tx: 0 },
		cpus: 4,
		cores: [90, 40, 70, 20],
	});
	await sampleRead(
		page,
		'**/families/spaces',
		ok({
			buckets: [
				{
					name: 'saha-textile-media',
					region: 'sgp1',
					cdn: true,
					bytes: 3.1 * GB,
					objects: 40,
					partial: false,
					error: '',
				},
			],
		}),
	);
	await sampleRead(
		page,
		'**/families/policies',
		ok({
			policies: [
				{
					uuid: 'u1',
					description: 'CPU over 80% for 5 min',
					rule: 'CPU > 80% for 5m',
					on: 'saha-textile-staging',
					tell: 'email',
					enabled: true,
					beats: Array(60).fill('ok'),
					note: '',
				},
			],
		}),
	);
	await sampleRead(
		page,
		'**/families/security',
		ok({
			zone: 'sahatextile.com',
			threats: 24,
			events: [
				{
					at,
					country: 'SG',
					action: 'block',
					ip: '203.0.113.7',
					method: 'GET',
					path: '/wp-login.php',
					source: 'firewallManaged',
					rule: 'WordPress login',
				},
			],
		}),
	);
	await sampleRead(
		page,
		'**/families/costs',
		ok({
			month: { period: '2026-12', amount: 36 },
			parts: [
				{ name: 'Droplets', amount: 24 },
				{ name: 'Volumes', amount: 7 },
				{ name: 'Spaces', amount: 5 },
			],
			months: [{ period: '2026-11', amount: 5 }],
		}),
	);
	await sampleRead(
		page,
		/\/ops\/local\/messages/,
		ok({
			at,
			since: at,
			channels: [{ channel: 'sms', total: 1248, sent: 1212, delivered: 0, failed: 36, suppressed: 0, queued: 0 }],
			recent: [],
		}),
	);
	await sampleRead(page, '**/api/local/client-builds**', {
		source: 'edge',
		since: at,
		apps: [
			{
				service: 'storefront',
				builds: [{ build: 'c71d03aa', requests: 30, installed: 3, lastHour: 2, firstAt: at, lastAt: at }],
			},
		],
	});
	await unlock(page);
	const repo = `/p/browser-test-${info.project.name}/r/saha-textile`;
	// G-13: the Mac's cores by load and its start-up disk.
	await page.goto(`${repo}/server`);
	await expect(page.getByText('CPU per core · now')).toBeVisible();
	await expect(
		page.getByText('the Server page reads 77% in all right now · each core read from this Mac'),
	).toBeVisible();
	await expect(page.getByText('839.0 GB used · 87.0 GB free · read from this Mac')).toBeVisible();
	await expect(page.locator('rc-k-bars rect')).toHaveCount(4);
	// G-14: a ring per bucket against the plan.
	await page.goto(`${repo}/spaces`);
	await expect(page.getByText('sgp1 · CDN on · 3.1 GB of the 250 GB the plan includes')).toBeVisible();
	// G-16: a row of 60 checks per policy.
	await page.goto(`${repo}/domonitoring`);
	await expect(page.getByText('CPU over 80% for 5 min')).toBeVisible();
	await expect(page.locator('rc-k-beats i')).toHaveCount(60);
	// G-17: the event stream and the countries.
	await page.goto(`${repo}/cfwaf`);
	await expect(
		page.getByText(
			/SG\s+BLOCK\s+\d\d:\d\d:\d\d 203\.0\.113\.7 GET \/wp-login\.php · managed rule: WordPress login/,
		),
	).toBeVisible();
	await expect(page.getByText('24 threats · Cloudflare')).toBeVisible();
	// G-19: deliveries over 7 days beside the client builds.
	await page.goto(`${repo}/messages`);
	await expect(page.getByText('1,212 sent · 36 failed')).toBeVisible();
	await expect(page.getByText('1 build · 24 h')).toBeVisible();
	// G-20: the audit as a timeline.
	await page.goto(`${repo}/audit`);
	await expect(page.getByText('What changed · as a timeline')).toBeVisible();
	await expect(page.locator('rc-audit-family .xev').first()).toBeVisible();
	// G-23: the crawl bars' place and why they are empty.
	await page.goto(`${repo}/seo`);
	await expect(page.getByText(/Search Console’s API does not give this figure/)).toBeVisible();
	// G-24: this month by service and month by month.
	await page.goto(`${repo}/costs`);
	await expect(page.getByText('Droplets 67%')).toBeVisible();
	await expect(page.getByText('Dec · $36')).toBeVisible();
	// G-22: the wizard's ring.
	await page.goto('/console/add');
	await expect(page.getByRole('img', { name: '1/8 STEP' })).toBeVisible();
	await page.screenshot({ path: info.outputPath('r2-families-g13-g24.png') });
});

test('R2 families (G-01 to G-11): the orb and environment cards, job minutes, the dependency honeycomb, images, APM flags, uptime beats, database rings, the traffic map, backups and queues, switches', async ({
	page,
}, info) => {
	const phone = isPhone(page);
	const at = new Date().toISOString();
	const now = Date.now();
	const ok = (data: unknown) => ({ state: 'ok', readAt: at, data });
	const beats = (last: string) => [...Array(59).fill('none'), last];
	const view = (picker: unknown, tables: unknown[] = []) =>
		ok({
			type: 'view',
			picker,
			view: { head: null, stats: [], notes: [], facts: [], tables, links: [], actions: [] },
		});
	await sampleRead(
		page,
		'**/families/overview',
		ok({
			readAt: at,
			orb: { up: 7, total: 7, warnings: 0, unread: false, note: null },
			requests: { perSecond: null, p95: null, errorShare: null },
			containers: { up: 7, total: 7, where: 'this Mac', beats: beats('ok') },
			alerts: { open: 6, line: 'mac-test’s agent is silent', tone: 'a', beats: beats('slow') },
			mac: { ram: 73, cpu: 58, disk: 91 },
			environments: [
				{
					name: 'local',
					label: 'Local',
					state: 'live',
					who: 'this Mac',
					ram: 73,
					cpu: 58,
					disk: 91,
					domain: null,
					silentSince: null,
					shop: 'ok',
					beats: beats('ok'),
				},
				{
					name: 'production',
					label: 'Production',
					state: 'none',
					who: 'no server yet',
					ram: null,
					cpu: null,
					disk: null,
					domain: 'sahatextile.com',
					silentSince: null,
					shop: null,
					beats: beats('none'),
				},
			],
		}),
	);
	await sampleRead(
		page,
		'**/products/logs/tab/finished**',
		view({ label: 'Job', value: '123', options: [{ value: '123', label: '#74 CI › Tests at 100% coverage' }] }),
	);
	await sampleRead(
		page,
		'**/families/job-log?job=123',
		ok({
			run: 74,
			conclusion: 'failure',
			lines: 559,
			bins: [{ t: Date.parse('2026-12-05T19:59:00Z'), lines: 559, errors: 1 }],
			errors: [
				{
					step: 'Tests and coverage',
					at: '2026-12-05T20:00:17.000Z',
					text: '##[error]Process completed with exit code 1.',
				},
			],
		}),
	);
	await sampleRead(
		page,
		'**/families/outdated**',
		ok({
			readAt: at,
			ref: 'feat/combined-after-pr6',
			packages: [{ name: 'h3', current: '1.15.11', latest: '2.0.8', behind: 'major' }],
		}),
	);
	await sampleRead(
		page,
		'**/families/images',
		ok({
			images: [
				{
					name: 'api',
					tag: 'c71d03aa',
					digest: 'sha256:91f2abcd',
					bytes: 412_000_000,
					updatedAt: at,
					url: 'u',
				},
			],
		}),
	);
	await sampleRead(
		page,
		'**/families/releases?env=local',
		ok({
			environment: 'local',
			flags: [
				{
					name: 'local-20261207-0512',
					at: new Date(now - 30 * 60_000).toISOString(),
					commit: '',
					changes: 'a local pipeline passed',
				},
			],
		}),
	);
	await sampleRead(page, '**/api/local/requests?minutes=1440', {
		source: 'edge',
		note: null,
		minutes: 1440,
		readAt: at,
		services: [],
		routes: [],
		series: Array.from({ length: 120 }, (_, i) => [now - (119 - i) * 60_000, 180, 0, 12]),
	});
	await sampleRead(
		page,
		'**/products/uptime/tab/checks**',
		view(null, [
			{
				title: 'Checked now from this Mac',
				columns: [
					{ key: 'env', label: 'Where', mono: false },
					{ key: 'url', label: 'Address', mono: true },
				],
				rows: [
					{
						id: 'u',
						name: 'u',
						cells: { env: 'Production', url: 'https://sahatextile.com/' },
						tone: 'ok',
						beats: beats('slow'),
					},
				],
				empty: 'Nothing to check.',
				opens: false,
				beatsUnder: 'url',
			},
		]),
	);
	await sampleRead(
		page,
		'**/families/database?env=local',
		ok({
			environment: 'local',
			where: 'this Mac',
			version: '9.0.4',
			open: 37,
			free: 204_369,
			cacheHit: 98,
			members: [{ name: '127.0.0.1:27017', state: 'PRIMARY', healthy: true }],
			upSeconds: 313_200,
		}),
	);
	await sampleRead(page, '**/api/local/docker', {
		at,
		reachable: true,
		version: '29.10.1',
		cpus: 4,
		memoryTotal: 48 * 1024 ** 3,
		containers: [{ name: 'saha-textile-mongo', image: 'mongo', state: 'running', status: 'Up', ports: '' }],
		stats: [
			{
				name: 'saha-textile-mongo',
				cpuPercent: 1,
				memoryBytes: 1,
				memoryLimitBytes: 1,
				netRxBytes: 7.5 * 1024 ** 3,
				netTxBytes: 23 * 1024 ** 3,
				blockReadBytes: 0,
				blockWriteBytes: 0,
				pids: 1,
			},
		],
	});
	await sampleRead(page, '**/families/backups?env=local', ok({ environment: 'local', servers: [] }));
	await sampleRead(
		page,
		/\/ops\/local\/jobs/,
		ok({
			at,
			queues: [{ queue: 'saha-textile-media', waiting: 3, active: 0, delayed: 0, failed: 0, completed: 42 }],
		}),
	);
	await sampleRead(
		page,
		'**/families/switches?env=local',
		ok({
			at,
			switches: [
				{ channel: 'sms', category: 'marketing', enabled: false, updatedAt: null },
				{ channel: 'email', category: 'marketing', enabled: false, updatedAt: null },
			],
		}),
	);
	await unlock(page);
	const repo = `/p/browser-test-${info.project.name}/r/saha-textile`;
	// G-01 and G-P1: the orb first; on a desktop the five figures and the environment cards.
	await page.goto(`${repo}/overview`);
	await expect(
		page
			.getByRole('img')
			.filter({ has: page.locator('text') })
			.first(),
	).toBeVisible();
	if (phone) await expect(page.getByText('this Mac · RAM 73% · CPU 58% · 6 open alerts')).toBeVisible();
	else {
		await expect(page.getByText('mac-test’s agent is silent')).toBeVisible();
		await expect(page.getByText('RAM 73% · CPU 58% · disk 91% · Shop API ok')).toBeVisible();
		await expect(page.getByText('sahatextile.com · its agent comes with its server')).toBeVisible();
	}
	// G-02: the picked job's minutes and its error line with its step.
	await page.goto(`${repo}/logs`);
	await expect(page.getByText('#74 · failed')).toBeVisible();
	// India time: 20:00:17 UTC is 01:30:17.
	await expect(page.getByText(/Tests and coverage\s+ERR\s+01:30:17 ##\[error\]Process completed/)).toBeVisible();
	// G-03: the honeycomb by distance, read for the branch CI last ran.
	await page.goto(`${repo}/deps`);
	await expect(page.getByText('1 major', { exact: true })).toBeVisible();
	await expect(page.getByText(/feat\/combined-after-pr6 against the npm registry/)).toBeVisible();
	// G-04: our images on GHCR.
	await page.goto(`${repo}/images`);
	await expect(page.getByText('412 MB · the ring compares it with the largest image')).toBeVisible();
	// G-05: the day's charts with a violet flag.
	await page.goto(`${repo}/apm`);
	await expect(page.getByText('p95 response · Local')).toBeVisible();
	await expect(page.getByText('1 release').first()).toBeVisible();
	// G-07: 60 beats under the address.
	await page.goto(`${repo}/uptime`);
	await expect(page.locator('rc-k-beats').first().locator('i')).toHaveCount(60);
	// G-08: connections, cache and the replica set.
	await page.goto(`${repo}/database`);
	await expect(page.getByText('cache hit 98%')).toBeVisible();
	await expect(page.getByText('127.0.0.1:27017 PRIMARY · up 87 h')).toBeVisible();
	// G-09: the live map of the containers' traffic.
	await page.goto(`${repo}/network`);
	await expect(page.getByText('in 7.5 GB · out 23.0 GB')).toBeVisible();
	await expect(page.locator('path.xflow')).toHaveCount(1);
	// G-10: no backups on this computer, and the queue's ring and bar.
	await page.goto(`${repo}/queues`);
	await expect(page.getByText(/This computer keeps no nightly backup/)).toBeVisible();
	await expect(page.getByText('42 done · 3 waiting · 0 failed · kept now')).toBeVisible();
	// G-11: the switches, an on chip glowing.
	await page.goto(`${repo}/flags`);
	await expect(page.getByRole('switch', { name: 'Transactional messages' })).toHaveAttribute('aria-checked', 'true');
	await expect(page.getByRole('switch', { name: 'Marketing messages' })).toHaveAttribute('aria-checked', 'false');
	await page.screenshot({ path: info.outputPath('r2-families-g01-g11.png') });
});

/** The console's mode as a server answers it (round 7 Dec, parts A and E), for the page only. */
async function onTheServer(page: Page): Promise<void> {
	await page.route('**/api/console/mode', (route) =>
		route.fulfill({
			headers: { 'access-control-allow-origin': route.request().headers()['origin'] ?? '*' },
			json: {
				mode: 'server',
				helper: false,
				infisical: false,
				infisicalWrites: false,
				access: true,
				fleetFromServer: false,
			},
		}),
	);
}

test('on the console’s server a cloud change shows what changes, waits 5 s, then sends its token (A-D1, A-D2)', async ({
	page,
}, info) => {
	const base = `browser-test-${info.project.name}`;
	const at = new Date().toISOString();
	const token = 'f'.repeat(64);
	const form = {
		type: 'form',
		picker: null,
		form: {
			key: 'create',
			title: 'Create a volume',
			submit: 'Create volume',
			fields: [
				{
					key: 'name',
					label: 'Name',
					type: 'text',
					options: [],
					value: 'example-new',
					help: '',
					required: true,
					min: null,
					max: null,
					readOnly: false,
				},
			],
			cost: null,
			notes: [],
			confirmName: null,
			danger: false,
			blocked: null,
		},
	};
	let confirm: string | undefined;
	const cors = (origin: string | undefined) => ({
		'access-control-allow-origin': origin ?? '*',
		'access-control-allow-credentials': 'true',
		'access-control-allow-headers': 'content-type, x-console-session, x-console-idle, x-console-confirm',
		'access-control-allow-methods': 'GET, POST, OPTIONS',
	});
	await page.route('**/products/volumes/**', (route) => {
		const headers = cors(route.request().headers()['origin']);
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		if (route.request().method() === 'POST') {
			confirm = route.request().headers()['x-console-confirm'];
			return route.fulfill({
				status: 202,
				headers,
				json: {
					id: 'cloud-job',
					screen: 'volumes',
					form: 'create',
					target: 'Creating volume example-new',
					startedAt: at,
					finishedAt: at,
					state: 'done',
					message: 'Done.',
					productId: null,
					steps: [],
				},
			});
		}
		if (route.request().url().includes('/jobs')) return route.fulfill({ headers, json: [] });
		return route.fulfill({ headers, json: { state: 'ok', readAt: at, data: form } });
	});
	await page.route('**/api/cloud-change', (route) => {
		const headers = cors(route.request().headers()['origin']);
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		return route.fulfill({
			headers,
			json: {
				applies: true,
				token,
				waitMs: 5000,
				rows: [{ label: 'Name', now: { text: '—', chip: null }, after: { text: 'example-new', chip: null } }],
				where: 'DigitalOcean · Create a volume',
				means: 'Name changes on DigitalOcean; everything else stays as it is',
				askedFrom: 'a browser not listed in Devices · localhost',
				title: null,
			},
		});
	});
	await onTheServer(page);
	await unlock(page);
	await page.goto(`/p/${base}/r/saha-textile/volumes`);
	await page.getByRole('tab', { name: 'New volume' }).click();
	await page.getByRole('button', { name: 'Create volume', exact: true }).last().click();
	const box = page.getByRole('dialog', { name: 'Create a volume' });
	await expect(box.getByText('Confirm opens in', { exact: false })).toBeVisible();
	await expect(box.getByRole('columnheader', { name: 'After' })).toBeVisible();
	await expect(box.getByText('Name changes on DigitalOcean; everything else stays as it is')).toBeVisible();
	const waiting = box.getByRole('button', { name: /^Create volume · \d s$/ });
	await expect(waiting).toBeDisabled();
	await box.getByLabel('PIN digit 1 of 6').click();
	await page.keyboard.type(PIN);
	await expect(box.getByText('Read it? Confirm with your device check.')).toBeVisible({ timeout: 8000 });
	await page.screenshot({ path: info.outputPath('cloud-change-ready.png') });
	await box.getByRole('button', { name: 'Create volume · PIN' }).click();
	await expect(box).toBeHidden();
	expect(confirm).toBe(token);
});

test('on the console’s server Write a secret and the GitHub CLI sign-in are On the Mac only (E-D1, E-P1, E-D4)', async ({
	page,
}, info) => {
	const base = `browser-test-${info.project.name}`;
	const at = new Date().toISOString();
	await answerWith(page, '**/products/secrets/**', {
		state: 'ok',
		readAt: at,
		data: {
			type: 'form',
			picker: null,
			form: {
				key: 'write',
				title: 'Write a secret into a GitHub environment',
				submit: 'Write secret',
				fields: [],
				cost: null,
				notes: [],
				confirmName: null,
				danger: false,
				blocked: null,
			},
		},
	});
	await onTheServer(page);
	await unlock(page);
	await page.goto(`/p/${base}/r/saha-textile/secrets`);
	await page.getByRole('tab', { name: 'Write a secret' }).click();
	await expect(page.getByText(/Open the console on the Mac to write it\./).first()).toBeVisible();
	await expect(page.getByRole('button', { name: 'Write secret', exact: true }).last()).toBeDisabled();
	await expect(page.getByText('On the Mac only', { exact: true }).first()).toBeVisible();
	await page.goto(`/p/${base}/settings`);
	await expect(page.getByRole('radio', { name: /GitHub CLI sign-in on this computer/ })).toBeDisabled();
	await expect(page.getByText(/the GitHub CLI’s sign-in \(gh auth login\) lives on the Mac/)).toBeVisible();
});

test('Pin this agent’s key: the Mac’s link opens it here, by its fingerprint, and the device check pins it (Q10-A2)', async ({
	page,
}, info) => {
	const base = `browser-test-${info.project.name}`;
	await unlock(page);
	// The Mac offers only a key's public half (here made in this test); the offer's id travels in the fragment.
	const offer = () =>
		page.evaluate(async (projectId) => {
			const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
				'sign',
				'verify',
			])) as CryptoKeyPair;
			const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
			// The console's API beside the page, as in development (consoleApiBase: the page's port plus 10).
			const res = await fetch(`http://127.0.0.1:${Number(location.port) + 10}/api/agents/pin-offers`, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'x-console-session': sessionStorage.getItem('release-console-session') ?? '',
				},
				// Bound to this project's repository (review R5 F4).
				body: JSON.stringify({
					projectId,
					repositoryId: 'saha-textile',
					environment: 'staging',
					server: 'saha-textile-staging',
					publicKey: btoa(String.fromCharCode(...spki)),
					madeOn: 'MacBook Pro',
					savedIn: '/servers/saha-textile-staging/AGENT_KEY',
				}),
			});
			return ((await res.json()) as { id: string }).id;
		}, base);
	const id = await offer();
	await page.goto(`/p/${base}/r/saha-textile/agents#pin=${id}`);
	const box = page.getByRole('dialog', { name: 'Pin this agent’s key' });
	await expect(box.getByText(/A key was made for saha-textile-staging/)).toBeVisible();
	await expect(box.getByText(/^ed25519 · SHA256:.{8}….{4} · the same on the Mac$/)).toBeVisible();
	// What the Mac says, not proven here (review R5 F4).
	await expect(
		box.getByText('in Infisical /servers/saha-textile-staging/AGENT_KEY · said by the Mac · never here'),
	).toBeVisible();
	await expect(box.getByText(/MacBook Pro · .* · said by the Mac/)).toBeVisible();
	expect(new URL(page.url()).hash).toBe('');
	await box.getByLabel('PIN digit 1 of 6').click();
	await page.keyboard.type(PIN);
	await box.getByRole('button', { name: 'Pin the key · PIN' }).click();
	await expect(box).toBeHidden();
	const state = await page.evaluate(
		async (offer) =>
			(await (
				await fetch(`http://127.0.0.1:${Number(location.port) + 10}/api/agents/pin-offers/${offer}/state`, {
					headers: { 'x-console-session': sessionStorage.getItem('release-console-session') ?? '' },
				})
			).json()) as { state: string },
		id,
	);
	expect(state.state).toBe('pinned');
	// A new key for the same server says plainly that pinning replaces the key its agent runs with (review R5 F4).
	const again = await offer();
	// The link opens a fresh page, as it does from the Mac (only the fragment differs from the one open now).
	await page.goto('about:blank');
	await page.goto(`/p/${base}/r/saha-textile/agents#pin=${again}`);
	await expect(box.getByText(/saha-textile-staging already has an agent \(last heard/)).toBeVisible();
	await expect(box.getByText(/Pinning replaces its key: the key it runs with stops working at once\./)).toBeVisible();
	await expect(box.getByText(/^ed25519 · SHA256:.{8}….{4} · the same on the Mac$/)).toBeVisible();
	await page.screenshot({ path: info.outputPath('pin-replaces.png') });
	await box.getByRole('button', { name: 'Refuse' }).click();
	await expect(box).toBeHidden();
});

test('on the console’s server a project setting asks the device check in its own dialog (owner msg 66)', async ({
	page,
}, info) => {
	const base = `browser-test-${info.project.name}`;
	const sent: unknown[] = [];
	await page.route('**/api/projects/*/repositories/*', async (route) => {
		if (route.request().method() === 'PUT') sent.push(route.request().postDataJSON());
		await route.fallback();
	});
	await onTheServer(page);
	await unlock(page);
	await page.goto(`/p/${base}/settings?tab=repositories`);
	await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
	await page.getByRole('button', { name: 'Save saha-textile' }).click();
	const box = page.getByRole('dialog', { name: 'Save saha-textile' });
	await expect(box.getByText(/a project setting decides where later changes land/)).toBeVisible();
	const save = box.getByRole('button', { name: 'Save', exact: true });
	await expect(save).toBeDisabled();
	await box.getByLabel('PIN digit 1 of 6').click();
	await page.keyboard.type(PIN);
	await page.screenshot({ path: info.outputPath('setting-device-check.png') });
	await save.click();
	await expect(box).toBeHidden();
	await expect
		.poll(() => sent)
		.toEqual([
			expect.objectContaining({
				id: 'saha-textile',
				was: expect.objectContaining({ id: 'saha-textile' }),
				pin: PIN,
			}),
		]);
	await expect(page.getByText('saha-textile saved.')).toBeVisible();
});

test('on the console’s server a device’s push changes only with the device check (review R5 F12)', async ({
	page,
}, info) => {
	const sent: unknown[] = [];
	await page.route('**/api/push/devices/*/mode', async (route) => {
		sent.push(route.request().postDataJSON());
		await route.fulfill({
			json: { ok: true },
			headers: { 'access-control-allow-origin': route.request().headers()['origin'] ?? '*' },
		});
	});
	await answerWith(page, '**/api/devices', {
		devices: [
			{
				id: 'p'.repeat(22),
				name: 'iPhone · installed app',
				proof: 'Face ID · passkey',
				platform: 'iphone',
				passkey: true,
				// This device: on the phone only this device's own push is changed here (Push here).
				current: true,
				push: { on: true, mode: 'all' },
				createdAt: '2026-12-01T10:00:00.000Z',
				lastUsedAt: null,
				lastWhat: null,
			},
			{
				id: 'm'.repeat(22),
				name: 'MacBook Pro · Safari, in the Dock',
				proof: 'Touch ID · passkey',
				platform: 'mac',
				passkey: true,
				current: false,
				push: { on: true, mode: 'all' },
				createdAt: '2026-12-01T10:00:00.000Z',
				lastUsedAt: null,
				lastWhat: null,
			},
		],
		push: {
			available: true,
			publicKey: null,
			showNames: false,
			quiet: { from: '23:00', to: '07:00', timeZone: 'Asia/Kolkata' },
			pushed: [],
		},
	});
	await unlock(page);
	await page.goto('/console/devices');
	// On the desktop another device's push, which is told first; on the phone this device's own, which is not.
	const phone = isPhone(page);
	if (phone) await page.getByRole('button', { name: 'Push here: ON · ALL' }).click();
	else await page.locator('tbody tr').nth(1).locator('.xpill').click();
	const name = phone ? 'iPhone · installed app' : 'MacBook Pro · Safari, in the Dock';
	const box = page.getByRole('dialog', { name: `Push for ${name}` });
	await expect(box.getByText(`${name} gets critical pushes only.`, { exact: false })).toBeVisible();
	await expect(box.getByText('It is told first, with a critical push.', { exact: false })).toHaveCount(phone ? 0 : 1);
	await box.getByLabel('PIN digit 1 of 6').click();
	await page.keyboard.type(PIN);
	await page.screenshot({ path: info.outputPath('push-device-check.png') });
	await box.getByRole('button', { name: 'Set to CRITICAL ONLY' }).click();
	await expect.poll(() => sent).toEqual([{ mode: 'critical', pin: PIN }]);
	await expect(box).toBeHidden();
});

test('Run › Load balancing and Run › Servers › Scaling: this Mac, then a server’s copies, the Copies panel, Scale, Settings and Activity (droplet brief Parts 1, 6 and 7)', async ({
	page,
}, info) => {
	const at = new Date().toISOString();
	const box = (name: string, service: string) => ({
		name: `saha-textile-${name}`,
		service,
		image: 'ghcr.io/example/shop',
		digest: 'sha256:a',
		state: 'running',
		health: 'healthy',
		restarts: 0,
		startedAt: at,
		release: null,
		oomKilled: false,
		cpu: 20,
		mem: 300_000_000,
		memLimit: 805_306_368,
		netRx: 0,
		netTx: 0,
		blkRead: 0,
		blkWrite: 0,
	});
	const frame = {
		v: 1,
		server: 'app-1',
		environment: 'staging',
		at,
		seq: 1,
		host: {
			cores: [40, 40, 40, 40],
			cpu: 40,
			memTotal: 8e9,
			memUsed: 3e9,
			diskTotal: 8e10,
			diskUsed: 2e10,
			netRx: 0,
			netTx: 0,
			load1: 0.1,
			uptimeS: 3600,
		},
		containers: [box('storefront-1', 'storefront'), box('storefront-2', 'storefront'), box('api-1', 'api')],
		links: [],
	};
	const parts = ['mongo', 'redis', 'search', 'api', 'worker', 'shop', 'admin'];
	const layout = {
		version: 1,
		environment: 'staging',
		servers: { 'app-1': { region: 'blr1', size: 's-4vcpu-8gb', parts } },
		copies: { shop: 2 },
	};
	await page.route('**/api/agents/stream**', (route) => route.abort());
	await answerWith(page, '**/api/agents?**', {
		everyMs: 30_000,
		agents: [{ environment: 'staging', server: 'app-1', enrolledAt: at, lastAt: at, silent: false, frame }],
	});
	await answerWith(page, '**/balancing/staging', {
		state: 'ok',
		readAt: at,
		data: {
			environment: 'staging',
			source: 'file',
			servers: [{ name: 'app-1', parts, address: '203.0.113.10', neverLeads: false }],
			copies: { shop: 2, api: 1, admin: 1, worker: 1 },
			names: [{ part: 'shop', host: 'staging.example.com', addresses: ['203.0.113.10'] }],
			zone: 'example.com',
			dns: { state: 'ok', message: '' },
			failover: null,
			changes: [],
		},
	});
	await answerWith(page, '**/scaling/staging', {
		state: 'ok',
		readAt: at,
		data: {
			environment: 'staging',
			source: 'file',
			branch: 'main',
			file: 'docker/production/layouts/staging.yaml',
			layout,
			problems: [],
		},
	});
	await answerWith(page, '**/scaling/staging/activity', { rows: [] });
	await unlock(page);
	// This Mac is not behind Cloudflare: its Servers tab says so.
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/balancing?tab=servers`);
	await expect(page.getByText('This Mac isn’t behind Cloudflare').first()).toBeVisible();
	// A server's copies, each with its Take out.
	await pickEnvironment(page, 'Staging');
	await page
		.getByRole('tablist', { name: 'Load balancing' })
		.getByRole('tab', { name: 'Copies', exact: true })
		.click();
	await expect(page.getByText('storefront-2').first()).toBeVisible();
	await expect(page.getByRole('button', { name: 'Take out' }).first()).toBeVisible();
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/fleet`);
	await pickEnvironment(page, 'Staging');
	if (isPhone(page)) {
		// Part 8: the server's Copies card opens its Copies page; Scale opens the sheet.
		await page.getByText('app-1', { exact: true }).first().click();
		await page.getByText('Copies', { exact: true }).first().click();
		await expect(page.getByRole('heading', { name: 'Copies' })).toBeVisible();
		const shop = page.getByRole('radiogroup', { name: 'shop copies' });
		await expect(shop.getByRole('radio', { name: '2', exact: true })).toHaveAttribute('aria-checked', 'true');
		await shop.getByRole('radio', { name: '3', exact: true }).click();
		await page.getByRole('button', { name: 'Scale shop to 3 · PIN' }).click();
		const sheet = page.getByRole('dialog', { name: 'Scale shop: 2 → 3?' });
		await expect(sheet).toBeVisible();
		await sheet.getByRole('button', { name: 'Cancel' }).click();
	} else {
		await page
			.getByRole('link', { name: /Open app-1/ })
			.first()
			.click();
		const shop = page.getByRole('radiogroup', { name: 'shop copies' });
		await expect(shop.getByRole('radio', { name: '2 · now' })).toHaveAttribute('aria-checked', 'true');
		await shop.getByRole('radio', { name: '3', exact: true }).click();
		await page.getByRole('button', { name: 'Scale shop to 3 · PIN' }).click();
		await expect(page.getByRole('dialog', { name: 'Scale shop on app-1: 2 → 3' })).toBeVisible();
		await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
	}
	await page.getByRole('button', { name: 'Scaling settings' }).click();
	await expect(page.getByText('Copies per part')).toBeVisible();
	await expect(page.getByRole('textbox', { name: 'shop maximum' })).toHaveValue('3');
	await expect(page.getByText('docker/production/layouts/staging.yaml').first()).toBeVisible();
	await page.getByRole('tablist', { name: 'Scaling' }).getByRole('tab', { name: 'Activity' }).click();
	await expect(page.getByText('No changes or decisions in the last 90 days.')).toBeVisible();
});

test('Edge › Cloudflare › Server rotation: the rotation Load balancing shows, with what each watcher says (R3-E d)', async ({
	page,
}, info) => {
	const at = new Date().toISOString();
	const view = (ok: boolean) => ({ ok, since: at, detail: ok ? '4 ms' : 'no answer in 3 s', fresh: true });
	const matrix = {
		at,
		self: 'web-1',
		servers: [
			{
				server: 'web-1',
				parts: ['shop', 'api'],
				rotation: 'in',
				verdict: 'well',
				note: '',
				views: { 'web-1': view(true), 'web-2': view(true) },
			},
			{
				server: 'web-2',
				parts: ['shop', 'api'],
				rotation: 'out',
				verdict: 'unwell',
				note: 'no answer in 3 s',
				views: { 'web-1': view(false), 'web-2': view(false) },
			},
		],
	};
	const frame = (server: string) => ({
		v: 1,
		server,
		environment: 'production',
		at,
		seq: 1,
		host: {
			cores: [20, 20],
			cpu: 20,
			memTotal: 8e9,
			memUsed: 3e9,
			diskTotal: 8e10,
			diskUsed: 2e10,
			netRx: 0,
			netTx: 0,
			load1: 0.1,
			uptimeS: 3600,
		},
		containers: [],
		links: [],
		scaler: {
			at,
			busy: false,
			parts: Object.fromEntries(
				['shop', 'api', 'admin', 'worker'].map((p) => [
					p,
					{ mode: 'off', running: 1, inTraffic: 1, lastDecision: null },
				]),
			),
			out: [],
			alerts: [],
			watchers: matrix,
		},
	});
	await page.route('**/api/agents/stream**', (route) => route.abort());
	await answerWith(page, '**/api/agents?**', {
		everyMs: 30_000,
		agents: ['web-1', 'web-2'].map((server) => ({
			environment: 'production',
			server,
			enrolledAt: at,
			lastAt: at,
			silent: false,
			frame: frame(server),
		})),
	});
	await answerWith(page, '**/balancing/production', {
		state: 'ok',
		readAt: at,
		data: {
			environment: 'production',
			source: 'file',
			servers: [
				{ name: 'web-1', parts: ['shop', 'api'], address: '203.0.113.21', neverLeads: false },
				{ name: 'web-2', parts: ['shop', 'api'], address: '203.0.113.22', neverLeads: false },
			],
			copies: { shop: 2, api: 2, admin: 1, worker: 1 },
			names: [
				{ part: 'shop', host: 'example.com', addresses: ['203.0.113.21'] },
				{ part: 'api', host: 'api.example.com', addresses: ['203.0.113.21'] },
				{ part: 'admin', host: null, addresses: [] },
			],
			zone: 'example.com',
			dns: { state: 'ok', message: '' },
			failover: null,
			changes: [],
		},
	});
	await unlock(page);
	await page.goto(`/p/browser-test-${info.project.name}/r/saha-textile/cfrotation`);
	await expect(page.getByText('✓ ✓ healthy').first()).toBeVisible();
	await expect(page.getByText('✗ ✗ unwell').first()).toBeVisible();
	if (!isPhone(page)) {
		await expect(page.getByText('✓ 4 ms').first()).toBeVisible();
		await expect(page.getByRole('button', { name: /Open in Run › Load balancing/ })).toBeVisible();
	}
});
