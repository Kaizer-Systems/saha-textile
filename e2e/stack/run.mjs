#!/usr/bin/env node
/**
 * Runs the Playwright suite against production builds and a throwaway database.
 *
 *   pnpm e2e:stack                     build, seed, start everything, test, stop
 *   pnpm e2e:stack -- --keep           leave the stack running afterwards, for inspection
 *   pnpm e2e:stack -- --serve          start the stack and wait; no tests
 *   pnpm e2e:stack -- --speed          the speed gate (scripts/speed-gate.mjs) instead of the tests;
 *                                      SPEED_GATE_ENFORCE=true makes a score below the floor fail
 *   pnpm e2e:stack -- e2e/admin.spec.ts --project=desktop
 *   pnpm e2e:stack -- --two-copies     two of every app part (NCOPY-DESIGN §3.4): two API copies and two storefront
 *                                      copies behind round-robin fronts (e2e/stack/copies-proxy.mjs), two workers,
 *                                      every timed job 60 times as often (JOB_SPEED=60), then the races between the
 *                                      API copies (`--project=races`, e2e/two-copies) and the duplicate checks
 *                                      (scripts/assert-no-duplicates.mjs)
 *   pnpm e2e:stack -- --two-copies --pull-the-plug
 *                                      the same, with the pull-the-plug drill (NCOPY-DESIGN §3.6) during the browser
 *                                      suite: every 20–40 s one API, worker or storefront copy is killed outright and
 *                                      started again 3 s later; the suite gets two retries, and afterwards no photo
 *                                      may be left waiting (scripts/test-support/plug-puller.mjs)
 *
 * Everything lands in `saha_textile_e2e` (or the database `E2E_DATABASE` names, which must end in
 * `_e2e`) and the `products_e2e` search index, never in the working database. The test
 * administrator is created fresh on every run and its generated password passes to Playwright
 * through the environment. `--serve` prints it, because the only reason to serve is to sign in
 * by hand; it dies with that throwaway database.
 *
 * The specs that pay at a gateway (GATEWAY_SPECS) run once more at the end, in the gateway round: the API restarts on
 * CCAvenue's and PayPal's test settings with the gateway simulator's test-only redirect (packages/gateway-simulator),
 * whose stand-in Gmail also gives the Contact Us race its mailbox, so
 * every other spec keeps a stack with no gateway keys. A whole run has the round; a named run has it when it names one
 * of those specs.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { testDatabaseUri } from '../../scripts/secrets/test-login.mjs';
import { pullPlugs } from '../../scripts/test-support/plug-puller.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DATABASE = process.env.E2E_DATABASE ?? 'saha_textile_e2e';
if (!DATABASE.endsWith('_e2e')) throw new Error(`E2E_DATABASE must end in _e2e: ${DATABASE}`);
const SEARCH_INDEX = 'products_e2e';
const ADMIN_EMAIL = 'e2e-admin@example.test';
const API_ORIGIN = 'https://localhost:4000';
/** The shop's own address in the stack: the TLS proxy in front of the storefront (or its copies' front). */
const SHOP_ORIGIN = 'https://localhost:4200';
const STOREFRONT_PORT = '4210';
const GATEWAY_SPECS = ['e2e/gift-cards.admin.spec.ts'];
/** The gateway simulator for the gateway round (4734, its default, is often taken by a local audit stack). */
const GATEWAY_SIMULATOR = 'http://127.0.0.1:4736';

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const keep = args.includes('--keep');
const serveOnly = args.includes('--serve');
const speed = args.includes('--speed');
const twoCopies = args.includes('--two-copies');
const pullThePlug = args.includes('--pull-the-plug');
if (pullThePlug && !twoCopies) throw new Error('--pull-the-plug needs --two-copies: a part with one copy just stops.');
const OWN_FLAGS = new Set(['--keep', '--serve', '--speed', '--two-copies', '--pull-the-plug']);
const playwrightArgs = args.filter((arg) => !OWN_FLAGS.has(arg));
/** With --two-copies: each API copy's own HTTPS port behind 4000, each storefront copy's behind STOREFRONT_PORT. */
const API_COPY_PORTS = ['4101', '4102'];
const STOREFRONT_COPY_PORTS = ['4211', '4212'];
const API_COPIES = API_COPY_PORTS.map((port) => `https://localhost:${port}`);

