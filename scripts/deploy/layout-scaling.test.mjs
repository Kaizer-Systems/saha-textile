/**
 * The layout's `scaling:` block (droplet brief SC3, SC6, SC7): each part's mode, counts and lines over the defaults,
 * the guards, timing, quiet hours, the window with no change, sale events and alerts, every one of them data; the
 * plan's words for it; the memory fit counting a part the scaler changes at its maximum; and the files a server's
 * release carries for it.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { defaultLayout, emitLayout, loadLayout, validateLayout } from './layout/layout.mjs';
import { layoutMemory } from './layout/memory.mjs';
import { buildPlan, describePlan } from './layout/plan.mjs';
import {
	SCALING_BY_ENVIRONMENT,
	SCALING_DEFAULTS,
	describeScaling,
	isTimeZone,
	peakCopies,
	readScaling,
	serverScaling,
} from './layout/scaling.mjs';
import { writeServerRelease } from './layout/split.mjs';
import { parseYaml } from './layout/yaml.mjs';
import { ROOT } from './plan-layout.mjs';

const FULL = ['mongo', 'redis', 'search', 'api', 'worker', 'shop', 'admin'];
/** A production layout file's object on one 8 GB server, with this scaling block. */
const file = (scaling, extra = {}) => ({
	version: 1,
	environment: 'production',
	servers: { 'one-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: FULL } },
	...(scaling === undefined ? {} : { scaling }),
	...extra,
});
const read = (scaling, extra) => validateLayout(file(scaling, extra));
const problems = (scaling, extra) => read(scaling, extra).problems.join('\n');

test('the defaults: production scales the shop and the API from the first day, staging and development watch', () => {
	const production = defaultLayout('production').scaling;
	assert.deepEqual(production.parts.shop, {
		mode: 'on',
		min: 2,
		max: 3,
		up: { p95Ms: 1000, forMin: 2, errorsPct: 1, errorsForMin: 1 },
		down: { p95Ms: 400, serverCpuPct: 35, forMin: 15 },
	});
	assert.deepEqual(production.parts.api, {
		mode: 'on',
		min: 2,
		max: 3,
		up: { p95Ms: 700, copyCpuPct: 85, forMin: 2 },
		down: { p95Ms: 250, copyCpuPct: 30, forMin: 15 },
	});
	// The worker stays one copy (its queue only alerts); the admin is left alone.
	assert.deepEqual(production.parts.worker, { mode: 'off', min: 1, max: 1, up: {}, down: {} });
	assert.equal(production.parts.admin.mode, 'off');
	assert.deepEqual(production.guards, SCALING_DEFAULTS.guards);
	assert.deepEqual(production.quiet, { from: '01:30', until: '06:30', zone: 'Asia/Kolkata', upOverP95Ms: 2000 });
	assert.deepEqual(production.noChange, { from: '02:00', until: '03:30' });
	assert.deepEqual(production.sale, { shopMin: 3, beforeMin: 30 });
	assert.deepEqual(production.timing, { afterUpMin: 5, afterDownMin: 15 });
	assert.deepEqual(production.alerts, { atMaxForMin: 10 });
	assert.equal(production.every, 30);
	for (const environment of ['staging', 'development']) {
		assert.equal(defaultLayout(environment).scaling.parts.shop.mode, 'watch', environment);
	}
	assert.deepEqual(SCALING_BY_ENVIRONMENT.tools, {});
	assert.equal(describeScaling(defaultLayout('tools').scaling), 'off');
	assert.equal(describeScaling(production), 'shop 2 to 3 (on), api 2 to 3 (on)');
	// A standing count above the environment's maximum raises the maximum with it.
	const four = read(undefined, {
		copies: { shop: 4 },
		servers: { w: { region: 'blr1', size: 'g-8vcpu-32gb', parts: FULL } },
	});
	assert.deepEqual([four.layout?.scaling.parts.shop.min, four.layout?.scaling.parts.shop.max], [4, 4]);
	assert.equal(
		describeScaling({ ...production, parts: { shop: { ...production.parts.shop, max: 2 } } }),
		'shop 2 (on)',
	);
});

test('a layout writes its own settings over the defaults, key by key, and they read back as written', () => {
	const scaling = {
		every: 60,
		parts: {
			shop: { mode: 'watch', max: 3, up: { p95Ms: 900 } },
			api: { min: 2, max: 2, down: { forMin: 20 } },
			worker: { mode: 'off' },
		},
		guards: { spareMb: 400 },
		timing: { afterUpMin: 10 },
		quiet: { from: '00:30', zone: 'UTC' },
		noChange: { until: '04:00' },
		sale: { shopMin: 4 },
		alerts: { atMaxForMin: 20 },
	};
	const { layout, problems: found } = read(scaling);
	assert.deepEqual(found, []);
	assert.ok(layout);
	assert.equal(layout.scaling.every, 60);
	assert.deepEqual(layout.scaling.parts.shop.up, { p95Ms: 900, forMin: 2, errorsPct: 1, errorsForMin: 1 });
	assert.equal(layout.scaling.parts.shop.mode, 'watch');
	assert.deepEqual([layout.scaling.parts.api.mode, layout.scaling.parts.api.max], ['on', 2]);
	assert.equal(layout.scaling.parts.api.down.forMin, 20);
	assert.equal(layout.scaling.guards.spareMb, 400);
	assert.equal(layout.scaling.guards.idleCores, 1);
	assert.deepEqual(layout.scaling.quiet, { from: '00:30', until: '06:30', zone: 'UTC', upOverP95Ms: 2000 });
	assert.equal(layout.scaling.noChange.until, '04:00');
	assert.equal(layout.scaling.sale.shopMin, 4);
	assert.equal(layout.scaling.timing.afterUpMin, 10);
	assert.equal(layout.scaling.alerts.atMaxForMin, 20);
	// The file is written back as it was, and reads back the same.
	const text = emitLayout(layout);
	assert.match(
		text,
		/\nscaling:\n {2}every: 60\n {2}parts:\n {4}shop: \{ mode: watch, max: 3, up: \{ p95Ms: 900 \} \}\n/,
	);
	assert.match(text, / {2}quiet: \{ from: "00:30", zone: UTC \}\n/);
	assert.deepEqual(parseYaml(text).scaling, scaling);
	assert.deepEqual(validateLayout(parseYaml(text)).layout?.scaling, layout.scaling);
	// No block: none written.
	assert.doesNotMatch(emitLayout(defaultLayout('production')), /scaling/);
	assert.deepEqual(layout.scalingFile, scaling);
});

test('every setting is checked, with words that name it', () => {
	const cases = [
		['on', 'scaling must be written as parts, guards, timing, quiet, noChange, sale and alerts.'],
		[{ speed: 1 }, 'scaling: speed is not a setting a layout knows.'],
		[{ every: 1 }, 'scaling.every must be a whole number of seconds from 5 to 600.'],
		[{ parts: [] }, 'scaling.parts must name each part, such as shop: { mode: on, min: 2, max: 3 }.'],
		[
			{ parts: { mongo: { max: 3 } } },
			'scaling.parts: mongo does not scale by itself; the parts that do are shop, api, admin, worker.',
		],
		[{ parts: { shop: 'on' } }, 'scaling.parts.shop must be written as mode, min, max, up and down.'],
		[{ parts: { shop: { size: 2 } } }, 'scaling.parts.shop: size is not a setting a layout knows.'],
		[{ parts: { shop: { mode: 'auto' } } }, 'scaling.parts.shop.mode must be off, watch or on.'],
		[{ parts: { shop: { max: 5 } } }, 'scaling.parts.shop.max must be a whole number from 1 to 4.'],
		[{ parts: { shop: { min: '2' } } }, 'scaling.parts.shop.min must be a whole number from 1 to 4.'],
		[
			{ parts: { shop: { min: 1 } } },
			"scaling.parts.shop.min (1) is below the layout's own count (copies: 2): the scaler never goes below it.",
		],
		[{ parts: { shop: { min: 3, max: 2 } } }, 'scaling.parts.shop.max (2) is below its min (3).'],
		[{ parts: { shop: { up: 1 } } }, 'scaling.parts.shop.up must be written as name: number pairs.'],
		[{ parts: { shop: { up: { p95: 1 } } } }, 'scaling.parts.shop.up: p95 is not a setting a layout knows.'],
		[
			{ parts: { api: { down: { copyCpuPct: 101 } } } },
			'scaling.parts.api.down.copyCpuPct must be a whole number from 1 to 100.',
		],
		[{ guards: { spareMb: -1 } }, 'scaling.guards.spareMb must be a whole number from 0 to 65536.'],
		[{ timing: { afterUpMin: 0 } }, 'scaling.timing.afterUpMin must be a whole number from 1 to 240.'],
		[{ sale: { shopMin: 5 } }, 'scaling.sale.shopMin must be a whole number from 1 to 4.'],
		[{ alerts: { other: 1 } }, 'scaling.alerts: other is not a setting a layout knows.'],
		[{ quiet: '01:30' }, 'scaling.quiet must be written as from: "01:30" and until: "06:30".'],
		[{ quiet: { from: '1:30' } }, 'scaling.quiet.from must be a time of day such as 01:30.'],
		[{ quiet: { until: 630 } }, 'scaling.quiet.until must be a time of day such as 01:30.'],
		[{ quiet: { zone: 'Mars/Base' } }, 'scaling.quiet.zone must be a time zone such as Asia/Kolkata.'],
		[{ quiet: { upOverP95Ms: 10 } }, 'scaling.quiet.upOverP95Ms must be a whole number from 50 to 60000.'],
		[{ quiet: { start: '01:00' } }, 'scaling.quiet: start is not a setting a layout knows.'],
		[{ noChange: { from: '24:00' } }, 'scaling.noChange.from must be a time of day such as 01:30.'],
	];
	for (const [scaling, words] of cases) assert.equal(problems(scaling), words, JSON.stringify(scaling));
	assert.equal(isTimeZone(''), false);
	assert.equal(isTimeZone(3), false);
	assert.equal(isTimeZone('Asia/Kolkata'), true);
	// An environment that is not one still gets each part's own count, and its own refusal.
	const off = [];
	assert.equal(readScaling(undefined, { environment: 'qa', copies: {} }, off).parts.shop.mode, 'off');
	assert.deepEqual(off, []);
});

test('memory counts a part the scaler changes at its maximum; watch and off count the layout’s own copies', () => {
	const on = defaultLayout('production');
	assert.deepEqual(peakCopies(on.copies, on.scaling), { api: 3, shop: 3 });
	const watched = /** @type {import('./layout/layout.mjs').Layout} */ (
		read({ parts: { shop: { mode: 'watch' }, api: { mode: 'off' } } }).layout
	);
	assert.deepEqual(peakCopies(watched.copies, watched.scaling), { api: 2, shop: 2 });
	// Room on 8 GB for 3 and 3, not 4.
	assert.match(
		problems({ parts: { shop: { max: 4 } } }),
		/shop 4 × 640 MB need[\s\S]*Counted at its scaling maximum: api 3, shop 4/,
	);
	// A size with no memory says so, without a maximum to blame.
	const nameless = validateLayout({
		...file(undefined),
		servers: { 'one-1': { region: 'blr1', size: 'c-4', parts: FULL } },
	}).problems.join('\n');
	assert.doesNotMatch(nameless, /scaling maximum/);
	assert.match(nameless, /names no memory/);
	const [memory] = layoutMemory(watched);
	assert.equal(memory.settings.SHOP_MEMORY, '832m');
});

test('the plan names each server’s scaling and a change of it; each server’s release carries its part', () => {
	const previous = defaultLayout('production');
	const layout = /** @type {import('./layout/layout.mjs').Layout} */ (
		read({ parts: { shop: { mode: 'watch' } } }).layout
	);
	const plan = buildPlan(layout, { previous });
	assert.ok(
		plan.changes.some(
			(change) =>
				change.words === 'Scaling: shop 2 to 3 (on), api 2 to 3 (on) → shop 2 to 3 (watch), api 2 to 3 (on).',
		),
	);
	assert.ok(!buildPlan(previous, { previous }).changes.some((change) => change.kind === 'scaling'));
	const words = describePlan(plan, { today: 'x' });
	assert.ok(words.includes('    scaling: shop 2 to 3 (watch), api 2 to 3 (on)'));
	assert.ok(
		!describePlan(buildPlan(defaultLayout('tools')), { today: 'x' }).some((line) => line.includes('scaling:')),
	);
	assert.deepEqual(Object.keys(serverScaling(layout.scaling, ['shop', 'mongo']).parts), ['shop']);

	// The release: layout/scaling.json for the scaler, layout/scaling.env for bin/scale.sh.
	const alone = buildPlan(layout);
	const dir = mkdtempSync(join(tmpdir(), 'scaling-release-'));
	const release = join(dir, 'release');
	mkdirSync(join(release, 'secrets'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'DEPLOY_ENV=production\n');
	writeServerRelease({
		release,
		plan: alone,
		server: alone.servers[0],
		copies: layout.copies,
		layoutText: 'x\n',
		out: join(dir, 'out'),
		root: ROOT,
	});
	assert.equal(
		readFileSync(join(dir, 'out', 'layout', 'scaling.env'), 'utf8'),
		'SCALE_IDLE_CORES=1\nSCALE_SPARE_MB=300\nSTANDING_STOREFRONT=2\nSTANDING_API=2\nSTANDING_ADMIN=1\nSTANDING_WORKER=1\n',
	);
	const json = JSON.parse(readFileSync(join(dir, 'out', 'layout', 'scaling.json'), 'utf8'));
	assert.deepEqual(json.standing, { shop: 2, api: 2, admin: 1, worker: 1 });
	assert.equal(json.parts.shop.mode, 'watch');
	assert.equal(json.quiet.zone, 'Asia/Kolkata');
	// A server that runs no part that scales: the room only.
	const grouped = loadLayout({
		root: ROOT,
		environment: 'production',
		file: join(ROOT, 'docker/production/layouts/examples/grouped.yaml'),
	}).layout;
	assert.ok(grouped);
	const db = /** @type {import('./layout/plan.mjs').ServerPlan} */ (
		buildPlan(grouped).servers.find((server) => server.name === 'db-1')
	);
	assert.equal(describeScaling(serverScaling(grouped.scaling, db.parts)), 'off');
});

test('a scaling block is written in one order, whatever order it was read in', async () => {
	const { orderScaling } = await import('./layout/scaling.mjs');
	assert.deepEqual(
		Object.keys(
			orderScaling({ noChange: { until: '04:00', from: '02:00' }, alerts: { atMaxForMin: 5 }, every: 40 }),
		),
		['every', 'alerts', 'noChange'],
	);
	const ordered = orderScaling({
		quiet: { zone: 'UTC', upOverP95Ms: 3000, from: '01:00' },
		parts: {
			worker: { max: 2, mode: 'off' },
			shop: { down: { forMin: 20, p95Ms: 300 }, mode: 'on', up: { forMin: 3, p95Ms: 900 } },
		},
		guards: { spareMb: 400, serverCpuPct: 80 },
	});
	assert.deepEqual(
		JSON.stringify(ordered),
		JSON.stringify({
			parts: {
				shop: { mode: 'on', up: { p95Ms: 900, forMin: 3 }, down: { p95Ms: 300, forMin: 20 } },
				worker: { mode: 'off', max: 2 },
			},
			guards: { serverCpuPct: 80, spareMb: 400 },
			quiet: { from: '01:00', zone: 'UTC', upOverP95Ms: 3000 },
		}),
	);
	// The same file in another order is written the same.
	const one = /** @type {import('./layout/layout.mjs').Layout} */ (
		read({ guards: { spareMb: 400 }, every: 40 }).layout
	);
	const other = /** @type {import('./layout/layout.mjs').Layout} */ (
		read({ every: 40, guards: { spareMb: 400 } }).layout
	);
	assert.equal(emitLayout(one), emitLayout(other));
});
