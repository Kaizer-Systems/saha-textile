/**
 * Copies for every part (droplet brief R2-C) and memory fitted to each server (SC2, load test L-01, L-07): the counts a
 * layout may write, the compose file's copies, each container's ceiling from the server's size, and a layout whose
 * parts and copies do not fit refused before it runs.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { renderCompose } from './layout/compose.mjs';
import { defaultLayout, emitLayout, loadLayout, validateLayout } from './layout/layout.mjs';
import {
	FIXED_MB,
	MEMORY_SIZES,
	amount,
	copiesThatFit,
	cpusOfSize,
	describeMemory,
	layoutMemory,
	serverMemory,
	sizeRow,
} from './layout/memory.mjs';
import { PARTS, copiesOf } from './layout/parts.mjs';
import { buildPlan, describePlan } from './layout/plan.mjs';
import { ROOT } from './plan-layout.mjs';

const PART_FILES = join(ROOT, 'docker/production/parts');
const part = (name) => readFileSync(join(PART_FILES, `${name}.yaml`), 'utf8');
/** A layout file's object with one server. */
const one = (server, copies) => ({
	version: 1,
	environment: 'production',
	servers: { 'one-1': { region: 'blr1', ...server } },
	...(copies ? { copies } : {}),
});
const FULL = ['mongo', 'redis', 'search', 'api', 'worker', 'shop', 'admin'];
const problems = (raw) => validateLayout(raw).problems.join('\n');

test('copies for every part: each within its own counts, today at today’s counts', () => {
	const { layout } = validateLayout(
		one({ size: 'g-8vcpu-32gb', parts: FULL }, { admin: 2, worker: 2, api: 2, shop: 1, mongo: 1, portal: 1 }),
	);
	assert.ok(layout);
	assert.deepEqual(layout.copies, { api: 2, shop: 1, admin: 2, worker: 2, mongo: 1, portal: 1 });
	assert.equal(copiesOf(layout.copies, 'redis'), 1);
	assert.equal(copiesOf({}, 'shop'), 2);
	// The file as the console writes it: the API and the shop first, then the others in the parts' order.
	assert.match(
		emitLayout(layout),
		/\ncopies:\n {2}api: 2\n {2}shop: 1\n {2}mongo: 1\n {2}worker: 2\n {2}admin: 2\n {2}portal: 1\n/,
	);
	const refusals = [
		[{ edge: 1 }, 'copies: leave edge out; every server that serves a public host runs one edge.'],
		[{ worker: 5 }, 'copies.worker must be a whole number from 1 to 4.'],
		[{ admin: 0 }, 'copies.admin must be a whole number from 1 to 4.'],
		[{ mongo: 2 }, 'copies.mongo must be 1, 3 or 5.'],
		[{ search: 4 }, 'copies.search must be a whole number from 1 to 3.'],
		[{ worker: '2' }, 'copies.worker must be a whole number from 1 to 4.'],
		[{ console: 2 }, 'copies.console is always 1: the Release Console keeps its own database, so it runs once.'],
		[{ portal: 3 }, 'copies.portal is always 1: the developer portal is a tool, not customer traffic.'],
	];
	for (const [copies, words] of refusals)
		assert.equal(problems(one({ size: 's-4vcpu-8gb', parts: FULL }, copies)), words);
	// The database's copies are its members: the file takes 3 or 5, and the plan check counts their servers.
	assert.equal(problems(one({ size: 's-4vcpu-8gb', parts: FULL }, { mongo: 3 })), '');
	// So are the search copies, one per server (F-MEILI).
	assert.equal(problems(one({ size: 's-4vcpu-8gb', parts: FULL }, { search: 2 })), '');
	// And Redis's standbys, with three Sentinels the plan places (redis-copies counts the servers).
	assert.equal(problems(one({ size: 's-4vcpu-8gb', parts: FULL }, { redis: 2 })), '');
	assert.equal(PARTS.edge.copies.fixed, 'every server that serves a public host runs one edge');
});

