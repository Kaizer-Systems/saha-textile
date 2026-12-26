import { HttpStatus } from '@nestjs/common';
import {
	OPS_WATCH_KEPT_MS,
	OpsWatchClaimed,
	OpsWatchConflict,
	OpsWatchReport,
	OpsWatchServer,
	OpsWatchState,
	type AuditLog,
} from '@saha-textile/contracts';
import type { ServerWatchPort, ServerWatchReport, ServerWatchRotation } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { OpsWatchController } from '../src/ops/ops-watch.controller';
import { OpsWatchService, WATCH_CLAIM_MS } from '../src/ops/ops-watch.service';
import { MemoryLeases } from './cluster-memory-ports';

/** The servers' health watchers on the operations address (R3-E d), on in-memory leases and an in-memory record. */
function setup() {
	let now = Date.parse('2026-12-19T05:00:00Z');
	const reports = new Map<string, ServerWatchReport>();
	const rotations = new Map<string, ServerWatchRotation>();
	const asked: number[] = [];
	const store: ServerWatchPort = {
		report: async (watcher, self, views) => void reports.set(watcher, { watcher, at: new Date(now), self, views }),
		read: async (withinMs) => {
			asked.push(withinMs);
			const kept = [...reports.values()].filter((report) => now - report.at.getTime() <= withinMs);
			return { at: new Date(now), reports: kept, rotations: [...rotations.values()] };
		},
		setRotation: async (server, state, by) => void rotations.set(server, { server, state, by, at: new Date(now) }),
	};
	const leases = new MemoryLeases(() => now);
	const audit: AuditLog[] = [];
	const service = new OpsWatchService(store, leases, { append: async (row: AuditLog) => (audit.push(row), row) });
	return { service, audit, asked, advance: (ms: number) => (now += ms) };
}

const self = { privateAddress: '10.10.0.3', publicAddress: '203.0.113.3', parts: ['shop' as const] };
const report = OpsWatchReport.parse({
	self,
	views: [{ server: 'production-2', ok: false, since: '2026-12-19T04:59:20.000Z', detail: 'no connection' }],
});

describe('the servers’ health watchers', () => {
	it('keeps each watcher’s report and answers them all with the rotation, on the database’s time', async () => {
		const { service, asked } = setup();
		await service.report('production-1', report);
		const state = OpsWatchState.parse(await service.state());
		expect(asked).toEqual([OPS_WATCH_KEPT_MS]);
		expect(state).toEqual({
			at: '2026-12-19T05:00:00.000Z',
			watchers: [{ watcher: 'production-1', at: '2026-12-19T05:00:00.000Z', ...report }],
			rotation: [],
		});
	});

	it('still names a server that has been silent for hours, so the others go on checking it, and forgets it after a day', async () => {
		const { service, advance } = setup();
		await service.report('production-2', report);
		const named = async () => (await service.state()).watchers.map((row) => row.watcher);
		// A server that froze: its own watcher says nothing, and only its last report tells the others where it is.
		advance(3 * 60_000);
		await expect(named()).resolves.toEqual(['production-2']);
		advance(20 * 60 * 60_000);
		await expect(named()).resolves.toEqual(['production-2']);
		advance(4 * 60 * 60_000);
		await expect(named()).resolves.toEqual([]);
	});

	it('lets one watcher claim a server’s change, refuses a second with who holds it, and records the change made', async () => {
		const { service, audit, advance } = setup();
		const claimed = await service.claim('production-2', 'production-1', 'out');
		expect(claimed.ok).toBe(true);
		const token = OpsWatchClaimed.parse(claimed.ok && claimed.value).token;
		await expect(service.claim('production-2', 'production-3', 'out')).resolves.toEqual({
			ok: false,
			conflict: {
				holder: 'production-1',
				until: new Date(Date.parse('2026-12-19T05:00:00Z') + WATCH_CLAIM_MS).toISOString(),
			},
		});
		await expect(service.rotated('production-2', 'production-3', 'not-the-token', 'out')).resolves.toMatchObject({
			ok: false,
		});
		await expect(service.rotated('production-2', 'production-1', token, 'out')).resolves.toEqual({
			ok: true,
			value: null,
		});
		expect((await service.state()).rotation).toEqual([
			{ server: 'production-2', state: 'out', by: 'production-1', at: '2026-12-19T05:00:00.000Z' },
		]);
		// Given back: the next change can be claimed at once, and a stale token records nothing.
		await expect(service.rotated('production-2', 'production-1', token, 'in')).resolves.toEqual({
			ok: false,
			conflict: { holder: null, until: null },
		});
		advance(1000);
		await expect(service.claim('production-2', 'production-3', 'in')).resolves.toMatchObject({ ok: true });
		expect(audit.map((row) => [row.action, row.entityId, row.severity])).toEqual([
			['ops.watch.claim', 'production-2', 'info'],
			['ops.watch.claim_refused', 'production-2', 'warn'],
			['ops.watch.rotated', 'production-2', 'info'],
			['ops.watch.claim', 'production-2', 'info'],
		]);
		expect(JSON.stringify(audit)).not.toContain(token);
		expect(JSON.stringify(audit)).not.toContain('203.0.113');
	});

	it('answers a record without any claim as nobody holding it', async () => {
		const { service } = setup();
		await expect(service.rotated('production-9', 'production-1', 'x', 'out')).resolves.toEqual({
			ok: false,
			conflict: { holder: null, until: null },
		});
	});
});

describe('the watchers on the operations address', () => {
	const reply = () => ({ status: vi.fn() });

	it('answers the state, takes a report, 200 or 409 for a claim, and 204 or 409 for a record', async () => {
		const { service } = setup();
		const controller = new OpsWatchController(service);
		await expect(controller.report('production-1', report)).resolves.toBeUndefined();
		expect(OpsWatchState.parse(await controller.state()).watchers).toHaveLength(1);
		const ok = reply();
		const claimed = OpsWatchClaimed.parse(
			await controller.claim('production-2', { watcher: 'production-1', direction: 'out' }, ok as never),
		);
		expect(ok.status).not.toHaveBeenCalled();
		const refused = reply();
		const held = await controller.claim(
			'production-2',
			{ watcher: 'production-3', direction: 'out' },
			refused as never,
		);
		expect(refused.status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
		expect(OpsWatchConflict.parse(held).holder).toBe('production-1');
		const stale = reply();
		await controller.rotated('production-2', { watcher: 'production-3', token: 'x', state: 'out' }, stale as never);
		expect(stale.status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
		const done = reply();
		await expect(
			controller.rotated(
				'production-2',
				{ watcher: 'production-1', token: claimed.token, state: 'out' },
				done as never,
			),
		).resolves.toBeUndefined();
		expect(done.status).not.toHaveBeenCalled();
	});

	it('takes only layout server names and the shapes it knows', () => {
		expect(OpsWatchServer.safeParse('production-1').success).toBe(true);
		expect(OpsWatchServer.safeParse('Production 1').success).toBe(false);
		expect(OpsWatchServer.safeParse('../x').success).toBe(false);
		expect(OpsWatchReport.safeParse({ self: { ...self, parts: ['mongo'] }, views: [] }).success).toBe(false);
		expect(
			OpsWatchReport.safeParse({ self: { ...self, privateAddress: 'not an address' }, views: [] }).success,
		).toBe(false);
	});
});
