import { describe, expect, it } from 'vitest';

import { backupOf, stampTime } from './backup.js';
import { clockOf } from './clock.js';
import { argsOf } from './processes.js';
import { SCALER_STATE_FRESH_MS, scalerFields } from './scaler.js';

const NOW = Date.parse('2026-12-16T10:00:00.000Z');
const part = (p95: number | null) => ({
	mode: 'on',
	min: 2,
	max: 3,
	running: 2,
	inTraffic: 2,
	p95Ms: { m1: p95, m2: p95, m15: p95 },
	errorsPct: 0,
	copyCpuPct: 10,
	lastDecision: { at: '2026-12-16T09:59:30.000Z', action: 'none', reason: 'within its lines', asked: false },
	coolDownUntil: null,
});
const state = (at: string) =>
	JSON.stringify({
		at,
		server: { cpuPct: 20, cpuPressurePct: 3, memAvailableMb: 2048, edgeConnections: 5, queueWaiting: 0 },
		busy: false,
		parts: { shop: part(320), api: part(110), admin: part(null), worker: part(null) },
		copies: [],
		alerts: [],
	});
const reader = (files: Record<string, string>) => async (path: string) => {
	const text = files[path];
	if (text === undefined) throw new Error('ENOENT');
	return text;
};

describe('clock.json that is missing, partial or garbled', () => {
	it.each([
		['an empty file', ''],
		['a cut-off file', '{"offsetMs":-1.5,"stratum":3,"leap":"Normal"'],
		['JSON null', 'null'],
		['a bare string', '"Normal"'],
		['a list', '[]'],
		['binary noise', '\u0000\u0001\u0002'],
	])('says it cannot be read for %s', (_label, text) => {
		expect(clockOf(text)).toEqual({ clockGap: 'unreadable' });
	});
});

describe('the scaler’s state.json that is missing, partial, garbled or stale', () => {
	const paths = { scalerDir: '/s', hostProc: '/p' };

	it('passes on nothing for a half-written or garbled state, as for a missing one', async () => {
		const empty = await scalerFields(reader({}), paths, NOW);
		const half = state('2026-12-16T09:59:55.000Z').slice(0, 40);
		expect(await scalerFields(reader({ '/s/state.json': half }), paths, NOW)).toEqual(empty);
		expect(await scalerFields(reader({ '/s/state.json': '{}' }), paths, NOW)).toEqual(empty);
		expect(await scalerFields(reader({ '/s/state.json': 'null' }), paths, NOW)).toEqual(empty);
	});

	it('counts a state exactly at the freshness limit and drops one a millisecond older', async () => {
		const empty = await scalerFields(reader({}), paths, NOW);
		const atLimit = new Date(NOW - SCALER_STATE_FRESH_MS).toISOString();
		const tooOld = new Date(NOW - SCALER_STATE_FRESH_MS - 1).toISOString();
		const fresh = await scalerFields(reader({ '/s/state.json': state(atLimit) }), paths, NOW);
		expect(fresh.upstreamP95Ms).toEqual({ shop: 320, api: 110, admin: null, worker: null });
		expect(fresh).not.toEqual(empty);
		expect(await scalerFields(reader({ '/s/state.json': state(tooOld) }), paths, NOW)).toEqual(empty);
	});
});

describe('backup status files with odd endings', () => {
	it('reads stamps and reasons written with Windows line endings', () => {
		expect(backupOf('2026-12-06T21-04-00Z\r\n', '2026-12-07T21-05-03Z disk full\r\n')).toEqual({
			lastAt: '2026-12-06T21:04:00Z',
			failedAt: '2026-12-07T21:05:03Z',
			reason: 'disk full',
		});
	});

	it('uses only the first line of a failure file', () => {
		expect(backupOf(null, '2026-12-07T21-05-03Z first reason\nsecond line')).toMatchObject({
			reason: 'first reason',
		});
	});

	it.each(['2026-12-07 21:05:03Z', '2026-12-07T21:05:03Z', '2026-12-07T21-05-03', 'T21-05-03Z'])(
		'refuses the stamp %j',
		(stamp) => {
			expect(stampTime(stamp)).toBeNull();
		},
	);
});

describe('command lines never carry a secret into the frame', () => {
	it.each([
		['a secret flag', 'redis-server\0--requirepass\0hunter2-value', 'hunter2-value'],
		['redis-cli -a', 'redis-cli\0-a\0s3cret-value', 's3cret-value'],
		['a login in an address', 'mongosh\0mongodb://admin:pw-12345@db:27017/shop', 'pw-12345'],
		['a bearer header', 'curl\0-H\0Authorization: Bearer abc.def.ghi\0https://x.test', 'abc.def.ghi'],
		['a secret query value', 'curl\0https://x.test/a?page=2&token=zz-top-99', 'zz-top-99'],
		['a secret setting', 'env\0MONGO_PASSWORD=top-secret-1\0node', 'top-secret-1'],
		['a joined -p password', 'mysql\0-uroot\0-pjoined-pass-7', 'joined-pass-7'],
	])('hides %s', (_label, cmdline, secret) => {
		const args = argsOf(cmdline);
		expect(args).not.toContain(secret);
	});

	it('keeps plain words, the user in an address and the non-secret query values', () => {
		expect(argsOf('node\0--port\x003000\0dist/main.js')).toContain('3000');
		expect(argsOf('mongosh\0mongodb://admin:pw-12345@db:27017/shop')).toContain('admin');
		expect(argsOf('curl\0https://x.test/a?page=2&token=zz')).toContain('page=2');
	});

	it('keeps a long command line within 240 characters', () => {
		expect(argsOf(`node\0${'a'.repeat(1000)}`).length).toBeLessThanOrEqual(240);
	});
});