test('the compose file runs each part’s copies; the worker reports ready and stops within its grace', () => {
	const layout = /** @type {import('./layout/layout.mjs').Layout} */ (
		validateLayout(one({ size: 'g-8vcpu-32gb', parts: FULL }, { admin: 2, worker: 3, shop: 4, api: 3 })).layout
	);
	const plan = buildPlan(layout);
	const compose = renderCompose(plan.servers[0], { copies: layout.copies, root: ROOT });
	const scale = (service) => new RegExp(`\\n {2}${service}:\\n[\\s\\S]*?\\n {4}scale: (\\d+)\\n`).exec(compose)?.[1];
	assert.deepEqual(['api', 'worker', 'storefront', 'admin'].map(scale), ['3', '3', '4', '2']);
	const worker = compose.split(/^ {2}worker:$/m)[1].split(/^ {2}\w/m)[0];
	assert.match(worker, /^ {4}stop_grace_period: 90s$/m);
	// Its own check asks whether it takes jobs, and ends it when it gives no answer at all: that needs a first process of
	// its own, the restart rule, and longer than the two questions it may ask.
	assert.match(worker, /^ {4}init: true$/m);
	assert.match(compose, /^x-hardened: &hardened\n {2}restart: unless-stopped$/m);
	assert.match(compose, /^x-app: &app\n {2}<<: \*hardened$/m);
	assert.match(worker, /^ {4}<<: \*app$/m);
	assert.match(worker, /^ {6}test: \['CMD', 'worker-health'\]$/m);
	const check = readFileSync(join(ROOT, 'docker/images/worker-health.sh'), 'utf8');
	const wait = Number(/wget -q -T (\d+) -O \/dev\/null "http:\/\/127\.0\.0\.1:4001\/health\/\$1"/.exec(check)?.[1]);
	assert.match(check, /^\tanswers ready$/m);
	assert.ok(2 * wait < Number(/^ {6}timeout: (\d+)s$/m.exec(worker)?.[1]), 'the check is cut off before its answers');
	const [stopAt, endAt] = ['STOP_AT', 'END_AT'].map((name) =>
		Number(new RegExp(`^${name}=(\\d+)$`, 'm').exec(check)?.[1]),
	);
	assert.ok(stopAt > 0 && endAt > stopAt, 'it is told to stop before it is ended');
	assert.doesNotMatch(compose, /disable: true/);
	// The shop's own drain ends within 30 s, inside its 35 s grace.
	assert.match(
		compose,
		/\n {2}storefront:\n[\s\S]*?NITRO_SHUTDOWN_TIMEOUT: '30000'\n[\s\S]*?stop_grace_period: 35s\n/,
	);
	for (const [service, grace] of [
		['mongo', '60s'],
		['redis', '30s'],
		['meilisearch', '30s'],
		['api', '35s'],
		['storefront', '35s'],
		['admin', '10s'],
		['edge', '30s'],
	])
		assert.match(compose, new RegExp(`\\n {2}${service}:\\n[\\s\\S]*?stop_grace_period: ${grace}\\n`), service);
	// A change of copies is a change the plan names.
	const previous = defaultLayout('production');
	const changes = buildPlan(layout, { previous }).changes.filter((change) => change.kind === 'copies');
	assert.deepEqual(
		changes.map((change) => change.words),
		['shop: 2 → 4 copies.', 'admin: 1 → 2 copies.', 'api: 2 → 3 copies.', 'worker: 1 → 3 copies.'],
	);
});

