import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	ALLOWLIST,
	REPORT,
	RULES,
	compare,
	findingsIn,
	line,
	main,
	renderReport,
	rulesFor,
	statusOf,
	symbolOf,
} from './check-single-copy.mjs';

/** The single-copy guard (NCOPY-DESIGN §3.1): what it reads as right only while one copy runs, and what it leaves. */

const ts = createRequire(import.meta.url)('typescript');
const API = 'apps/api/src/a.ts';
const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

/** `line rule symbol` of each finding, for short assertions. */
const brief = (source, path = API, rules) =>
	findingsIn(path, source, rules).map((finding) => `${finding.line} ${finding.rule} ${finding.symbol}`);
const details = (source, path = API) => findingsIn(path, source).map((finding) => finding.detail);
const only = (rule, source, path = API) =>
	findingsIn(path, source)
		.filter((finding) => finding.rule === rule)
		.map((finding) => `${finding.line} ${finding.symbol}`);

/** A throwaway git repository holding `files` (all tracked). */
function repoWith(files) {
	const folder = mkdtempSync(join(tmpdir(), 'single-copy-'));
	folders.push(folder);
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(folder, path)), { recursive: true });
		writeFileSync(join(folder, path), content);
	}
	spawnSync('git', ['init', '-q'], { cwd: folder });
	spawnSync('git', ['add', '-A'], { cwd: folder });
	return folder;
}

const quiet = () => {
	const lines = { log: [], error: [] };
	return { lines, out: { log: (text) => lines.log.push(text), error: (text) => lines.error.push(text) } };
};

describe('scope', () => {
	test('the API and adapters get every rule; other packages and the page server all but service state', () => {
		assert.deepEqual(rulesFor('apps/api/src/x/a.ts'), Object.keys(RULES));
		assert.deepEqual(rulesFor('packages/adapters-fx/src/a.ts'), Object.keys(RULES));
		assert.ok(!rulesFor('packages/core-domain/src/a.ts').includes('service-state'));
		assert.ok(rulesFor('packages/core-domain/src/a.ts').includes('timer'));
		assert.ok(rulesFor('apps/storefront/src/server/plugins/a.ts').includes('timer'));
		assert.ok(rulesFor('apps/storefront/src/app/core/q.server.ts').includes('timer'));
	});

	test('the shop’s browser code is read for module state, disk and hosts only', () => {
		assert.deepEqual(rulesFor('apps/storefront/src/app/core/a.ts'), ['module-state', 'disk', 'host']);
	});

	test('the cluster helpers may hold timers, hooks and their per-copy state; config defaults may name hosts', () => {
		const cluster = rulesFor('apps/api/src/infra/cluster/scheduled-jobs.ts');
		assert.ok(!cluster.includes('timer') && !cluster.includes('hook') && !cluster.includes('service-state'));
		assert.ok(cluster.includes('module-state') && cluster.includes('unkeyed-effect'));
		const registry = 'class ScheduledJobs { private started = false; start() { this.started = true; } }';
		assert.deepEqual(findingsIn('apps/api/src/infra/cluster/scheduled-jobs.ts', registry), []);
		assert.equal(findingsIn('apps/api/src/infra/other.ts', registry).length, 1);
		assert.ok(!rulesFor('apps/api/src/config/app-config.ts').includes('host'));
		assert.ok(!rulesFor('packages/adapters-db-mongo/src/config.ts').includes('host'));
	});

	test('tests, helpers, seeds, scripts, the simulator, the console and other files are out', () => {
		for (const path of [
			'apps/api/src/a.spec.ts',
			'apps/api/src/a.test.ts',
			'apps/api/src/types.d.ts',
			'apps/api/src/testing/a.ts',
			'apps/storefront/src/test-setup.ts',
			'apps/api/src/seed-local-x.ts',
			'packages/adapters-db-mongo/src/seed/data.ts',
			'packages/adapters-db-mongo/src/scripts/x.ts',
			'packages/gateway-simulator/src/a.ts',
			'packages/release-console-contracts/src/a.ts',
			'apps/release-console-agent/src/a.ts',
			'apps/admin/src/app/a.ts',
			'apps/api/README.md',
		]) {
			assert.deepEqual(rulesFor(path), [], path);
		}
		assert.deepEqual(findingsIn('apps/admin/src/a.ts', 'setInterval(() => 1, 5000);'), []);
	});
});

