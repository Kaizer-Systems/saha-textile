import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	AFTER_DRILL,
	CHECKS,
	DRILL_WAIT_MS,
	connect,
	findDuplicates,
	main,
	recovered,
} from './assert-no-duplicates.mjs';
import { localMongoTarget, testDatabaseUri } from './secrets/test-login.mjs';

/** The duplicate checks after a two-copy run (NCOPY-DESIGN §3.4). */

/** A database that answers each collection's aggregation with the rows given for it. */
function fakeDb(rows = {}) {
	const asked = [];
	return {
		asked,
		db: {
			collection: (name) => ({
				aggregate: (pipeline) => {
					asked.push({ name, pipeline });
					return { toArray: async () => rows[name] ?? [] };
				},
			}),
		},
	};
}

const quiet = () => {
	const lines = { log: [], error: [] };
	return { lines, out: { log: (text) => lines.log.push(text), error: (text) => lines.error.push(text) } };
};

const env = { MONGODB_URI: 'mongodb://x', MONGODB_DB_NAME: 'saha_textile_e2e' };

describe('the checks', () => {
	test('read each collection once, in order, and report its problem rows', async () => {
		const { db, asked } = fakeDb({ giftCards: [{ _id: { orderId: 'o', lineId: 'l' }, count: 2 }] });
		const found = await findDuplicates(db);
		assert.deepEqual(
			asked.map((one) => one.name),
			CHECKS.map((check) => check.collection),
		);
		assert.equal(found[0].rows.length, 1);
		assert.ok(found.slice(1).every((check) => check.rows.length === 0));
	});

	test('every check names what it guards and only reads', () => {
		for (const check of CHECKS) {
			assert.ok(check.name.includes(':'), check.name);
			assert.ok(!JSON.stringify(check.pipeline).match(/\$out|\$merge/), check.name);
		}
	});
});