test('memory fitted to today’s servers: production on 8 GB, staging and development on 4 GB, tools on 1 GB', () => {
	const [production] = layoutMemory(defaultLayout('production'));
	assert.equal(production.fits, true);
	// The scaler's 96 MB come out of search's figure beside the apps (lead, 19 Dec): MongoDB keeps its load-tested
	// 2.25 GB and 1.5 GB cache, and no app copy changes.
	assert.deepEqual(production.settings, {
		MONGO_MEMORY: '2304m',
		MONGO_CACHE_GB: '1.5',
		REDIS_MEMORY: '256m',
		REDIS_MAXMEMORY: '192mb',
		SEARCH_MEMORY: '416m',
		SEARCH_INDEXING_BYTES: String(208 * 1024 * 1024),
		API_MEMORY: '512m',
		WORKER_MEMORY: '1024m',
		WORKER_CPUS: '2',
		SHOP_MEMORY: '640m',
		SHOP_HEAP_MB: '384',
	});
	assert.equal(
		describeMemory(production),
		// Counted at the scaling maximum (3 shop, 3 API copies: production scales them from the first day).
		'mongo 2.25 GB (cache 1.5 GB), redis 256 MB, search 416 MB, api 3 × 512 MB, worker 1 GB, shop 3 × 640 MB (heap 384 MB), admin 64 MB, edge 128 MB, scaler 96 MB: 7.56 GB of 7.56 GB',
	);
	assert.deepEqual(defaultLayout('production').copies, { api: 2, shop: 2 });
	for (const environment of ['staging', 'development']) {
		// One of each: a worker that prints and makes photos leaves no room for a second copy on 4 GB.
		assert.deepEqual(defaultLayout(environment).copies, { api: 1, shop: 1 }, environment);
		const [memory] = layoutMemory(defaultLayout(environment));
		assert.equal(memory.fits, true, environment);
		assert.equal(
			describeMemory(memory),
			'mongo 1 GB (cache 0.5 GB), redis 192 MB, search 224 MB, api 544 MB, worker 1.09 GB, shop 416 MB (heap 224 MB), admin 64 MB, edge 128 MB, scaler 96 MB: 3.72 GB of 3.75 GB',
		);
		assert.equal(memory.settings.MONGO_CACHE_GB, '0.5');
		assert.equal(memory.settings.WORKER_CPUS, '1');
		// The ceilings add up to the memory, less what is lost where each is rounded down to 32 MB, and never more.
		const lost = memory.usableMb - memory.ceilings.reduce((sum, item) => sum + item.mb * item.copies, 0);
		assert.ok(lost >= 0 && lost < 3 * 32, String(lost));
	}
	const [tools] = layoutMemory(defaultLayout('tools'));
	assert.equal(tools.fits, true);
	assert.deepEqual(tools.settings, {});
	assert.match(
		describePlan(buildPlan(defaultLayout('production')), { today: 'x' }).join('\n'),
		/\n {4}memory: mongo 2\.25 GB[\s\S]*\n {4}scaling: shop 2 to 3 \(on\), api 2 to 3 \(on\)/,
	);
});

test('the part files read every fitted ceiling from release.env, with production’s figures as the default', () => {
	const [production] = layoutMemory(defaultLayout('production'));
	const text = ['mongo', 'redis', 'search', 'api', 'worker', 'shop'].map(part).join('\n');
	for (const [name, value] of Object.entries(production.settings)) {
		assert.ok(text.includes(`\${${name}:-${value}}`), `${name} defaults to ${value} in the part files`);
	}
	// The same lines in today's compose file (a test elsewhere keeps it word for word).
	const compose = readFileSync(join(ROOT, 'docker/production/compose.yaml'), 'utf8');
	for (const name of Object.keys(production.settings)) assert.ok(compose.includes(`\${${name}:-`), name);
	// The fixed ceilings are the part files' own.
	const limit = (name, service) =>
		new RegExp(`\\n {2}${service}:\\n[\\s\\S]*?mem_limit: (?:\\$\\{CONSOLE_MEMORY:-)?(\\d+)m`).exec(
			part(name),
		)?.[1];
	assert.deepEqual(
		{
			admin: limit('admin', 'admin'),
			edge: limit('edge', 'edge'),
			link: limit('link', 'link'),
			portal: limit('portal', 'portal'),
			'portal-service': limit('portal', 'portal-service'),
			'portal-tunnel': limit('portal', 'portal-tunnel'),
			console: limit('console', 'console'),
			'console-tunnel': limit('console', 'console-tunnel'),
			scaler: limit('scaler', 'scaler'),
			'redis-sentinel': limit('sentinel', 'redis-sentinel'),
		},
		Object.fromEntries(Object.entries(FIXED_MB).map(([name, mb]) => [name, String(mb)])),
	);
});