describe('timers', () => {
	test('setInterval anywhere; setTimeout only when its delay is not known to be 2 s or less', () => {
		const source = [
			'const A = 1000;',
			'const B = (A * 2) + 1 - 1;',
			'const C = B / 2;',
			'const D = A % 3;',
			"const S = 'x';",
			'let L = 5;',
			'declare const Z: number;',
			'const [P] = [1];',
			'setInterval(() => 1, A);',
			'setTimeout(() => 1, B);',
			'setTimeout(() => 1, C);',
			'setTimeout(() => 1);',
			'setTimeout(() => 1, 5000);',
			'setTimeout(() => 1, D);',
			'setTimeout(() => 1, wait());',
			'setTimeout(() => 1, A + unknown);',
			'clock.setTimeout(() => 1, 2001);',
			'handlers[0]();',
			'f()();',
		].join('\n');
		assert.deepEqual(only('timer', source), [
			'9 <module>',
			'13 <module>',
			'14 <module>',
			'15 <module>',
			'16 <module>',
			'17 <module>',
		]);
		assert.deepEqual(
			findingsIn(API, source)
				.filter((finding) => finding.rule === 'timer')
				.map((finding) => finding.detail)
				.slice(0, 2),
			['setInterval', 'setTimeout, delay 5000'],
		);
	});

	test('a setTimeout of any length whose callback reaches a write, however it names the callback', () => {
		const source = [
			'const SOON = 100;',
			'function flush() { orderRepo.save(row); }',
			'const later = () => flush();',
			'class Stock {',
			'\tconstructor(private readonly sets: Sets, private readonly orders: Orders, plain: Plain) {}',
			'\tmove() { setTimeout(() => void this.sets?.refreshContaining(ids), 1500).unref(); }',
			'\tthrough() { setTimeout(() => this.again(), SOON); }',
			'\tagain() { this.write(); this.again(); }',
			'\twrite() { return this.orders.markPaid(id); }',
			'\tmethod() { setTimeout(this.write, 10); }',
			'\tbound() { setTimeout(this.write.bind(this), 10); }',
			'}',
			'setTimeout(later, SOON);',
			'setTimeout(flush);',
			"setTimeout(() => OrderModel.updateOne({ _id: 'a' }, {}), 5);",
			'setTimeout(() => OrderModel.findOneAndUpdate({}, {}), 5);',
			'setTimeout(() => this.jobQueue.enqueue(job), 5);',
		].join('\n');
		assert.deepEqual(only('timer', source), [
			'6 Stock.move',
			'7 Stock.through',
			'10 Stock.method',
			'11 Stock.bound',
			'13 <module>',
			'14 <module>',
			'15 <module>',
			'16 <module>',
			'17 <module>',
		]);
		assert.equal(
			findingsIn(API, source).find((finding) => finding.rule === 'timer')?.detail,
			'setTimeout whose callback writes (this.sets.refreshContaining): lost when the copy stops first',
		);
	});

	test('a short pause, a read or a log line after a while is no finding', () => {
		const source = [
			'const pause = (ms) => new Promise((done) => setTimeout(done, 200));',
			'class Reader {',
			'\tprivate count = 0;',
			'\tconstructor(private readonly orders: Orders, private readonly logger: Logger, plain: Plain) {}',
			'\tread() { setTimeout(() => this.orders.findById(id), 100); }',
			'\tsay() { setTimeout(() => this.logger.warn("slow"), 100); }',
			'\tlocal() { setTimeout(() => { this.state.finish(); plain.save(row); seen.delete(id); done(); }, 100); }',
			'\twait(resume) { setTimeout(resume, 2000); }',
			'\tother() { setTimeout(this.elsewhere, 10); setTimeout(handlers[0], 10); }',
			'}',
			'class Bare { go() { setTimeout(() => this.orders.save(row), 100); } }',
			'export { pause };',
		].join('\n');
		assert.deepEqual(only('timer', source), []);
	});

	test('a write from a short timer is a job like any other: an effect in it needs a key', () => {
		const source = [
			'class Late {',
			'\tconstructor(private readonly notifications: Notifications) {}',
			"\tgo() { setTimeout(() => this.notifications.send({ to: 'a' }), 500); }",
			'}',
		].join('\n');
		assert.deepEqual(only('timer', source), ['3 Late.go']);
		assert.deepEqual(only('unkeyed-effect', source), ['3 Late.go']);
	});

	test('each BullMQ scheduler is filed under its job name', () => {
		const source = [
			"const NAME = 'nightly';",
			'class Q {',
			'\tasync schedules() {',
			"\t\tawait this.queue.upsertJobScheduler('media-gc', { pattern: '30 3 * * *' }, {});",
			'\t\tawait this.queue.upsertJobScheduler(NAME, { every: 1000 }, {});',
			'\t\tawait this.queue.upsertJobScheduler();',
			'\t}',
			'}',
		].join('\n');
		assert.deepEqual(only('timer', source), ['4 Q.schedules:media-gc', '5 Q.schedules:NAME', '6 Q.schedules']);
	});
});