describe('main', () => {
	test('passes when no check finds rows, and closes the database', async () => {
		let closed = false;
		const run = quiet();
		const code = await main([], env, run.out, async (uri, name) => {
			assert.equal(uri, 'mongodb://x');
			assert.equal(name, 'saha_textile_e2e');
			return { db: fakeDb().db, close: async () => (closed = true) };
		});
		assert.equal(code, 0);
		assert.ok(closed);
		assert.equal(run.lines.log.at(-1), `assert-no-duplicates: OK (${CHECKS.length} checks)`);
		assert.equal(run.lines.error.length, 0);
	});

	test('fails with each check that found something, its rows printed', async () => {
		const run = quiet();
		const rows = { coupons: [{ _id: 'cpn_1', usedCount: 2, rows: 1 }], jobRuns: [{ job: 'gift-card-round' }] };
		const code = await main([], env, run.out, async () => ({ db: fakeDb(rows).db, close: async () => {} }));
		assert.equal(code, 1);
		assert.match(
			run.lines.log.find((line) => line.includes('coupons')),
			/^ {2}FAIL coupons/,
		);
		assert.match(run.lines.error[0], /^coupons: the use count equals the coupon’s use rows:\n\[/);
		assert.equal(
			run.lines.log.at(-1),
			`assert-no-duplicates: 2 of ${CHECKS.length} checks found something done twice or left undone`,
		);
	});

	test('closes the database when a check throws', async () => {
		let closed = false;
		const broken = {
			collection: () => ({ aggregate: () => ({ toArray: async () => Promise.reject(new Error('down')) }) }),
		};
		await assert.rejects(
			main([], env, quiet().out, async () => ({ db: broken, close: async () => (closed = true) })),
			/down/,
		);
		assert.ok(closed);
	});

	test('needs the database named, and lists its checks', async () => {
		const missing = quiet();
		assert.equal(await main([], {}, missing.out), 2);
		assert.match(missing.lines.error[0], /set MONGODB_URI and MONGODB_DB_NAME/);
		assert.equal(await main([], { MONGODB_URI: 'x' }, quiet().out), 2);
		const list = quiet();
		assert.equal(await main(['--list'], {}, list.out), 0);
		assert.equal(JSON.parse(list.lines.log[0]).length, CHECKS.length);
	});

	test('after the drill, also waits for photos to be made, then fails on any still left', async () => {
		const run = quiet();
		const stuck = { mediaAssets: [{ _id: 'med_1', slug: 'saree', processing: { state: 'processing' } }] };
		const code = await main(['--after-drill', '--wait-ms=0'], env, run.out, async () => ({
			db: fakeDb(stuck).db,
			close: async () => {},
		}));
		assert.equal(code, 1);
		assert.match(
			run.lines.log.find((line) => line.includes('photos')),
			/^ {2}FAIL photos/,
		);
		assert.equal(
			run.lines.log.at(-1),
			`assert-no-duplicates: 1 of ${CHECKS.length + AFTER_DRILL.length} checks found something done twice or left undone`,
		);
		const clean = quiet();
		assert.equal(
			await main(['--after-drill'], env, clean.out, async () => ({ db: fakeDb().db, close: async () => {} })),
			0,
		);
		assert.equal(clean.lines.log.at(-1), `assert-no-duplicates: OK (${CHECKS.length + AFTER_DRILL.length} checks)`);
		const list = quiet();
		assert.equal(await main(['--list', '--after-drill'], {}, list.out), 0);
		assert.equal(JSON.parse(list.lines.log[0]).length, CHECKS.length + AFTER_DRILL.length);
		assert.equal(DRILL_WAIT_MS, 600_000);
	});

	test('reads again until the photos are made, or until the time is up', async () => {
		let readings = 0;
		const db = {
			collection: () => ({
				aggregate: () => ({ toArray: async () => (++readings < 3 ? [{ _id: 'med_1' }] : []) }),
			}),
		};
		const pauses = [];
		let clock = 0;
		const found = await recovered(
			db,
			AFTER_DRILL,
			60_000,
			10_000,
			async (ms) => {
				pauses.push(ms);
				clock += ms;
			},
			() => clock,
		);
		assert.deepEqual(found[0].rows, []);
		assert.deepEqual(pauses, [10_000, 10_000]);
		readings = -100;
		clock = 0;
		const late = await recovered(
			db,
			AFTER_DRILL,
			15_000,
			10_000,
			async (ms) => {
				clock += ms;
			},
			() => clock,
		);
		assert.equal(late[0].rows.length, 1);
		// The default pause and clock: a check that finds nothing returns at once, one that keeps finding rows when the
		// time is up.
		assert.deepEqual((await recovered(fakeDb().db, AFTER_DRILL, 0))[0].rows, []);
		const stuck = fakeDb({ mediaAssets: [{ _id: 'med_2' }] });
		assert.equal((await recovered(stuck.db, AFTER_DRILL, 20, 5))[0].rows.length, 1);
		assert.ok(stuck.asked.length >= 2);
	});

	test('runs as a command', () => {
		const script = fileURLToPath(new URL('./assert-no-duplicates.mjs', import.meta.url));
		const run = spawnSync(process.execPath, [script, '--list'], { encoding: 'utf8' });
		assert.equal(run.status, 0);
		assert.equal(JSON.parse(run.stdout).length, CHECKS.length);
	});
});

describe('on a real test database', () => {
	test('finds a card issued twice, a drifted coupon count and overlapping runs; nothing on clean rows', async (t) => {
		const name = 'saha_textile_duplicates_test';
		let opened;
		try {
			opened = await connect(testDatabaseUri(localMongoTarget(name)), name, 1500);
		} catch {
			t.skip('no local test database (pnpm mongo:up)');
			return;
		}
		const { db, close } = opened;
		try {
			await db.dropDatabase();
			const card = { kind: 'sold', blocked: null, refundedAt: null, orderId: 'ord_1', lineId: 'line_1' };
			await db.collection('giftCards').insertMany([
				{ _id: 'gc_a', ...card },
				{ _id: 'gc_b', ...card },
				{ _id: 'gc_c', ...card, lineId: 'line_2' },
				{ _id: 'gc_d', ...card, lineId: 'line_2', blocked: '2026-12-16' },
			]);
			await db.collection('coupons').insertMany([
				{ _id: 'cpn_drift', code: 'PUJA', usedCount: 2 },
				{ _id: 'cpn_right', code: 'DIWALI', usedCount: 1 },
				{ _id: 'cpn_unused', code: 'NEW' },
			]);
			await db.collection('couponUses').insertMany([
				{ couponId: 'cpn_drift', orderId: 'ord_1' },
				{ couponId: 'cpn_right', orderId: 'ord_2' },
			]);
			const at = (minute) => new Date(Date.UTC(2026, 11, 16, 5, minute));
			await db.collection('jobRuns').insertMany([
				{ _id: 'r1', job: 'gift-card-round', holder: 'a', startedAt: at(0), finishedAt: at(4) },
				{ _id: 'r2', job: 'gift-card-round', holder: 'b', startedAt: at(2), finishedAt: at(3) },
				{ _id: 'r3', job: 'gift-card-round', holder: 'a', startedAt: at(5), finishedAt: at(6) },
				{ _id: 'r4', job: 'payroll-drafts', holder: 'b', startedAt: at(1), finishedAt: at(2) },
			]);
			await db.collection('messageOutbox').insertMany([
				{ idempotencyKey: 'k1', status: 'sent' },
				{ idempotencyKey: 'k1', status: 'failed' },
				{ idempotencyKey: null, status: 'sent' },
				{ idempotencyKey: null, status: 'sent' },
			]);
			const found = Object.fromEntries(
				(await findDuplicates(db)).map((check) => [check.name.split(':')[0], check.rows]),
			);
			assert.deepEqual(
				found['gift cards'].map((row) => row._id),
				[{ orderId: 'ord_1', lineId: 'line_1' }],
			);
			assert.deepEqual(
				found.coupons.map((row) => row._id),
				['cpn_drift'],
			);
			assert.deepEqual(
				found['timed jobs'].map((row) => row._id),
				['r2'],
			);
			assert.deepEqual(found.messages, []);
			assert.deepEqual(found.payments, []);
		} finally {
			await db.dropDatabase();
			await close();
		}
	});
});