test('a layout whose parts and copies do not fit is refused before it runs, with the figures', () => {
	// The whole stack on 4 GB has room for one shop and one API copy, not two; on 8 GB for 3 and 3, not 4. Production's
	// shop and API scale from the first day up to 3, so they are counted at 3.
	const staging = (copies) => ({ ...one({ size: 's-2vcpu-4gb', parts: FULL }, copies), environment: 'staging' });
	assert.equal(
		problems(staging()),
		'Server one-1 (s-2vcpu-4gb) cannot hold its parts with these copies: admin 64 MB, edge 128 MB, scaler 96 MB, mongo 1 GB, redis 192 MB, search 224 MB, api 2 × 512 MB, worker 1 GB, shop 2 × 384 MB need 4.44 GB, and it has 3.75 GB once 256 MB is kept for the system. On 4 GB there is room for one shop, one API and one worker; what is asked for needs a server of 8 GB. Run fewer copies, move a part, or give it a bigger size.',
	);
	assert.equal(
		problems(one({ size: 's-2vcpu-4gb', parts: FULL })),
		'Server one-1 (s-2vcpu-4gb) cannot hold its parts with these copies: admin 64 MB, edge 128 MB, scaler 96 MB, mongo 1 GB, redis 192 MB, search 224 MB, api 3 × 512 MB, worker 1 GB, shop 3 × 384 MB need 5.31 GB, and it has 3.75 GB once 256 MB is kept for the system. On 4 GB there is room for one shop, one API and one worker; what is asked for needs a server of 8 GB. Run fewer copies, move a part, or give it a bigger size. Counted at its scaling maximum: api 3, shop 3 (scaling.parts).',
	);
	assert.equal(
		problems({
			...one({ size: 's-2vcpu-4gb', parts: FULL }, { shop: 1, api: 1 }),
			scaling: { parts: { shop: { mode: 'off' }, api: { mode: 'watch' } } },
		}),
		'',
	);
	assert.equal(problems(one({ size: 's-4vcpu-8gb', parts: FULL }, { shop: 3 })), '');
	assert.match(
		problems(one({ size: 's-2vcpu-4gb', parts: FULL }, { admin: 2, worker: 2 })),
		/: admin 2 × 64 MB, edge 128 MB,[\s\S]*worker 2 × 1 GB/,
	);
	assert.equal(problems(staging({ shop: 1, api: 1 })), '');
	assert.match(
		problems(one({ size: 's-4vcpu-8gb', parts: FULL }, { shop: 4 })),
		/On 8 GB there is room for three shop, three API and one worker; what is asked for needs a server of 16 GB\./,
	);
	assert.equal(problems(one({ size: 's-4vcpu-8gb', parts: FULL }, { shop: 3, api: 3 })), '');
	assert.match(problems(one({ size: 's-4vcpu-8gb', parts: FULL }, { shop: 3, api: 4 })), /cannot hold its parts/);
	// A size that names no memory cannot be fitted.
	assert.equal(
		problems(one({ size: 'c-2', parts: ['shop'] })),
		"Server one-1: its size c-2 names no memory (write one such as s-4vcpu-8gb), so its parts' memory cannot be fitted.",
	);
	// Data parts alone on too small a server; the fixed parts alone (console and shop on 1 GB).
	assert.match(
		problems(one({ size: 's-1vcpu-512mb-10gb', parts: ['console'] })),
		/console 512 MB, console-tunnel 80 MB.* On 512 MB not even one copy of each part fits; what is asked for needs a server of 1 GB\./,
	);
	// A worker alone, which 1 GB can't hold.
	assert.match(
		problems(one({ size: 's-1vcpu-1gb', parts: ['worker'] })),
		/On 1 GB not even one copy of each part fits; what is asked for needs a server of 2 GB\./,
	);
	// No layout may ask for more than four copies of a part; a count above that, asked of the planner itself, reads as a figure.
	assert.ok(['shop', 'api', 'worker'].every((name) => Math.max(...PARTS[name].copies.counts) === 4));
	const many = (parts, copies) =>
		serverMemory({ size: 's-8vcpu-16gb', parts }, { copies, edge: false, link: false }).problem;
	assert.match(many(['api'], { api: 40 }), / On 16 GB there is room for \d+ API; what is asked for needs /);
	assert.match(many(['shop', 'api'], { shop: 40, api: 1 }), / there is room for \d+ shop and one API; /);
	// The live release's layout is read as it ran.
	assert.ok(validateLayout(one({ size: 's-2vcpu-4gb', parts: FULL }, { shop: 3 }), { fit: false }).layout);
	// Every example layout fits.
	for (const name of ['apart', 'grouped', 'api-with-database', 'one-server']) {
		const { layout, problems: found } = loadLayout({
			root: ROOT,
			environment: 'production',
			file: join(ROOT, 'docker/production/layouts/examples', `${name}.yaml`),
		});
		assert.deepEqual(found, [], name);
		assert.ok(layout, name);
	}
	// A plan made from a layout that was never fitted says so for the server.
	const unfitted = /** @type {import('./layout/layout.mjs').Layout} */ (
		validateLayout(one({ size: 's-2vcpu-4gb', parts: FULL }, { shop: 3 }), { fit: false }).layout
	);
	assert.match(
		describePlan(buildPlan(unfitted), { today: 'x' }).join('\n'),
		/\n {4}memory: Server one-1 \(s-2vcpu-4gb\) cannot hold/,
	);
});