describe('symbols', () => {
	test('a finding is filed under its class member, function, variable or module', () => {
		const source = [
			"@Decorated('localhost') export class Sweep {",
			'\tconstructor() { setInterval(() => 1, 9000); }',
			'\tstatic { setInterval(() => 1, 9000); }',
			"\t@Decorated('localhost') x = 1;",
			'\tmethod() { setInterval(() => 1, 9000); }',
			'}',
			'export default class { m() { setInterval(() => 1, 9000); } }',
			'export function named() { setInterval(() => 1, 9000); }',
			'export const arrow = () => setInterval(() => 1, 9000), other = 1;',
			'export default setInterval(() => 1, 9000);',
			'setInterval(() => 1, 9000);',
		].join('\n');
		assert.deepEqual(
			brief(source).filter((one) => !one.includes('hook')),
			[
				'1 host Sweep',
				'2 timer Sweep.constructor',
				'3 timer Sweep.static',
				'4 host Sweep.x',
				'5 timer Sweep.method',
				'7 timer default.m',
				'8 timer named',
				'9 timer arrow',
				'10 timer default',
				'11 timer <module>',
			],
		);
		const anonymous = ts.createSourceFile('a.ts', 'export default function () { go(); }', 99, true);
		assert.equal(symbolOf(anonymous.statements[0].body.statements[0]), 'default');
		const statement = ts.createSourceFile('a.ts', 'const a = 1, b = 2;', 99, true).statements[0];
		assert.equal(symbolOf(statement), 'a');
	});
});

describe('lifecycle hooks', () => {
	test('a hook may register jobs, tasks and listeners, guard, log and read; anything else is start-up work', () => {
		const source = [
			'class Clean {',
			'\tonApplicationBootstrap() {',
			"\t\tif (process.env.X === '1') return;",
			'\t\telse {}',
			'\t\tconst every = this.config.every;',
			'\t\t;',
			"\t\tthis.logger.log('starting');",
			"\t\tdefineJob({ name: 'x' });",
			'\t\tthis.jobs.register(job);',
			'\t\tthis.jobs?.register(other); this.startup?.register(task); this.cluster?.startupTasks?.add(task);',
			'\t\tthis.ledger.onPosted((voucher) => voucher);',
			'\t\tvoid this.events.on("x", () => 1);',
			'\t\ttry { this.startupTasks.add(task); } catch {}',
			'\t\treturn;',
			'\t}',
			'\tonModuleInit(): void {',
			'\t\tif (ready) { return this.value; }',
			'\t}',
			'}',
			'abstract class Later { abstract onModuleInit(): void; other() { this.work(); } }',
			'class Busy {',
			'\tasync onApplicationBootstrap() { if (a) {} else { await this.load(); } }',
			'\tonModuleInit() { const loaded = this.load(); }',
			'}',
			'class Others {',
			'\tonApplicationBootstrap() { return this.load(); }',
			'\tonModuleInit() { this.timer = 1; }',
			'}',
			'class Loops { onModuleInit() { for (;;) {} } }',
		].join('\n');
		assert.deepEqual(only('hook', source), [
			'22 Busy.onApplicationBootstrap',
			'23 Busy.onModuleInit',
			'26 Others.onApplicationBootstrap',
			'27 Others.onModuleInit',
			'29 Loops.onModuleInit',
		]);
		assert.deepEqual(
			findingsIn(API, source)
				.filter((finding) => finding.rule === 'hook')
				.map((finding) => finding.detail)
				.slice(0, 1),
			['onApplicationBootstrap runs await this.load();'],
		);
	});
});