const envFile = resolve(ROOT, 'apps/api/.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

// The shop's own database login (apps/api/.env) reaches only its own database. This one is reached
// with this Mac's test login, when there is one (scripts/secrets/test-login.mjs).
const DATABASE_URI = testDatabaseUri({
	host: process.env.MONGODB_HOST,
	port: process.env.MONGODB_PORT,
	replicaSet: process.env.MONGODB_REPLICA_SET,
	database: DATABASE,
});

const env = {
	...process.env,
	MONGODB_DB_NAME: DATABASE,
	MONGODB_URI: DATABASE_URI,
	MONGODB_USERNAME: '',
	MONGODB_PASSWORD: '',
	MEILISEARCH_INDEX: SEARCH_INDEX,
	OTP_LOCAL_FIXED_CODE: process.env.OTP_LOCAL_FIXED_CODE || '123456',
	NOTIFICATION_PROVIDER: 'console',
	// Every browser in the run shares one address, so the per-address limit would refuse real
	// test traffic. Each limited action keeps its own budget, and those are what the tests hit.
	RATE_LIMIT_MAX: '100000',
	// The shop's server reaches the API on the stack's own address (the private address a server uses is `api:4000`).
	ST_API_INTERNAL_URL: API_ORIGIN,
	// The API sends PayPal's buyers back to the shop's payment page and the worker warms pages there (FX-8), as Compose
	// sets it on a server. `.env.example` leaves it blank, so without this every PayPal checkout answered 503.
	SHOP_ORIGIN,
	// Both copies' rounds come due every minute instead of every hour, so they collide many times in one run; the
	// operations address gets a throwaway key, so its race can count reads across both copies; the shop's copies share
	// their critical CSS through the API with a throwaway server key (F-SHARED-CSS); e-invoice keys can be saved under a
	// throwaway sealing key when the settings name none (the e-invoice settings race).
	...(twoCopies
		? {
				JOB_SPEED: '60',
				OPS_TOKEN: randomBytes(32).toString('hex'),
				SHOP_SERVER_TOKEN: randomBytes(48).toString('hex'),
				EDOC_KEYS_KEY: process.env.EDOC_KEYS_KEY || randomBytes(32).toString('base64'),
			}
		: {}),
};

const children = [];

function stopAll() {
	for (const child of children) child.kill('SIGTERM');
}

function fail(message) {
	process.stderr.write(`\n${message}\n`);
	stopAll();
	process.exit(1);
}

function run(label, command, commandArgs, options = {}) {
	process.stdout.write(`> ${label}\n`);
	const result = spawnSync(command, commandArgs, { cwd: ROOT, env, encoding: 'utf8', ...options });
	if (result.status !== 0) {
		process.stderr.write(result.stdout ?? '');
		process.stderr.write(result.stderr ?? '');
		fail(`${label} failed.`);
	}
	return result.stdout ?? '';
}

function start(label, command, commandArgs, options = {}) {
	const child = spawn(command, commandArgs, { cwd: ROOT, env, stdio: 'ignore', ...options });
	child.on('exit', (code) => {
		if (code && !child.killed) fail(`${label} stopped with code ${code}.`);
	});
	children.push(child);
	return child;
}

async function waitFor(label, url) {
	const deadline = Date.now() + 90_000;
	while (Date.now() < deadline) {
		try {
			const response = await fetch(url, { signal: AbortSignal.timeout(3_000) });
			if (response.status < 500) return;
		} catch {
			// Not listening yet.
		}
		await new Promise((done) => setTimeout(done, 500));
	}
	fail(`${label} did not answer at ${url}.`);
}

async function resetDatabase() {
	const require = createRequire(resolve(ROOT, 'packages/adapters-db-mongo/package.json'));
	const mongoose = require('mongoose');
	const connection = await mongoose.createConnection(DATABASE_URI).asPromise();
	await connection.dropDatabase();
	await connection.close();
}

function createTestAdmin() {
	const output = run(
		'Create the test administrator',
		'node',
		['dist/create-first-admin.js', '--email', ADMIN_EMAIL],
		{
			cwd: resolve(ROOT, 'apps/api'),
		},
	);
	const password = /password:\s+(\S+)/.exec(output)?.[1];
	if (!password) fail('The test administrator was created without a readable password.');
	return password;
}

process.on('SIGINT', () => {
	stopAll();
	process.exit(130);
});

// Node reads the local CA from the system store, as the storefront's server-side fetches need.
env.NODE_OPTIONS = '--use-system-ca';

// apps/api/.env says NODE_ENV=development, which would build the shop in Angular's development
// mode and leave the service worker off. Only the build is forced: a production API refuses the
// fixed test OTP.
run('Build the apps', 'pnpm', ['build:product-apps'], { env: { ...env, NODE_ENV: 'production' } });
await resetDatabase();
run('Seed reference data', 'pnpm', ['--filter', '@saha-textile/adapters-db-mongo', 'seed']);
run('Seed the demo catalogue', 'pnpm', ['--filter', '@saha-textile/adapters-db-mongo', 'seed:demo-catalogue']);
// Home's blog section and the blog pages need live posts; covers are made once, as this stack runs no image worker.
run('Seed the blog posts', 'pnpm', ['--filter', '@saha-textile/api', 'seed:e2e-blog']);
const adminPassword = createTestAdmin();
run('Fill the search index', 'pnpm', ['--filter', '@saha-textile/api', 'search:rebuild']);
// The same release steps a deployment runs (legal pages, Today's home page, picture versions…), each once.
run('Release steps', 'node', ['dist/release-steps.js'], { cwd: resolve(ROOT, 'apps/api') });

/**
 * With --two-copies, every copy of the API, the worker and the storefront, each able to start again in its place: the
 * pull-the-plug drill kills one and starts it again, as a container's restart policy would.
 */
const copies = [];
function copyOf(label, launch) {
	const copy = {
		label,
		child: null,
		start: () => (copy.child = launch()),
		kill: () => copy.child?.kill('SIGKILL'),
	};
	copy.start();
	copies.push(copy);
	return copy;
}

/** The API copies' label and extra settings of the moment (the gateway round changes them), used by every start. */
let apiLabel = 'API';
let apiExtra = {};
let apiCopies = [];

/** The API (or, with --two-copies, each copy on its own port behind the front on 4000); the running processes. */
function startApis(label, extra = {}) {
	if (!twoCopies)
		return [start(label, 'node', ['dist/main.js'], { cwd: resolve(ROOT, 'apps/api'), env: { ...env, ...extra } })];
	apiLabel = label;
	apiExtra = extra;
	if (apiCopies.length) for (const copy of apiCopies) copy.start();
	else
		apiCopies = API_COPY_PORTS.map((port, index) =>
			copyOf(`API, copy ${index + 1}`, () =>
				start(`${apiLabel}, copy ${index + 1}`, 'node', ['dist/main.js'], {
					cwd: resolve(ROOT, 'apps/api'),
					env: { ...env, ...apiExtra, PORT: port },
				}),
			),
		);
	return apiCopies.map((copy) => copy.child);
}

let apis = startApis('API');
if (twoCopies) {
	start('API copies front', 'node', ['e2e/stack/copies-proxy.mjs', '4000', ...API_COPY_PORTS]);
	for (const index of [1, 2])
		copyOf(`Worker, copy ${index}`, () =>
			start(`Worker, copy ${index}`, 'node', ['dist/worker.js'], { cwd: resolve(ROOT, 'apps/api') }),
		);
	STOREFRONT_COPY_PORTS.forEach((port, index) =>
		copyOf(`Storefront, copy ${index + 1}`, () =>
			start(`Storefront, copy ${index + 1}`, 'node', ['dist/analog/server/index.mjs'], {
				cwd: resolve(ROOT, 'apps/storefront'),
				env: { ...env, PORT: port },
			}),
		),
	);
	start('Storefront copies front', 'node', ['e2e/stack/copies-proxy.mjs', STOREFRONT_PORT, ...STOREFRONT_COPY_PORTS]);
} else {
	start('Storefront', 'node', ['dist/analog/server/index.mjs'], {
		cwd: resolve(ROOT, 'apps/storefront'),
		env: { ...env, PORT: STOREFRONT_PORT },
	});
}
start('TLS proxy', 'node', [
	'e2e/stack/tls-proxy.mjs',
	'certs/localhost-key.pem',
	'certs/localhost-cert.pem',
	STOREFRONT_PORT,
]);
start('Admin', 'pnpm', ['exec', 'vite', 'preview', '--host', 'localhost', '--port', '4300', '--strictPort'], {
	cwd: resolve(ROOT, 'apps/admin'),
});

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
await waitFor('API', `${API_ORIGIN}/health`);
for (const copy of twoCopies ? API_COPIES : []) await waitFor('API copy', `${copy}/health`);
await waitFor('Storefront', `${SHOP_ORIGIN}/en`);
await waitFor('Admin', 'https://localhost:4300/');
delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;

const playwrightEnv = {
	...env,
	E2E_PRODUCTION_BUILDS: '1',
	E2E_ADMIN_EMAIL: ADMIN_EMAIL,
	E2E_ADMIN_PASSWORD: adminPassword,
	...(twoCopies ? { E2E_API_COPIES: API_COPIES.join(',') } : {}),
};

if (serveOnly) {
	process.stdout.write(`Stack is up on ${DATABASE}. Press Ctrl+C to stop.\n`);
	process.stdout.write(`E2E_ADMIN_EMAIL=${ADMIN_EMAIL}\nE2E_ADMIN_PASSWORD=${adminPassword}\n`);
	await new Promise(() => {});
}

if (speed) {
	const gate = spawnSync(
		'node',
		['scripts/speed-gate.mjs', SHOP_ORIGIN, ...(env.SPEED_GATE_ENFORCE === 'true' ? ['--enforce'] : [])],
		{ cwd: ROOT, env, stdio: 'inherit' },
	);
	stopAll();
	process.exit(gate.status ?? 1);
}

/** A command run to its end without blocking this process, so the drill's timers keep running; its exit status. */
function runToEnd(command, commandArgs, options) {
	return new Promise((done) => {
		const child = spawn(command, commandArgs, { cwd: ROOT, stdio: 'inherit', ...options });
		child.on('exit', (code) => done(code ?? 1));
	});
}

const drill = pullThePlug
	? pullPlugs({
			copies,
			everyMs: [20_000, 40_000],
			backMs: 3_000,
			log: (line) => process.stdout.write(`> Drill: ${line}\n`),
		})
	: null;
// Under the drill a request can be cut when its copy is killed, as on a server; the retry finds another copy.
const testsStatus = await runToEnd(
	'pnpm',
	['exec', 'playwright', 'test', ...(pullThePlug ? ['--retries=2'] : []), ...playwrightArgs],
	{ env: playwrightEnv },
);
drill?.stop();
if (drill) process.stdout.write(`> Drill: ${drill.pulled.length} plugs pulled during the browser suite\n`);

let onTheSimulator = false;

/**
 * The API again (each copy, with --two-copies), on the gateways' test settings and the simulator's test-only redirect
 * (the simulator's own keys, which work only against it), once per run.
 */
async function apisOnTheSimulator() {
	if (onTheSimulator) return;
	onTheSimulator = true;
	const { LOCAL_TEST_KEYS, apiSettingsFor, mailSettingsFor, preloadOption } =
		await import('../../packages/gateway-simulator/src/settings.ts');
	const port = new URL(GATEWAY_SIMULATOR).port;
	start('Gateway simulator', 'node', ['packages/gateway-simulator/src/cli.ts', '--port', port, '--api', API_ORIGIN]);
	await waitFor('Gateway simulator', `${GATEWAY_SIMULATOR}/simulator`);
	const running = twoCopies ? apiCopies.map((copy) => copy.child) : apis;
	const stopped = Promise.all(running.map((api) => new Promise((done) => api.once('exit', done))));
	for (const api of running) api.kill('SIGTERM');
	await stopped;
	apis = startApis('API on the gateway simulator', {
		...apiSettingsFor(LOCAL_TEST_KEYS, `${API_ORIGIN}/payments/ccavenue/return`),
		// Its Gmail too, so the Contact Us race has a mailbox to count in.
		...mailSettingsFor(API_ORIGIN, 'https://localhost:4300'),
		NODE_OPTIONS: `${env.NODE_OPTIONS} ${preloadOption(GATEWAY_SIMULATOR)}`,
	});
	process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
	await waitFor('API', `${API_ORIGIN}/health`);
	for (const copy of twoCopies ? API_COPIES : []) await waitFor('API copy', `${copy}/health`);
	delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
}

/** The gateway round: the gateway specs, with the API on the simulator and the simulator's address. */
async function gatewayRound() {
	await apisOnTheSimulator();
	const round = spawnSync('pnpm', ['exec', 'playwright', 'test', ...GATEWAY_SPECS, '--project=admin'], {
		cwd: ROOT,
		env: { ...playwrightEnv, E2E_GATEWAY_SIMULATOR_URL: GATEWAY_SIMULATOR },
		stdio: 'inherit',
	});
	return round.status ?? 1;
}

const namesGatewaySpec = playwrightArgs.some(
	(arg) => !arg.startsWith('-') && GATEWAY_SPECS.some((spec) => spec.includes(arg.replace(/^\.\//, ''))),
);
const gatewayStatus = playwrightArgs.length === 0 || namesGatewaySpec ? await gatewayRound() : 0;

/**
 * With --two-copies: the races between the API copies, with the copies on the simulator (after the gateway round, or
 * moved there now when the run named no gateway spec), then the database checks that nothing was done twice.
 */
async function twoCopiesRound() {
	await apisOnTheSimulator();
	const races = spawnSync('pnpm', ['exec', 'playwright', 'test', '--project=races'], {
		cwd: ROOT,
		env: { ...playwrightEnv, E2E_GATEWAY_SIMULATOR_URL: GATEWAY_SIMULATOR },
		stdio: 'inherit',
	});
	const duplicates = spawnSync(
		'node',
		['scripts/assert-no-duplicates.mjs', ...(pullThePlug ? ['--after-drill'] : [])],
		{ cwd: ROOT, env, stdio: 'inherit' },
	);
	return (races.status ?? 1) || (duplicates.status ?? 1);
}
const twoCopiesStatus = twoCopies ? await twoCopiesRound() : 0;

if (keep) {
	process.stdout.write('Stack left running. Press Ctrl+C to stop.\n');
	await new Promise(() => {});
}
stopAll();
process.exit(testsStatus || gatewayStatus || twoCopiesStatus);