test('what fits instead: the most copies in all, then the most even, then the shop’s first', () => {
	const room = (parts, copies, size = 's-2vcpu-4gb', link = true) =>
		copiesThatFit({ size, parts }, { copies, edge: true, link, scaler: true });
	const APPS = ['api', 'worker', 'shop'];
	assert.deepEqual(room(APPS, { shop: 2, api: 2 }), { shop: 2, api: 2, worker: 1 });
	// Six copies beside the worker are three and three, never two and four; five are three of the shop and two of the API.
	assert.deepEqual(room(FULL, { shop: 4, api: 4 }, 's-4vcpu-8gb', false), { shop: 3, api: 3, worker: 1 });
	assert.deepEqual(room(APPS, { shop: 4, api: 4 }), { shop: 3, api: 2, worker: 1 });
	assert.deepEqual(room(['shop', 'api'], { shop: 4, api: 4 }, 's-1vcpu-2gb'), { shop: 3, api: 1 });
	// The link's 64 MB decide whether 2 GB hold a worker and an API copy.
	assert.deepEqual(room(['worker', 'api'], { api: 2 }, 's-1vcpu-2gb', false), { api: 1, worker: 1 });
	assert.equal(room(['worker', 'api'], { api: 2 }, 's-1vcpu-2gb'), null);
	assert.equal(room(FULL, { shop: 2, api: 2 }, 's-1vcpu-2gb'), null);
	assert.equal(room(APPS, {}, 'c-2'), null);
	// More than the largest size can hold.
	assert.match(
		serverMemory(
			{ name: 'big-1', size: 's-1vcpu-1gb', parts: ['worker'] },
			{ copies: { worker: 200 }, edge: false, link: false },
		).problem ?? '',
		/what is asked for needs more than one server\./,
	);
});