describe('module state', () => {
	test('a top-level let or var, and a top-level container changed later', () => {
		const source = [
			'let loaded = false;',
			'var old = 1;',
			'const codes = new Map<string, number>();',
			'const list: string[] = [];',
			'const bag = { a: 1 } as const;',
			'const fixed = new Set([1]);',
			'const plain = 1;',
			'const object = Object.freeze({ a: 1 });',
			'const made = new Foo();',
			'const { a } = thing;',
			'declare const later: number;',
			'export function f() {',
			"\tcodes.set('a', 1);",
			"\tlist.push('x');",
			'\tbag.a = 2;',
			'}',
		].join('\n');
		assert.deepEqual(only('module-state', source), ['1 loaded', '2 old', '3 codes', '4 list', '5 bag']);
		assert.deepEqual(
			findingsIn(API, source)
				.filter((finding) => finding.rule === 'module-state')
				.map((finding) => finding.detail),
			[
				'top-level let',
				'top-level var',
				'top-level codes changes later (.set() at line 13)',
				'top-level list changes later (.push() at line 14)',
				'top-level bag changes later (a property set at line 15)',
			],
		);
	});

	test('every way of changing a container counts', () => {
		const change = (statement) =>
			only('module-state', `const box = {} as Record<string, number>;\n${statement}\n`).length;
		for (const statement of [
			'box.a = 1;',
			"box['a'] = 1;",
			'box.a++;',
			'--box.a;',
			'delete box.a;',
			'Object.assign(box, { a: 1 });',
			'box.clear();',
		]) {
			assert.equal(change(statement), 1, statement);
		}
		for (const statement of [
			'other.a = 1;',
			'box.has(1);',
			'Object.assign(other, box);',
			'Object.assign();',
			'box.a + 1;',
			'-box.a;',
			'delete other.a;',
			'(go)();',
		]) {
			assert.equal(change(statement), 0, statement);
		}
	});

	test('a local of the same name is not the module’s', () => {
		const shadowed = [
			'const box = new Map();',
			'function a(box) { box.set(1, 1); }',
			'function b({ box }) { box.set(1, 1); }',
			'function c([, box]) { box.set(1, 1); }',
			'function d() { const box = new Map(); box.set(1, 1); }',
			'function e() { for (const box of boxes) box.set(1, 1); }',
			'function f() { for (let i = 0; i < 1; i++) {} for (;;) { break; } for (i = 0; ; ) { break; } }',
			'function g() { try {} catch (box) { box.set(1, 1); } try {} catch { other.set(1); } }',
			'function h() { if (a) { const other = 1; } }',
		].join('\n');
		assert.deepEqual(only('module-state', shadowed), []);
		assert.deepEqual(only('module-state', `${shadowed}\nfunction i() { box.set(1, 1); }`), ['1 box']);
	});

	test('a page-server plugin’s variables live as long as the copy', () => {
		const plugin = 'apps/storefront/src/server/plugins/warm.ts';
		const source = [
			'export default function warm(app) {',
			'\tconst cache = new Map();',
			'\tlet busy = false;',
			'\tconst steady = new Map();',
			"\tapp.hook('x', () => { cache.set(1, 1); busy = true; });",
			'}',
			'function helper() { let notPlugin = 1; }',
		].join('\n');
		assert.deepEqual(
			findingsIn(plugin, source).map((finding) => `${finding.symbol}: ${finding.detail}`),
			['warm.cache: plugin cache changes later (.set() at line 5)', 'warm.busy: plugin let'],
		);
		assert.deepEqual(only('module-state', 'export default function () { let a = 1; }', plugin), ['1 default.a']);
		const overloads = 'export default function f(a: string): void;\nexport default function f(a) { let b = a; }';
		assert.deepEqual(only('module-state', overloads, plugin), ['2 f.b']);
		assert.deepEqual(only('module-state', 'export function g() { let a = 1; }', plugin), []);
	});
});

describe('service state', () => {
	test('a property changed outside the constructor, unless it is a timer handle or an exempt type', () => {
		const source = [
			'class Service {',
			'\tprivate cached: Promise<string> | null = null;',
			'\tprivate timer: NodeJS.Timeout | null = null;',
			'\tprivate readonly seen = new Map<string, number>();',
			'\tprivate readonly names: string[];',
			'\tprivate readonly config = load();',
			'\tprivate readonly fresh: SignalledCache<string>;',
			'\tprivate count = 0;',
			'\tprivate left = 0;',
			'\tstatic shared = 0;',
			"\t['computed'] = 1;",
			'\tprivate readonly onTick = () => { this.count++; };',
			'\tconstructor(private readonly repo: Repo, private token: string | null, plain: number) {',
			'\t\tthis.cached = null;',
			'\t\tthis.names = [];',
			'\t}',
			'\tget() {',
			'\t\tthis.cached ??= this.repo.load();',
			'\t\tthis.timer = setInterval(() => 1, 100);',
			'\t\tthis.timer = null;',
			'\t\tthis.timer = undefined;',
			'\t\tthis.seen.set("a", 1);',
			'\t\tthis.names.push("b");',
			'\t\tthis.config.push(1);',
			'\t\tthis.fresh = make();',
			'\t\tthis.token = "t";',
			'\t\tdelete this.left;',
			'\t\tService.shared += 1;',
			'\t\tthis.unknown = 1;',
			'\t\tother.cached = 1;',
			'\t\tconst Inner = class { m() { this.cached = 2; } };',
			'\t}',
			'}',
		].join('\n');
		assert.deepEqual(only('service-state', source), [
			'2 Service.cached',
			'4 Service.seen',
			'5 Service.names',
			'8 Service.count',
			'9 Service.left',
			'10 Service.shared',
			'13 Service.token',
		]);
		const cached = findingsIn(API, source).find((finding) => finding.symbol === 'Service.cached');
		assert.equal(cached.detail, 'cached changes in Service.get (line 18)');
	});

	test('an object property changed through a readonly holder counts; a class with no properties is skipped', () => {
		const source = [
			'class Holder {',
			'\tprivate readonly state = { running: false };',
			'\trun() { this.state.running = true; }',
			'}',
			'class Empty { run() { this.x = 1; } }',
			'export default class { private n = 0; m() { this.n = 1; } }',
		].join('\n');
		assert.deepEqual(only('service-state', source), ['2 Holder.state', '6 default.n']);
	});
});

