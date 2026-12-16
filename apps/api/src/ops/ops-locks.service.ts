import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import {
	type OpsLockConflict,
	type OpsLockGranted,
	OpsLockKind,
	type OpsLockName,
	type OpsLockRenewed,
} from '@saha-textile/contracts';
import type { AuditLogRepository, JobLease, JobLeasePort } from '@saha-textile/core-domain';

import { JOB_LEASES } from '../infra/cluster/cluster-tokens';
import { AUDIT_LOG_REPOSITORY } from '../infra/tokens';

/** Ops locks live beside the timed jobs' leases, under their own prefix, so the two never meet. */
const leaseName = (name: OpsLockName) => `ops-lock:${name}`;

/** The holder as stored: the kind first, then the run's name (a run's name never holds `|`). */
const storedHolder = (kind: OpsLockKind, holder: string) => `${kind}|${holder}`;

function readHolder(stored: string): { kind: OpsLockKind | null; holder: string } {
	const bar = stored.indexOf('|');
	const kind = OpsLockKind.safeParse(stored.slice(0, bar));
	return kind.success && bar > 0
		? { kind: kind.data, holder: stored.slice(bar + 1) }
		: { kind: null, holder: stored };
}

export type OpsLockOutcome<T> = { ok: true; value: T } | { ok: false; conflict: OpsLockConflict };

/**
 * Environment-wide locks for the deploy tools (F-GLOBAL-LOCK, F-BACKUP-ONCE), on the same database leases as the timed
 * jobs: taken with one conditional write on the database's clock, renewed and given back with the token the take
 * answered, and lapsing by themselves at their until time. Every take (granted or refused) and every release is
 * written to the audit trail as a system action, with the lock, the kind and the holder; never a token.
 */
@Injectable()
export class OpsLocksService {
	constructor(
		@Inject(JOB_LEASES) private readonly leases: JobLeasePort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
	) {}

	async take(
		name: OpsLockName,
		holder: string,
		kind: OpsLockKind,
		ttlSeconds: number,
	): Promise<OpsLockOutcome<OpsLockGranted>> {
		const lease = await this.leases.acquire(leaseName(name), storedHolder(kind, holder), ttlSeconds * 1000);
		if (!lease) {
			const conflict = await this.conflict(name);
			await this.record('ops.lock.take_refused', name, {
				kind,
				holder,
				heldBy: conflict.holder,
				heldFor: conflict.kind,
			});
			return { ok: false, conflict };
		}
		await this.record('ops.lock.take', name, { kind, holder, until: lease.until.toISOString() });
		return { ok: true, value: { token: lease.token, until: lease.until.toISOString() } };
	}

	async renew(name: OpsLockName, token: string, ttlSeconds: number): Promise<OpsLockOutcome<OpsLockRenewed>> {
		const renewed = await this.leases.renew(this.handle(name, token), ttlSeconds * 1000);
		return renewed
			? { ok: true, value: { until: renewed.until.toISOString() } }
			: { ok: false, conflict: await this.conflict(name) };
	}

	/** Gives the lock back when the token still holds it; a stale token changes nothing. Recorded either way. */
	async release(name: OpsLockName, token: string): Promise<void> {
		const current = await this.leases.read(leaseName(name));
		const held = current?.token === token;
		if (held) await this.leases.release(this.handle(name, token));
		await this.record('ops.lock.release', name, {
			released: held,
			...(held && current ? readHolder(current.holder) : {}),
		});
	}

	/** Who holds the lock now, or nulls when nobody does (given back, or never taken). */
	private async conflict(name: OpsLockName): Promise<OpsLockConflict> {
		const current = await this.leases.read(leaseName(name));
		if (!current?.holder) return { holder: null, kind: null, until: null };
		const { holder, kind } = readHolder(current.holder);
		return { holder, kind, until: current.until.toISOString() };
	}

	/** Renew and release need only the lease's name and token. */
	private handle(name: OpsLockName, token: string): JobLease {
		return {
			name: leaseName(name),
			holder: '',
			token,
			acquiredAt: new Date(0),
			until: new Date(0),
			nextRunAt: null,
			mark: null,
		};
	}

	private async record(action: string, name: OpsLockName, metadata: Record<string, unknown>): Promise<void> {
		await this.audit.append({
			id: `aud_${randomUUID()}`,
			actorUserId: null,
			targetUserId: null,
			audience: 'system',
			action,
			entityType: 'ops_lock',
			entityId: name,
			severity: action === 'ops.lock.take_refused' ? 'warn' : 'info',
			retentionTier: 'catalog_admin',
			diffs: [],
			metadata: { lock: name, ...metadata },
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		});
	}
}