test('a server of its own: data parts share all of it; app parts grow, to twice their figure at most', () => {
	const db = serverMemory(
		{ name: 'db-1', size: 's-4vcpu-8gb', parts: ['mongo', 'redis', 'search'] },
		{ copies: {}, edge: false, link: true },
	);
	assert.equal(db.fits, true);
	// 8 GB less 448 MB for the system and 64 MB for the link, shared 2304 : 256 : 512.
	assert.deepEqual(
		db.ceilings.map((item) => [item.service, item.mb]),
		[
			['mongo', 5760],
			['redis', 640],
			['meilisearch', 1280],
			['link', 64],
		],
	);
	assert.equal(db.settings.MONGO_CACHE_GB, '3.75');
	const web = serverMemory(
		{ name: 'web-1', size: 's-2vcpu-4gb', parts: ['shop'] },
		{ copies: { shop: 2 }, edge: true, link: false },
	);
	assert.deepEqual(
		web.ceilings.map((item) => [item.service, item.copies, item.mb]),
		[
			['storefront', 2, 768],
			['edge', 1, 128],
		],
	);
	assert.equal(web.settings.SHOP_HEAP_MB, '448');
	// The worker on its own server takes all its CPUs, shared by its copies, half a CPU at least.
	const jobs = serverMemory(
		{ name: 'jobs-1', size: 's-4vcpu-8gb', parts: ['worker'] },
		{ copies: { worker: 3 }, edge: false, link: true },
	);
	assert.equal(jobs.settings.WORKER_CPUS, '1');
	const small = serverMemory(
		{ name: 'jobs-2', size: 's-1vcpu-4gb', parts: ['worker'] },
		{ copies: { worker: 3 }, edge: false, link: true },
	);
	assert.equal(small.settings.WORKER_CPUS, '0.5');
	const unnamed = serverMemory(
		{ name: 'jobs-3', size: 'g-8gb', parts: ['worker', 'api'] },
		{ copies: {}, edge: true, link: false },
	);
	assert.equal(unnamed.settings.WORKER_CPUS, '0.5');
	// The database alone on the smallest server: all of it, its cache two thirds in quarter GB steps; below its
	// figure it does not fit.
	const small1 = serverMemory(
		{ name: 'db-2', size: 's-1vcpu-1gb', parts: ['mongo'] },
		{ copies: {}, edge: false, link: false },
	);
	assert.deepEqual([small1.ceilings[0].mb, small1.settings.MONGO_CACHE_GB], [832, '0.5']);
	const tiny = serverMemory(
		{ name: 'db-3', size: 's-1vcpu-512mb-10gb', parts: ['mongo'] },
		{ copies: {}, edge: false, link: false },
	);
	assert.equal(tiny.fits, false);
	assert.match(tiny.problem ?? '', /mongo 384 MB need 384 MB, and it has 320 MB/);
	// No parts but fixed ones: nothing to fit.
	assert.deepEqual(
		serverMemory({ name: 't', size: 's-1vcpu-1gb', parts: ['portal'] }, { copies: {}, edge: false, link: false })
			.settings,
		{},
	);
});

test('an API copy has 512 MB at least and a worker 1 GB, whatever the server (measured; memory.mjs says with what)', () => {
	for (const { gb, perCopy } of MEMORY_SIZES) {
		assert.ok(perCopy.api >= 512, `api on ${gb} GB`);
		assert.ok(perCopy.worker >= 1024, `worker on ${gb} GB`);
	}
});

test('the table: sizes, vCPUs and amounts', () => {
	assert.equal(sizeRow(512).gb, 1);
	assert.equal(sizeRow(4096).gb, 4);
	assert.equal(sizeRow(6144).gb, 4);
	assert.equal(sizeRow(32768).gb, 16);
	assert.deepEqual(
		MEMORY_SIZES.map((row) => row.gb),
		[1, 2, 4, 8, 16],
	);
	assert.equal(cpusOfSize('s-4vcpu-8gb'), 4);
	assert.equal(cpusOfSize('c-2'), null);
	assert.equal(amount(736), '736 MB');
	assert.equal(amount(2560), '2.5 GB');
});