describe('disk and hosts', () => {
	test('files and folders written at run time', () => {
		const source = [
			"import { writeFile } from 'node:fs/promises';",
			"await writeFile('a', 'b');",
			"fs.mkdirSync('x');",
			'const dir = os.tmpdir();',
			"readFileSync('a');",
		].join('\n');
		assert.deepEqual(only('disk', source), ['2 <module>', '3 <module>', '4 dir']);
	});

	test('fixed hosts and ports, each with the fix of its part', () => {
		const source = [
			"const a = 'mongodb://mongo:27017/db';",
			"const b = 'redis:6379';",
			"const c = 'http://meilisearch:7700';",
			"const d = 'http://api:4000';",
			"const e = 'https://localhost:4300';",
			'const f = `http://127.0.0.1:${port}/x`;',
			'const g = `${a}::1${b} and [::1]`;',
			"const h = '::1';",
			'const i = 6379;',
			'const j = 27017;',
			'const k = 7700;',
			'const l = 4000;',
			"const m = 'admin:read';",
			"const n = 'fe80::1:2';",
		].join('\n');
		assert.deepEqual(
			findingsIn(API, source)
				.filter((finding) => finding.rule === 'host')
				.map((finding) => `${finding.line} ${finding.fix}`),
			[
				'1 F-MONGO-SEEDS',
				'2 F-REDIS',
				'3 F-MEILI',
				'4 P8',
				'5 P8',
				'6 P8',
				'7 P8',
				'7 P8',
				'8 P8',
				'9 F-REDIS',
				'10 F-MONGO-SEEDS',
				'11 F-MEILI',
			],
		);
		assert.match(details("const e = 'https://localhost:4300';")[0], /^a local address: 'https:\/\/localhost:4300'/);
	});
});

describe('rate limits', () => {
	test('@fastify/rate-limit without a shared store', () => {
		const source = [
			"import rateLimit from '@fastify/rate-limit';",
			"import * as limits from '@fastify/rate-limit';",
			"import { named } from '@fastify/rate-limit';",
			"import '@fastify/rate-limit';",
			"import other from 'other';",
			'await app.register(rateLimit, { max: 100 });',
			'await app.register(rateLimit, { redis, max: 100 });',
			'await app.register(rateLimit, { store: Store, ...rest });',
			'await app.register(limits);',
			'await app.register(rateLimit, options);',
			'await app.register(other, { max: 1 });',
			'await app.register(load());',
			'await app.register();',
		].join('\n');
		assert.deepEqual(only('rate-limit', source), ['6 <module>', '9 <module>', '10 <module>']);
	});

	test('a Map counting requests per window, inline or through a type of this file', () => {
		const source = [
			'interface Slot { start: number; count: number }',
			'type Bucket = { hits: number; resetAt: number };',
			'type Alias = Record<string, number>;',
			'class Guard {',
			'\tprivate readonly seen = new Map<string, { until: number; tries: number }>();',
			'\tprivate readonly slots: Map<string, Slot> = new Map<string, Slot>();',
			'\tprivate readonly buckets = new Map<string, Bucket>();',
			'\tprivate readonly aliased = new Map<string, Alias>();',
			'\tprivate readonly unknown = new Map<string, Elsewhere>();',
			'\tprivate readonly plain = new Map<string, { name: string; [k: string]: string }>();',
			'\tprivate readonly bare = new Map();',
			'\tprivate readonly set = new Set<string>();',
			'\tprivate readonly made = new Foo<string, Slot>();',
			'}',
		].join('\n');
		assert.deepEqual(only('rate-limit', source), ['5 Guard.seen', '6 Guard.slots', '7 Guard.buckets']);
	});
});

