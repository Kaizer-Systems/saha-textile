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
 *   pnpm e2e:stack -- --slow-pages=4   every page's CPU slowed four times through the DevTools protocol
 *                                      (e2e/stack/slow-pages.mjs), as a CI runner's shared cores slow it: for a case
 *                                      that fails only there. With any other flag, and with spec paths
 *
 * Everything lands in `saha_textile_e2e` (or the database `E2E_DATABASE` names, which must end in
 * `_e2e`) and the `products_e2e` search index (or the one `E2E_SEARCH_INDEX` names, which must end the same
 * way), never in the working database. The test
 * administrator is created fresh on every run and its generated password passes to Playwright
 * through the environment. `--serve` and `--keep` print it, because the only reason to leave a stack up is to
 * sign in to it; it dies with that throwaway database.
 *
 * Where the stack listens is a setting too, so a whole run in any mode can stand beside servers already running on
 * this computer. Each part is `https://localhost:<port>`; unset, a run uses the ports of the local servers, as CI does:
 *
 *   E2E_API_URL                  the API (or its copies' front)                       https://localhost:4000
 *   E2E_BASE_URL                 the shop, as a browser reaches it (the TLS proxy)    https://localhost:4200
 *   E2E_ADMIN_URL                the admin                                            https://localhost:4300
 *   E2E_STOREFRONT_PORT          the shop's server behind the proxy                   4210
 *   E2E_API_COPY_PORTS           --two-copies: each API copy's own port               4101,4102
 *   E2E_STOREFRONT_COPY_PORTS    --two-copies: each storefront copy's own port        4211,4212
 *   E2E_GATEWAY_SIMULATOR_PORT   the gateway round's simulator                        4736
 *
 * What the stack's parts print is thrown away, unless `E2E_STACK_LOGS` names a folder: then each part (the API or each
 * of its copies, each worker, the storefront, the fronts, the admin) writes what it prints to a file of its own there,
 * `<part>.log`, for reading what a server said when a browser test failed.
 *
 * The built apps follow them without a rebuild: the API's own port and CORS list, the shop server's injected public
 * settings and the `/config.json` the TLS proxy answers (as the edge does on a server), the built admin's
 * `config.json`, the gateways' and the mailbox's return addresses, and the three addresses Playwright reads
 * (e2e/support.ts). A run on ports of its own belongs in a checkout of its own (a worktree) with a database and a
 * search index of its own: the build writes each app's `dist`, which is what local servers started from this folder
 * serve.
 *
 *   E2E_API_URL=https://localhost:4100 E2E_BASE_URL=https://localhost:4260 E2E_ADMIN_URL=https://localhost:4310 \
 *   E2E_STOREFRONT_PORT=4270 E2E_API_COPY_PORTS=4121,4122 E2E_STOREFRONT_COPY_PORTS=4271,4272 \
 *   E2E_GATEWAY_SIMULATOR_PORT=4746 E2E_DATABASE=saha_textile_own_e2e E2E_SEARCH_INDEX=products_own_e2e \
 *   pnpm e2e:stack -- --two-copies
 *
 * A whole run (no spec, project or Playwright flag named) starts Playwright once for each step of the order that
 * `dependencies` gives the projects in playwright.config.ts: the shop and the sign-in, then the admin, then the specs
 * that must not run beside it. The order is all those projects need of each other, while Playwright by itself also
 * leaves out every project behind a red one, and with it what those would have said. Here each step runs whatever the
 * one before it said, and one red step makes the run red. Only without a signed-in administrator do the admin's steps
 * not run. Each step keeps its traces and pictures in a folder of its own under `node_modules/.cache/playwright` (or
 * `E2E_OUTPUT`).
 *
 * The specs that pay at a gateway (GATEWAY_SPECS) run once more at the end, in the gateway round: the API restarts on
 * CCAvenue's and PayPal's test settings with the gateway simulator's test-only redirect (packages/gateway-simulator),
 * whose stand-in Gmail also gives the Contact Us race its mailbox, so
 * every other spec keeps a stack with no gateway keys. A whole run has the round; a named run has it when it names one
 * of those specs.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { testDatabaseUri } from '../../scripts/secrets/test-login.mjs';
