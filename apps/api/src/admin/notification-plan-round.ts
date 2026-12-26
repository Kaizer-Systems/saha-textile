import { randomUUID } from 'node:crypto';

import { Inject, Injectable, type OnModuleInit, Optional } from '@nestjs/common';
import type { NotificationChannelSettings } from '@saha-textile/contracts';
import {
	planPeriodAfter,
	type AuditLogRepository,
	type NotificationSettingsRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import { AUDIT_LOG_REPOSITORY, NOTIFICATION_SETTINGS_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';

/** How often the job looks for a plan whose period is over, or one used up. */
export const NOTIFICATION_PLAN_ROUND_MS = 60_000;
export const NOTIFICATION_PLAN_LEASE_MS = 2 * NOTIFICATION_PLAN_ROUND_MS;

const named = (row: Pick<NotificationChannelSettings, 'channel' | 'category'>) => `${row.channel} ${row.category}`;

/**
 * The message plans' periods (Settings › Notification settings). Every minute, in one API copy at a time (a lease):
 *
 * - a plan whose period is over starts its count again, and its next start is set by the plan's own period;
 * - a plan that is used up and set to "Turn off at the limit" is turned off, with an audit row, and stays off until a
 *   person turns it on. Without that choice the limit only holds messages back, and they go again by themselves with
 *   the new period.
 *
 * Each is one guarded write on the row as it was read (its own start, its own count), so two copies, or a run that
 * overlaps another, start a period once and turn a plan off once. The limit itself is held by every send, never here.
 */
@Injectable()
export class NotificationPlanRound implements OnModuleInit {
	constructor(
		@Inject(NOTIFICATION_SETTINGS_REPOSITORY) private readonly settings: NotificationSettingsRepository,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'notification-plan-round',
				every: NOTIFICATION_PLAN_ROUND_MS,
				leaseMs: NOTIFICATION_PLAN_LEASE_MS,
				// Every minute: a run row only when it started a period or turned a plan off.
				record: 'work-only',
				run: () => this.run(),
			}),
		);
	}

	async run(now = new Date()): Promise<string | undefined> {
		const said: string[] = [];
		for (const row of await this.settings.listSettings()) {
			const started = row.periodResetAt ? new Date(row.periodResetAt) : null;
			if (!started) {
				// A plan from before periods: its count runs on to the first start.
				await this.settings.startPeriod(row, planPeriodAfter(row.planPeriod, now).toISOString(), false);
			} else if (started <= now) {
				const next = planPeriodAfter(row.planPeriod, now).toISOString();
				if (await this.settings.startPeriod(row, next, true))
					said.push(`${named(row)}: count started again after ${row.usedThisPeriod}`);
			} else if (await this.turnOffAtLimit(row, now)) said.push(`${named(row)}: turned off at its limit`);
		}
		return said.length ? said.join('; ') : undefined;
	}

	/** Turned off and logged as one: no plan is ever off with nothing saying why. */
	private turnOffAtLimit(row: NotificationChannelSettings, now: Date): Promise<boolean> {
		const usedUp = row.planLimit !== null && row.usedThisPeriod >= row.planLimit;
		if (!row.enabled || !row.autoDisableAtLimit || !usedUp) return Promise.resolve(false);
		const at = now.toISOString();
		return this.transactions.withTransaction(async (context) => {
			if (!(await this.settings.stopAtLimit(row, at, context))) return false;
			await this.audit.append(
				{
					id: `audit_${randomUUID()}`,
					actorUserId: null,
					targetUserId: null,
					audience: 'admin',
					action: 'notification.channel.stopped_at_limit',
					entityType: 'notification',
					entityId: row.id,
					severity: 'warn',
					retentionTier: 'catalog_admin',
					diffs: [
						{ field: 'channel', after: row.channel },
						{ field: 'category', after: row.category },
						{ field: 'enabled', before: true, after: false },
						{ field: 'planLimit', after: row.planLimit },
					],
					metadata: {},
					requestId: null,
					ipHash: null,
					userAgentHash: null,
					createdAt: at,
				},
				context,
			);
			return true;
		});
	}
}
