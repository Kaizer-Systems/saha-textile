import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import type { AuditLog, ShopEvent } from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	heldOfferSmsEventCheck,
	type ShopEventRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import { AUDIT_LOG_REPOSITORY, SHOP_EVENT_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { EventMessenger } from './event-messenger';

/** How often the job looks for a published event whose message is still to go. */
export const EVENT_MESSAGE_SWEEP_MS = 60_000;
/** The job's lease: one copy sends at a time; a copy that stops lets it lapse after this. */
export const EVENT_MESSAGE_LEASE_MS = 2 * EVENT_MESSAGE_SWEEP_MS;

/**
 * Sends the customer message of an event Publish has armed (`messageQueuedAt`), so Publish itself answers at once.
 *
 * The timed job `event-message` runs every minute in one API copy at a time (a lease) and works through the list of
 * people who agreed. The event is read again before every email: one cancelled, unpublished or over by then stops the
 * emails not sent yet. A run that is stopped, or whose copy goes away, leaves the event waiting, and the next one goes
 * through the list again: every message carries the event's and the person's key, so the ones already sent are not sent
 * twice, by this copy or another. `messageSentAt` is noted once the whole list is done, that field alone, with its line
 * in the edit log.
 */
@Injectable()
export class EventMessageJob implements OnModuleInit {
	private readonly logger = new Logger('EventMessageJob');

	constructor(
		@Inject(SHOP_EVENT_REPOSITORY)
		private readonly events: Pick<ShopEventRepository, 'listPublished' | 'findById' | 'markMessageSent'>,
		@Inject(EventMessenger) private readonly messenger: Pick<EventMessenger, 'announce'>,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'event-message',
				every: EVENT_MESSAGE_SWEEP_MS,
				leaseMs: EVENT_MESSAGE_LEASE_MS,
				// Every minute: a run row only when a message was waiting.
				record: 'work-only',
				run: ({ signal }) => this.send(signal),
			}),
		);
	}

	/** One run: every event whose message is waiting. One that fails is left for the next run; the others still go. */
	async send(signal: AbortSignal, clock: () => Date = () => new Date()): Promise<string | undefined> {
		const done: string[] = [];
		for (const { id, name, messageQueuedAt, messageSentAt } of await this.events.listPublished()) {
			if (!messageQueuedAt || messageSentAt) continue;
			try {
				const outcome = await this.sendOne(id, signal, clock);
				if (outcome) done.push(`${name}: ${outcome}`);
			} catch (error) {
				this.logger.error(`Event ${id}: ${error instanceof Error ? error.message : 'unknown'}`);
				done.push(`${name}: stopped by a fault, goes on in the next run`);
			}
		}
		return done.length ? done.join('; ') : undefined;
	}

	/** One event's message, for as long as the event stands and this run holds its lease; what became of it. */
	private async sendOne(id: string, signal: AbortSignal, clock: () => Date): Promise<string | undefined> {
		let whole = true;
		const current = async (): Promise<ShopEvent | null> => {
			const event = signal.aborted ? null : await this.events.findById(id);
			if (event && !heldOfferSmsEventCheck(event, clock())) return event;
			whole = false;
			return null;
		};
		const event = await current();
		if (!event) return undefined;
		const messages = await this.messenger.announce(event, current);
		await this.transactions.withTransaction(async (context) => {
			if (whole) await this.events.markMessageSent(id, clock().toISOString());
			await this.record(event, messages, whole, clock(), context);
		});
		return whole ? `${messages} messages` : `${messages} messages, then stopped`;
	}

	private async record(
		event: ShopEvent,
		messages: number,
		whole: boolean,
		now: Date,
		context: TransactionContext,
	): Promise<void> {
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId: null,
			targetUserId: null,
			audience: 'system',
			action: `event.${event.type}.message`,
			entityType: 'shop_event',
			entityId: event.id,
			severity: 'info',
			retentionTier: 'catalog_admin',
			diffs: [],
			metadata: { messages, finished: whole },
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: now.toISOString(),
		};
		await this.audit?.append(entry, context);
	}
}