import { pullPlugs } from '../../scripts/test-support/plug-puller.mjs';
import { takenPorts } from '../../scripts/test-support/taken-ports.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DATABASE = process.env.E2E_DATABASE ?? 'saha_textile_e2e';
if (!DATABASE.endsWith('_e2e')) throw new Error(`E2E_DATABASE must end in _e2e: ${DATABASE}`);
const SEARCH_INDEX = process.env.E2E_SEARCH_INDEX || 'products_e2e';
if (!SEARCH_INDEX.endsWith('_e2e')) throw new Error(`E2E_SEARCH_INDEX must end in _e2e: ${SEARCH_INDEX}`);
const ADMIN_EMAIL = 'e2e-admin@example.test';
/** A folder for what each part of the stack prints, or nothing: its output is then thrown away. */
const STACK_LOGS = process.env.E2E_STACK_LOGS ? resolve(process.env.E2E_STACK_LOGS) : null;

/** The local servers' own addresses, which a run uses unless its settings name others (and which CI uses). */
const LOCAL_SHOP_ORIGIN = 'https://localhost:4200';
const LOCAL_ADMIN_ORIGIN = 'https://localhost:4300';

/** One part's address from its setting: always this computer over HTTPS, so only the port is a choice. */
function originFrom(name, usual) {
	const origin = process.env[name] || usual;
	if (!/^https:\/\/localhost:\d{2,5}$/.test(origin))
		throw new Error(`${name} must be https://localhost:<port>: ${origin}`);
	return origin;
}

/** `count` ports from a comma-separated setting. */
function portsFrom(name, usual, count) {
	const ports = (process.env[name] || usual).split(',').map((port) => port.trim());
	if (ports.length !== count || !ports.every((port) => /^\d{2,5}$/.test(port)))
		throw new Error(
			`${name} must be ${count === 1 ? 'a port' : `${count} ports with a comma between`}: ${process.env[name]}`,
		);
	return ports;
}

const portOf = (origin) => new URL(origin).port;

const API_ORIGIN = originFrom('E2E_API_URL', 'https://localhost:4000');
/** The shop's own address in the stack: the TLS proxy in front of the storefront (or its copies' front). */
const SHOP_ORIGIN = originFrom('E2E_BASE_URL', LOCAL_SHOP_ORIGIN);
const ADMIN_ORIGIN = originFrom('E2E_ADMIN_URL', LOCAL_ADMIN_ORIGIN);
const [STOREFRONT_PORT] = portsFrom('E2E_STOREFRONT_PORT', '4210', 1);
const GATEWAY_SPECS = ['e2e/gift-cards.admin.spec.ts', 'e2e/pay-at-gateway.admin.spec.ts'];
/** The gateway simulator for the gateway round (4734, its default, is often taken by a local audit stack). */
const GATEWAY_SIMULATOR = `http://127.0.0.1:${portsFrom('E2E_GATEWAY_SIMULATOR_PORT', '4736', 1)[0]}`;

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const keep = args.includes('--keep');
const serveOnly = args.includes('--serve');
const speed = args.includes('--speed');
const twoCopies = args.includes('--two-copies');
const pullThePlug = args.includes('--pull-the-plug');
if (pullThePlug && !twoCopies) throw new Error('--pull-the-plug needs --two-copies: a part with one copy just stops.');
/** `--slow-pages=<rate>`: how many times slower every page's CPU runs (e2e/stack/slow-pages.mjs); null without it. */
const SLOW_PAGES = /^--slow-pages=(.*)$/;
const slowPagesFlag = args.find((arg) => SLOW_PAGES.test(arg));
const slowPages = slowPagesFlag ? SLOW_PAGES.exec(slowPagesFlag)[1] : null;
if (slowPages !== null && !(Number(slowPages) > 1))
	throw new Error(`--slow-pages needs a rate above 1, as in --slow-pages=4: ${slowPagesFlag}`);
const OWN_FLAGS = new Set(['--keep', '--serve', '--speed', '--two-copies', '--pull-the-plug']);
const playwrightArgs = args.filter((arg) => !OWN_FLAGS.has(arg) && !SLOW_PAGES.test(arg));
/** With --two-copies: each API copy's own HTTPS port behind the API's, each storefront copy's behind STOREFRONT_PORT. */
const API_COPY_PORTS = portsFrom('E2E_API_COPY_PORTS', '4101,4102', 2);
const STOREFRONT_COPY_PORTS = portsFrom('E2E_STOREFRONT_COPY_PORTS', '4211,4212', 2);
const API_COPIES = API_COPY_PORTS.map((port) => `https://localhost:${port}`);

