import { HttpStatus } from '@nestjs/common';
import { OpsLockConflict, OpsLockGranted, OpsLockTake } from '@saha-textile/contracts';
import type { AuditLog } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { OpsLocksController } from '../src/ops/ops-locks.controller';
import { OpsLocksService } from '../src/ops/ops-locks.service';
import { MemoryLeases } from './cluster-memory-ports';

/** The environment-wide locks of the operations address (F-GLOBAL-LOCK, F-BACKUP-ONCE), on in-memory leases. */
function setup() {
	let now = Date.parse('2026-12-16T05:00:00Z');
	const leases = new MemoryLeases(() => now);
	const audit: AuditLog[] = [];
	const service = new OpsLocksService(leases, { append: async (row: AuditLog) => (audit.push(row), row) });
	return { service, leases, audit, advance: (ms: number) => (now += ms) };
}

describe('environment-wide locks', () => {
	it('gives the lock to one run, refuses another with who holds it, what for and until when', async () => {
		const { service, audit } = setup();
		const first = await service.take('environment', 'server-a:deploy:41', 'deploy', 300);
		expect(first.ok).toBe(true);
		const granted = OpsLockGranted.parse(first.ok && first.value);
		expect(granted.until).toBe('2026-12-16T05:05:00.000Z');
		const second = await service.take('environment', 'server-b:restart:7', 'restart', 60);
		expect(second).toEqual({
			ok: false,
			conflict: { holder: 'server-a:deploy:41', kind: 'deploy', until: '2026-12-16T05:05:00.000Z' },
		});
		// The backup lock is a different lock.
		await expect(service.take('backup', 'server-b:backup:9', 'backup', 900)).resolves.toMatchObject({ ok: true });
		expect(audit.map((row) => [row.action, row.metadata['lock'], row.severity])).toEqual([
			['ops.lock.take', 'environment', 'info'],
			['ops.lock.take_refused', 'environment', 'warn'],
			['ops.lock.take', 'backup', 'info'],
		]);
		expect(audit[1]?.metadata).toMatchObject({
			holder: 'server-b:restart:7',
			heldBy: 'server-a:deploy:41',
			heldFor: 'deploy',
		});
		expect(audit.every((row) => row.audience === 'system' && row.entityType === 'ops_lock')).toBe(true);
		expect(JSON.stringify(audit)).not.toContain(granted.token);
	});

	it('renews only with the token that holds it, and lapses by itself at its until time', async () => {
		const { service, advance } = setup();
		const taken = await service.take('environment', 'server-a:scale:3', 'scale', 60);
		const token = taken.ok ? taken.value.token : '';
		advance(30_000);
		await expect(service.renew('environment', token, 120)).resolves.toEqual({
			ok: true,
			value: { until: '2026-12-16T05:02:30.000Z' },
		});
		await expect(service.renew('environment', 'not-the-token', 120)).resolves.toEqual({
			ok: false,
			conflict: { holder: 'server-a:scale:3', kind: 'scale', until: '2026-12-16T05:02:30.000Z' },
		});
		advance(120_001);
		await expect(service.take('environment', 'server-b:move:5', 'move', 30)).resolves.toMatchObject({ ok: true });
		await expect(service.renew('environment', token, 60)).resolves.toMatchObject({ ok: false });
	});

	it('gives the lock back with its token, ignores a stale token, and records both', async () => {
		const { service, audit } = setup();
		const taken = await service.take('environment', 'server-a:traffic:2', 'traffic', 60);
		const token = taken.ok ? taken.value.token : '';
		await service.release('environment', 'stale');
		await expect(service.take('environment', 'server-b:deploy:1', 'deploy', 60)).resolves.toMatchObject({
			ok: false,
		});
		await service.release('environment', token);
		await expect(service.renew('environment', token, 60)).resolves.toEqual({
			ok: false,
			conflict: { holder: null, kind: null, until: null },
		});
		await expect(service.take('environment', 'server-b:deploy:1', 'deploy', 60)).resolves.toMatchObject({
			ok: true,
		});
		const releases = audit.filter((row) => row.action === 'ops.lock.release').map((row) => row.metadata);
		expect(releases).toEqual([
			{ lock: 'environment', released: false },
			{ lock: 'environment', released: true, kind: 'traffic', holder: 'server-a:traffic:2' },
		]);
		await service.release('backup', 'never-taken');
		expect(audit.at(-1)?.metadata).toEqual({ lock: 'backup', released: false });
	});

	it('reads a lease written without a kind as a holder alone', async () => {
		const { service, leases } = setup();
		leases.rows.set('ops-lock:environment', {
			holder: 'old-script',
			token: 't',
			acquiredAt: null,
			until: Date.parse('2026-12-16T06:00:00Z'),
			nextRunAt: null,
			mark: null,
		});
		await expect(service.take('environment', 'server-a:deploy:1', 'deploy', 60)).resolves.toEqual({
			ok: false,
			conflict: { holder: 'old-script', kind: null, until: '2026-12-16T06:00:00.000Z' },
		});
		leases.rows.set('ops-lock:environment', { ...leases.rows.get('ops-lock:environment')!, holder: 'nonsense|x' });
		await expect(service.take('environment', 'server-a:deploy:1', 'deploy', 60)).resolves.toMatchObject({
			conflict: { holder: 'nonsense|x', kind: null },
		});
	});
});

describe('the locks on the operations address', () => {
	it('answers 200 with the token, 409 with the holder, and 204 for a release', async () => {
		const { service } = setup();
		const controller = new OpsLocksController(service);
		const reply = () => ({ status: vi.fn() });
		const body = OpsLockTake.parse({ holder: 'server-a:deploy:41', kind: 'deploy', ttlSeconds: 300 });
		const ok = reply();
		const granted = OpsLockGranted.parse(await controller.take('environment', body, ok as never));
		expect(ok.status).not.toHaveBeenCalled();
		const refused = reply();
		const held = await controller.take('environment', { ...body, holder: 'server-b:deploy:1' }, refused as never);
		expect(refused.status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
		expect(OpsLockConflict.parse(held)).toMatchObject({ holder: 'server-a:deploy:41' });
		const renewed = reply();
		await expect(
			controller.renew('environment', { token: granted.token, ttlSeconds: 60 }, renewed as never),
		).resolves.toHaveProperty('until');
		const lost = reply();
		await controller.renew('environment', { token: 'x', ttlSeconds: 60 }, lost as never);
		expect(lost.status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
		await expect(controller.release('environment', { token: granted.token })).resolves.toBeUndefined();
	});

	it('refuses an unknown lock, kind, holder or time', () => {
		expect(OpsLockTake.safeParse({ holder: 'a b', kind: 'deploy', ttlSeconds: 60 }).success).toBe(false);
		expect(OpsLockTake.safeParse({ holder: 'a', kind: 'reboot', ttlSeconds: 60 }).success).toBe(false);
		expect(OpsLockTake.safeParse({ holder: 'a', kind: 'deploy', ttlSeconds: 29 }).success).toBe(false);
		expect(OpsLockTake.safeParse({ holder: 'a', kind: 'deploy', ttlSeconds: 901 }).success).toBe(false);
		expect(OpsLockTake.safeParse({ holder: 'a|b', kind: 'deploy', ttlSeconds: 60 }).success).toBe(false);
	});
});