describe('start-up tasks', () => {
	test('a start-up task must declare safeTwice: keyed, versioned, lease or read', () => {
		const source = [
			"defineStartupTask({ name: 'roles', safeTwice: 'keyed', run });",
			"defineStartupTask({ name: 'roles', run });",
			"this.startupTasks.register({ name: 'b', run });",
			"registerStartUpTask({ name: 'c', run });",
			"this.jobs.register({ name: 'd' });",
			"tasks['x']();",
			"this.startupTasks.register({ name: 'e', safeTwice: 'versioned', run });",
			'this.startupTasks.register({ name: \'f\', safeTwice: "lease", run });',
			"this.startupTasks.register({ name: 'g', safeTwice: `read`, run });",
			"this.startupTasks.register({ name: 'h', safeTwice: 'twice', run });",
			"this.startupTasks.register({ name: 'i', safeTwice: '', run });",
			'this.startupTasks.register({ name: "j", safeTwice: kindOf(task), run });',
		].join('\n');
		assert.deepEqual(only('startup-task', source), [
			'2 <module>',
			'3 <module>',
			'4 <module>',
			'10 <module>',
			'11 <module>',
		]);
		assert.deepEqual(
			findingsIn(API, source)
				.filter((finding) => finding.rule === 'startup-task')
				.map((finding) => finding.detail)
				.slice(2, 4),
			[
				'safeTwice missing: say keyed, versioned, lease or read',
				"safeTwice 'twice' is not keyed, versioned, lease or read",
			],
		);
	});
});

describe('effects in timed jobs', () => {
	test('an effect reached from a timer with no key and no claim', () => {
		const source = [
			'class Sweep {',
			'\tonApplicationBootstrap() { setInterval(() => void this.sweep(), 60_000); }',
			'\tasync sweep() { for (const m of await this.list()) await this.deliver(m); this.sweep(); }',
			'\tasync deliver(m) {',
			'\t\tawait this.gmail.importMessage(account, { subject: m.subject });',
			'\t\tawait this.gmail.importMessage(account, { messageId: m.id });',
			'\t\tawait this.ledger.saveDraft(null, { idempotencyKey: `recurring:${m.id}` });',
			'\t\tawait this.notifications.send({ to: m.to });',
			'\t\tawait this.reply.send({ to: m.to });',
			'\t\tawait this.ledger.post(voucher);',
			'\t\tawait this.books.post(voucher);',
			'\t\tawait CouponUseModel.create({ orderId: m.id });',
			'\t\tawait Promise.create(1);',
			'\t\tawait helper(m);',
			'\t\tawait this.cards[0](m);',
			'\t\tawait plain(m);',
			'\t\tawait this.inside(m);',
			'\t}',
			'\tasync claimed(m) {',
			'\t\tawait this.messages.claimNext();',
			'\t\tawait this.gmail.importMessage(account, m);',
			'\t}',
			'\tasync inside(m) { await claim(m, async () => this.payments.refundPayment(m)); }',
			'}',
			'async function helper(m) { await recordUse(m); }',
			'const plain = 1;',
		].join('\n');
		assert.deepEqual(
			findingsIn(API, source)
				.filter((finding) => finding.rule === 'unkeyed-effect')
				.map((finding) => `${finding.line} ${finding.detail}`),
			[
				'5 importMessage with no key, outside a claim, reached from Sweep.onApplicationBootstrap',
				'8 this.notifications.send with no key, outside a claim, reached from Sweep.onApplicationBootstrap',
				'10 this.ledger.post with no key, outside a claim, reached from Sweep.onApplicationBootstrap',
				'12 CouponUseModel.create with no key, outside a claim, reached from Sweep.onApplicationBootstrap',
				'25 recordUse with no key, outside a claim, reached from Sweep.onApplicationBootstrap',
			],
		);
	});

	test('a claim protects what it wraps and what follows it; job handlers and defineJob runs are roots too', () => {
		const source = [
			'class Jobs {',
			"\tstart() { defineJob({ name: 'a', every: 1000, run: async () => this.go(), other: () => this.never() }); }",
			"\tagain() { defineJob({ name: 'b', async run() { await insertMany([]); } }); }",
			'\tnamed() { defineJob(spec); }',
			'\tgo() { this.guarded(); return insertOne({}); }',
			'\tguarded() { claimDue(); return issueForOrder(1); }',
			'\tnever() { return insertCard(1); }',
			'\twrapped() { return claimNext(() => cancelPaymentRequest(1)); }',
			'}',
			'const handlers: MediaJobHandlers = { insights: async () => recordUse(1), name: 1, shorthand };',
			'const loose: Other = { x: () => recordUse(2) };',
			'setInterval(wrap(refundPayment(1)), 60_000);',
			'setInterval();',
			'export default class { m() { setInterval(() => this.n(), 5000); } n() { insertOne({}); } }',
			'export default function () {}',
			'const value = 1, fn = () => 1;',
			'class NoMethods { field = 1; prop; }',
		].join('\n');
		assert.deepEqual(
			findingsIn(API, source)
				.filter((finding) => finding.rule === 'unkeyed-effect')
				.map((finding) => `${finding.line} ${finding.symbol}`),
			['3 Jobs.again', '5 Jobs.go', '10 handlers', '12 <module>'],
		);
	});

	test('one effect reached from two timers is listed once', () => {
		const source = [
			'class Twice {',
			'\ta() { setInterval(() => this.run(), 9000); }',
			'\tb() { setInterval(() => this.run(), 9000); }',
			'\trun() { return recordUse(1); }',
			'}',
		].join('\n');
		assert.equal(only('unkeyed-effect', source).length, 1);
	});
});

