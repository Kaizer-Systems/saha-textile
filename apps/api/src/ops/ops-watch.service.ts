import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import {
	OPS_WATCH_KEPT_MS,
	type OpsWatchClaimed,
	type OpsWatchConflict,
	type OpsWatchReport,
	type OpsWatchServer,
	type OpsWatchState,
} from '@saha-textile/contracts';
import type {
	AuditLogRepository,
	JobLease,
	JobLeasePort,
	ServerWatchPort,
	TransactionContext,
	TransactionManagerPort,
} from '@saha-textile/core-domain';

import { JOB_LEASES } from '../infra/cluster/cluster-tokens';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import { AUDIT_LOG_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';

/** The watchers' shared record (MongoServerWatchRepository in the operations module). */
export const SERVER_WATCH = Symbol('ServerWatchPort');
/** One watcher holds a server's rotation change this long while it runs the change. */
export const WATCH_CLAIM_MS = 2 * 60_000;

const claimName = (server: OpsWatchServer) => `watch-rotation:${server}`;

export type OpsWatchOutcome<T> = { ok: true; value: T } | { ok: false; conflict: OpsWatchConflict };

/**
 * The servers' health watchers on the operations address (droplet brief R3-E d): each watcher's report, every
 * server's rotation, and the claim one watcher takes before it changes a server's rotation, so two watchers never
 * change the same server at once. The claim is a database lease on the timed jobs' leases, under its own prefix; every
 * claim and every recorded change goes to the audit trail as a system action (never an address or a token).
 */
@Injectable()
export class OpsWatchService {
	constructor(
		@Inject(SERVER_WATCH) private readonly store: ServerWatchPort,
		@Inject(JOB_LEASES) private readonly leases: JobLeasePort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	report(watcher: OpsWatchServer, report: OpsWatchReport): Promise<void> {
		return this.store.report(watcher, report.self, report.views);
	}

	async state(): Promise<OpsWatchState> {
		const read = await this.store.read(OPS_WATCH_KEPT_MS);
		return {
			at: read.at.toISOString(),
			watchers: read.reports.map((report) => ({
				watcher: report.watcher,
				at: report.at.toISOString(),
				self: report.self,
				views: report.views,
			})),
			rotation: read.rotations.map((rotation) => ({ ...rotation, at: rotation.at.toISOString() })),
		};
	}

	async claim(
		server: OpsWatchServer,
		watcher: OpsWatchServer,
		direction: 'in' | 'out',
	): Promise<OpsWatchOutcome<OpsWatchClaimed>> {
		const lease = await this.leases.acquire(claimName(server), `${watcher}|${direction}`, WATCH_CLAIM_MS);
		if (!lease) {
			const conflict = await this.conflict(server);
			await this.record('ops.watch.claim_refused', server, { watcher, direction, heldBy: conflict.holder });
			return { ok: false, conflict };
		}
		await this.record('ops.watch.claim', server, { watcher, direction });
		return { ok: true, value: { token: lease.token, until: lease.until.toISOString() } };
	}

	/** Records the change the claimant made, and gives the claim back; a token that does not hold it changes nothing. */
	async rotated(
		server: OpsWatchServer,
		watcher: OpsWatchServer,
		token: string,
		state: 'in' | 'out',
	): Promise<OpsWatchOutcome<null>> {
		const current = await this.leases.read(claimName(server));
		if (current?.token !== token) return { ok: false, conflict: await this.conflict(server) };
		await this.transactions.withTransaction(async (context) => {
			await this.store.setRotation(server, state, watcher);
			await this.record('ops.watch.rotated', server, { watcher, state }, context);
		});
		// The claim is given back last: a stop before it leaves a claim that lapses by itself.
		await this.leases.release(current);
		return { ok: true, value: null };
	}

	private async conflict(server: OpsWatchServer): Promise<OpsWatchConflict> {
		const current: JobLease | null = await this.leases.read(claimName(server));
		return current?.holder
			? { holder: current.holder.split('|', 1).join(''), until: current.until.toISOString() }
			: { holder: null, until: null };
	}

	private async record(
		action: string,
		server: OpsWatchServer,
		metadata: Record<string, unknown>,
		context?: TransactionContext,
	): Promise<void> {
		await this.audit.append(
			{
				id: `aud_${randomUUID()}`,
				actorUserId: null,
				targetUserId: null,
				audience: 'system',
				action,
				entityType: 'server_rotation',
				entityId: server,
				severity: action === 'ops.watch.claim_refused' ? 'warn' : 'info',
				retentionTier: 'catalog_admin',
				diffs: [],
				metadata: { server, ...metadata },
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: new Date().toISOString(),
			},
			context,
		);
	}
}