const listening = [
	portOf(API_ORIGIN),
	portOf(SHOP_ORIGIN),
	portOf(ADMIN_ORIGIN),
	STOREFRONT_PORT,
	new URL(GATEWAY_SIMULATOR).port,
	...(twoCopies ? [...API_COPY_PORTS, ...STOREFRONT_COPY_PORTS] : []),
];
if (new Set(listening).size !== listening.length)
	throw new Error(`Two parts of the stack were given the same port: ${listening.join(', ')}`);
// Another run's server on the other of localhost's two addresses would not stop this one from starting: its pages would.
const taken = await takenPorts(listening);
if (taken.length > 0) throw new Error(`Something already answers on this run's ports: ${taken.join(', ')}`);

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

/** The browser origins the stack's API answers: the listed ones, the local shop and admin replaced by the run's own. */
function corsOrigins(listed) {
	const others = (listed ?? '')
		.split(',')
		.map((origin) => origin.trim())
		.filter((origin) => origin && origin !== LOCAL_SHOP_ORIGIN && origin !== LOCAL_ADMIN_ORIGIN);
	return [...new Set([SHOP_ORIGIN, ADMIN_ORIGIN, ...others])].join(',');
}

const env = {
	...process.env,
	MONGODB_DB_NAME: DATABASE,
	MONGODB_URI: DATABASE_URI,
	MONGODB_USERNAME: '',
	MONGODB_PASSWORD: '',
	MEILISEARCH_INDEX: SEARCH_INDEX,
	// The API listens where the run says (each copy on its own port, with --two-copies) and answers the run's own shop
	// and admin: the settings file's list, with the local shop's and admin's places taken by this run's.
	PORT: portOf(API_ORIGIN),
	CORS_ALLOWED_ORIGINS: corsOrigins(process.env.CORS_ALLOWED_ORIGINS),
	OTP_LOCAL_FIXED_CODE: process.env.OTP_LOCAL_FIXED_CODE || '123456',
	NOTIFICATION_PROVIDER: 'console',
	// The settings file's key adds mail to the shop's real Inbox: no run ever gets it. The simulator brings its own.
	GOOGLE_CONTACT_MAIL_KEY: '',
	CONTACT_MAIL_ADDRESS: '',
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

/** Where a part's output goes: nowhere, or its own file in the folder `E2E_STACK_LOGS` names (added to across starts). */
function outputOf(label) {
	if (!STACK_LOGS) return 'ignore';
	mkdirSync(STACK_LOGS, { recursive: true });
	const file = openSync(resolve(STACK_LOGS, `${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.log`), 'a');
	return ['ignore', file, file];
}

function start(label, command, commandArgs, options = {}) {
	const child = spawn(command, commandArgs, { cwd: ROOT, env, stdio: outputOf(label), ...options });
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
// Home's blog section and the blog pages need live posts; their covers are made here, so no page waits for the worker.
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

/** The API (or, with --two-copies, each copy on its own port behind the front on the API's); the running processes. */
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

/**
 * The public settings each built app reads at its start, with this run's addresses. Nothing is rebuilt for them: on a
 * server the edge answers `/config.json` and the shop's server gets the same JSON injected, and so it is here.
 */
function publicConfig(builtFile, addresses) {
	const built = JSON.parse(readFileSync(resolve(ROOT, builtFile), 'utf8'));
	return `${JSON.stringify({ ...built, ...addresses }, null, '\t')}\n`;
}

/** The shop's `/config.json`, answered by the TLS proxy: the storefront's own server would cut it to the built size. */
const shopConfig = publicConfig('apps/storefront/dist/analog/public/config.json', {
	apiUrl: API_ORIGIN,
	siteUrl: SHOP_ORIGIN,
});
/** What every storefront copy is started with: the same public settings for its server side, and the admin that may frame its previews. */
const storefrontEnv = {
	SAHA_TEXTILE_PUBLIC_CONFIG: JSON.stringify({ apiUrl: API_ORIGIN, siteUrl: SHOP_ORIGIN }),
	ADMIN_ORIGIN,
};
// The admin is served from its build folder as it is, so its file there is the one that has to name this run.
const adminConfigFile = 'apps/admin/dist/config.json';
const adminConfig = publicConfig(adminConfigFile, { apiUrl: API_ORIGIN, adminUrl: ADMIN_ORIGIN, siteUrl: SHOP_ORIGIN });
if (readFileSync(resolve(ROOT, adminConfigFile), 'utf8') !== adminConfig)
	writeFileSync(resolve(ROOT, adminConfigFile), adminConfig);

let apis = startApis('API');
if (twoCopies) {
	start('API copies front', 'node', ['e2e/stack/copies-proxy.mjs', portOf(API_ORIGIN), ...API_COPY_PORTS]);
	for (const index of [1, 2])
		copyOf(`Worker, copy ${index}`, () =>
			start(`Worker, copy ${index}`, 'node', ['dist/worker.js'], { cwd: resolve(ROOT, 'apps/api') }),
		);
	STOREFRONT_COPY_PORTS.forEach((port, index) =>
		copyOf(`Storefront, copy ${index + 1}`, () =>
			start(`Storefront, copy ${index + 1}`, 'node', ['dist/analog/server/index.mjs'], {
				cwd: resolve(ROOT, 'apps/storefront'),
				env: { ...env, ...storefrontEnv, PORT: port },
			}),
		),
	);
	start('Storefront copies front', 'node', ['e2e/stack/copies-proxy.mjs', STOREFRONT_PORT, ...STOREFRONT_COPY_PORTS]);
} else {
	// One worker, as a server has: what the API only writes down (a search word's products to index again, a letter to
	// send, a photo's sizes to make) is done by it.
	start('Worker', 'node', ['dist/worker.js'], { cwd: resolve(ROOT, 'apps/api') });
	start('Storefront', 'node', ['dist/analog/server/index.mjs'], {
		cwd: resolve(ROOT, 'apps/storefront'),
		env: { ...env, ...storefrontEnv, PORT: STOREFRONT_PORT },
	});
}
start('TLS proxy', 'node', [
	'e2e/stack/tls-proxy.mjs',
	'certs/localhost-key.pem',
	'certs/localhost-cert.pem',
	STOREFRONT_PORT,
	portOf(SHOP_ORIGIN),
	shopConfig,
]);
start(
	'Admin',
	'pnpm',
	['exec', 'vite', 'preview', '--host', 'localhost', '--port', portOf(ADMIN_ORIGIN), '--strictPort'],
	{ cwd: resolve(ROOT, 'apps/admin') },
);

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
await waitFor('API', `${API_ORIGIN}/health`);
for (const copy of twoCopies ? API_COPIES : []) await waitFor('API copy', `${copy}/health`);
await waitFor('Storefront', `${SHOP_ORIGIN}/en`);
await waitFor('Admin', `${ADMIN_ORIGIN}/`);
delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;

const playwrightEnv = {
	...env,
	E2E_PRODUCTION_BUILDS: '1',
	E2E_ADMIN_EMAIL: ADMIN_EMAIL,
	E2E_ADMIN_PASSWORD: adminPassword,
	// Where the specs find each part (e2e/support.ts, playwright.config.ts) and which database they prepare rows in.
	E2E_API_URL: API_ORIGIN,
	E2E_BASE_URL: SHOP_ORIGIN,
	E2E_ADMIN_URL: ADMIN_ORIGIN,
	E2E_DATABASE: DATABASE,
	...(twoCopies ? { E2E_API_COPIES: API_COPIES.join(',') } : {}),
	// Playwright's own processes only: the stack's servers run at their own speed.
	...(slowPages
		? {
				E2E_SLOW_PAGES: slowPages,
				NODE_OPTIONS: `${env.NODE_OPTIONS} --import ${pathToFileURL(resolve(ROOT, 'e2e/stack/slow-pages.mjs')).href}`,
			}
		: {}),
};

/** The stack stays up for a person, or for specs run against it one at a time; how to sign in is printed with it. */
async function leaveRunning(line) {
	process.stdout.write(`${line} Press Ctrl+C to stop.\n`);
	process.stdout.write(`E2E_ADMIN_EMAIL=${ADMIN_EMAIL}\nE2E_ADMIN_PASSWORD=${adminPassword}\n`);
	await new Promise(() => {});
}
if (serveOnly) await leaveRunning(`Stack is up on ${DATABASE}.`);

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
/** Where Playwright keeps what a red case leaves; `part` is the folder of one step, so a later step clears only its own. */
const tracesOf = (part) =>
	resolve(ROOT, process.env.E2E_OUTPUT ?? 'node_modules/.cache/playwright', ...(part ? [part] : []));

/** One Playwright run of the browser suite. */
const playwrightRun = (runArgs, part) =>
	runToEnd(
		'pnpm',
		// Under the drill a request can be cut when its copy is killed, as on a server; the retry finds another copy.
		['exec', 'playwright', 'test', ...(pullThePlug ? ['--retries=2'] : []), ...runArgs],
		{ env: { ...playwrightEnv, E2E_OUTPUT: tracesOf(part) } },
	);

/** The projects in the order their `dependencies` give: a step holds every project whose earlier ones all came before. */
function stepsOf(projects) {
	const steps = [];
	const placed = new Set();
	let left = projects;
	while (left.length) {
		const step = left.filter((project) => (project.dependencies ?? []).every((name) => placed.has(name)));
		if (!step.length)
			throw new Error(`These projects wait for each other: ${left.map(({ name }) => name).join(', ')}`);
		steps.push(step.map(({ name }) => name));
		for (const { name } of step) placed.add(name);
		left = left.filter((project) => !step.includes(project));
	}
	return steps;
}

/** The whole browser suite, step by step (the comment at the top says why); its exit status. */
async function wholeSuite() {
	// The settings list the races' project only when the copies are named.
	if (twoCopies) process.env.E2E_API_COPIES = playwrightEnv.E2E_API_COPIES;
	const { default: settings } = await import('../../playwright.config.ts');
	/** The administrator's session, written by `admin.setup.ts` in the first step (`ADMIN_STATE` in e2e/support.ts). */
	const adminState = resolve(ROOT, 'node_modules/.cache/playwright/admin-state.json');
	rmSync(adminState, { force: true });
	const steps = stepsOf(settings.projects);
	const red = [];
	let status = 0;
	for (const [index, names] of steps.entries()) {
		const said = names.join(', ');
		if (index && !existsSync(adminState)) {
			process.stdout.write(
				`> Browser suite: the test administrator is not signed in, so this did not run: ${said}\n`,
			);
			continue;
		}
		process.stdout.write(`> Browser suite, step ${index + 1} of ${steps.length}: ${said}\n`);
		const stepStatus = await playwrightRun(
			['--no-deps', ...names.map((name) => `--project=${name}`)],
			index ? names.join('-') : '',
		);
		if (stepStatus) red.push(said);
		status ||= stepStatus;
	}
	process.stdout.write(
		red.length ? `> Browser suite: red in ${red.join(' · ')}\n` : `> Browser suite: every step passed\n`,
	);
	return status;
}

const testsStatus = await (playwrightArgs.length ? playwrightRun(playwrightArgs, '') : wholeSuite());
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
		...mailSettingsFor(API_ORIGIN, ADMIN_ORIGIN),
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
	// One worker: each spec makes sure of the books, the bank and the gateway first, and two at once would make them twice.
	const round = spawnSync(
		'pnpm',
		['exec', 'playwright', 'test', ...GATEWAY_SPECS, '--project=admin', '--workers=1'],
		{
			cwd: ROOT,
			env: {
				...playwrightEnv,
				E2E_GATEWAY_SIMULATOR_URL: GATEWAY_SIMULATOR,
				E2E_OUTPUT: tracesOf('gateway-round'),
			},
			stdio: 'inherit',
		},
	);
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
		env: { ...playwrightEnv, E2E_GATEWAY_SIMULATOR_URL: GATEWAY_SIMULATOR, E2E_OUTPUT: tracesOf('races') },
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

if (keep) await leaveRunning('Stack left running.');
stopAll();
process.exit(testsStatus || gatewayStatus || twoCopiesStatus);