describe('files and rules', () => {
	test('JavaScript files are read too, and a rule outside a file’s scope adds nothing', () => {
		assert.deepEqual(only('module-state', 'let a = 1;', 'packages/email-templates/src/build.mjs'), ['1 a']);
		assert.deepEqual(brief('setInterval(() => 1, 9000);', API, ['disk']), []);
		assert.deepEqual(findingsIn('apps/api/src/README.md', 'let a = 1;'), []);
	});

	test('a finding carries its file, line, rule, symbol, detail, fix and line text', () => {
		assert.deepEqual(findingsIn(API, '\n  let ready = false;  \n'), [
			{
				file: API,
				line: 2,
				rule: 'module-state',
				symbol: 'ready',
				detail: 'top-level let',
				fix: 'F-SIGNAL',
				text: 'let ready = false;',
			},
		]);
	});
});

describe('the allowlist and the report', () => {
	const finding = {
		file: 'a.ts',
		line: 3,
		rule: 'timer',
		symbol: 'A.m',
		detail: 'setInterval',
		fix: 'F-LEASE',
		text: 'x',
	};
	const moving = {
		file: 'a.ts',
		line: 9,
		rule: 'timer',
		symbol: 'A.m',
		mover: 'B2',
		ncopy: ['A-03'],
		fix: 'F-LEASE',
	};
	const kept = { file: 'b.ts', line: 1, rule: 'disk', symbol: 'b', reason: 'build-time tool' };

	test('an entry matches one finding by file, rule and symbol; what no finding matches is stale', () => {
		assert.deepEqual(compare([finding], [moving]), { matched: [{ finding, entry: moving }], stale: [] });
		assert.deepEqual(compare([finding, finding], [moving]).matched[1], { finding, entry: null });
		assert.deepEqual(compare([], [kept]).stale, [kept]);
	});

	test('status and printed line: new, moving with its builder and NCOPY ids, kept', () => {
		assert.equal(statusOf({ entry: null }), 'new');
		assert.equal(statusOf({ entry: moving }), 'moving');
		assert.equal(statusOf({ entry: kept }), 'kept');
		assert.equal(line({ finding, entry: null }), '  new    a.ts:3 [timer] A.m: setInterval → F-LEASE');
		assert.equal(line({ finding, entry: moving }), '  moving a.ts:3 [timer] A.m: setInterval → F-LEASE (B2, A-03)');
		assert.equal(
			line({ finding, entry: { ...kept, fix: 'P7', ncopy: 'S-04' } }),
			'  kept   a.ts:3 [timer] A.m: setInterval → P7 (S-04)',
		);
		assert.equal(line({ finding, entry: kept }), '  kept   a.ts:3 [timer] A.m: setInterval → F-LEASE (kept)');
	});

	test('the report counts, groups by rule and builder, covers NCOPY §1 and lists stale entries', () => {
		const disk = { ...finding, rule: 'disk', symbol: 'b', file: 'b.ts', detail: 'a | b' };
		const report = renderReport(
			{
				matched: [
					{ finding, entry: moving },
					{ finding, entry: { ...moving, mover: 'B3' } },
					{ finding: { ...finding, line: 4 }, entry: moving },
					{ finding: disk, entry: kept },
					{ finding, entry: null },
				],
				stale: [kept],
			},
			{
				'A-03': { title: 'Every timer' },
				'S-04': { title: 'Backups', explained: 'deploy scripts' },
				'N-99': { title: 'Gone' },
			},
			new Date('2026-12-16T10:00:00.000Z'),
		);
		assert.match(report, /at 2026-12-16T10:00:00\.000Z/);
		assert.match(report, /\| Findings \| 5 \|/);
		assert.match(report, /\| timer \| Timer outside the lease registry \| F-LEASE \| 1 \| 3 \| 0 \|/);
		assert.match(report, /\| B2 \| 2 \|\n\| B3 \| 1 \|/);
		assert.ok(report.includes('| A-03 | Every timer | a.ts:3<br>a.ts:4 |  |'));
		assert.ok(report.includes('| S-04 | Backups |  | deploy scripts |'));
		assert.ok(report.includes('| N-99 | Gone |  | **not seen**'));
		assert.ok(report.includes('| kept | `b.ts:3` | b | a \\| b | F-LEASE |  | build-time tool |'));
		assert.ok(report.includes('| new | `a.ts:3` | A.m | setInterval | F-LEASE |  |  |'));
		assert.ok(!report.includes('### hook'));
		assert.match(report, /## Allowlist entries that match nothing\n\n- `b\.ts` \[disk\] b\n/);
		const clean = renderReport({ matched: [], stale: [] }, {}, new Date(0));
		assert.ok(!clean.includes('match nothing\n\n-'));
	});

	test('runs on a repository: report mode writes the report, strict fails on new findings, list and prune', () => {
		const allow = (entries) => `${JSON.stringify({ ncopy: { 'A-03': { title: 'Every timer' } }, entries })}\n`;
		const timer = {
			file: 'apps/api/src/a.ts',
			line: 1,
			rule: 'timer',
			symbol: '<module>',
			mover: 'B2',
			ncopy: 'A-03',
		};
		const root = repoWith({
			'apps/api/src/a.ts': 'setInterval(() => 1, 9000);\n',
			'apps/api/src/gone.ts': 'export const a = 1;\n',
			'apps/api/src/a.test.ts': 'let x = 1;\n',
			[ALLOWLIST]: allow([timer, { ...timer, symbol: 'Old.m' }]),
		});
		rmSync(join(root, 'apps/api/src/gone.ts'));
		const report = quiet();
		assert.equal(main([], root, report.out, new Date('2026-12-16T00:00:00.000Z')), 0);
		assert.equal(
			report.lines.log[0],
			`check-single-copy (report mode): 1 findings: 0 new, 1 being moved, 0 kept; 1 allowlist entries match nothing (--prune lists them). Written to ${REPORT}.`,
		);
		assert.match(
			report.lines.log[1],
			/moving apps\/api\/src\/a\.ts:1 \[timer\] <module>: setInterval → F-LEASE \(B2, A-03\)/,
		);
		assert.match(readFileSync(join(root, REPORT), 'utf8'), /\| A-03 \| Every timer \| apps\/api\/src\/a\.ts:1 \|/);

		const strict = quiet();
		assert.equal(main(['--strict'], root, strict.out), 0);
		assert.match(strict.lines.log[0], /^check-single-copy: OK \(1 findings/);
		const prune = quiet();
		assert.equal(main(['--prune'], root, prune.out), 0);
		assert.deepEqual(prune.lines.log, ['no longer in the code: apps/api/src/a.ts:1 [timer] Old.m']);
		const list = quiet();
		assert.equal(main(['--list'], root, list.out), 0);
		assert.equal(JSON.parse(list.lines.log[0])[0].symbol, '<module>');

		writeFileSync(join(root, 'apps/api/src/b.ts'), 'let ready = false;\n');
		const failing = quiet();
		assert.equal(main(['--strict'], root, failing.out), 1);
		assert.match(failing.lines.error[0], /only right while one copy runs/);
		assert.deepEqual(failing.lines.error.slice(1), [
			'  new    apps/api/src/b.ts:1 [module-state] ready: top-level let → F-SIGNAL',
		]);
		assert.ok(existsSync(join(root, REPORT)));
		assert.throws(() => main([], join(root, 'no-such-folder'), failing.out));

		rmSync(join(root, 'apps/api/src/b.ts'));
		writeFileSync(join(root, ALLOWLIST), allow([timer]));
		const clean = quiet();
		assert.equal(main(['--strict'], root, clean.out), 0);
		assert.equal(clean.lines.log[0], 'check-single-copy: OK (1 findings: 0 new, 1 being moved, 0 kept)');
	});

	test('runs as a command on this repository', () => {
		const script = fileURLToPath(new URL('./check-single-copy.mjs', import.meta.url));
		const run = spawnSync(process.execPath, [script, '--list'], { encoding: 'utf8' });
		assert.equal(run.status, 0);
		assert.ok(Array.isArray(JSON.parse(run.stdout)));
	});
});
