import { Inject, Injectable } from '@nestjs/common';
import {
	endMoment,
	type MessageOutboxRepository,
	type QueueStatsPort,
	type ShopEventRepository,
} from '@saha-textile/core-domain';
import type { MessageOutboxEntry, OpsJobs, OpsMessages, OpsSaleEvents } from '@saha-textile/contracts';

import { MESSAGE_OUTBOX_REPOSITORY, QUEUE_STATS, SHOP_EVENT_REPOSITORY } from '../infra/tokens';

const CHANNELS = ['sms', 'email', 'whatsapp'] as const;
type Status = MessageOutboxEntry['status'];

/** Read-only summaries for the operations address: counts and statuses, nothing personal. */
@Injectable()
export class OpsService {
	constructor(
		@Inject(QUEUE_STATS) private readonly queues: Pick<QueueStatsPort, 'counts'>,
		@Inject(MESSAGE_OUTBOX_REPOSITORY) private readonly outbox: MessageOutboxRepository,
		@Inject(SHOP_EVENT_REPOSITORY) private readonly events: Pick<ShopEventRepository, 'listPublished'>,
	) {}

	async jobs(now = new Date()): Promise<OpsJobs> {
		return { at: now.toISOString(), queues: await this.queues.counts() };
	}

	/**
	 * Sale events coming up and running, soonest start first, for the on-server scaler (SC7): ids and times only.
	 * A sale whose end has passed is left out even before the event clock ends it.
	 */
	async saleEvents(now = new Date()): Promise<OpsSaleEvents> {
		const events = (await this.events.listPublished())
			.flatMap((event) =>
				event.type === 'sale' && event.startsAt && event.endsAt && endMoment(event.endsAt) > now
					? [{ id: event.id, startsAt: event.startsAt, endsAt: event.endsAt }]
					: [],
			)
			.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
		return { at: now.toISOString(), events };
	}

	async messages(hours: number, now = new Date()): Promise<OpsMessages> {
		const since = new Date(now.getTime() - hours * 3_600_000).toISOString();
		const count = async (channel: (typeof CHANNELS)[number], status?: Status) =>
			(await this.outbox.list({ channel, from: since, ...(status ? { status } : {}), page: 1, pageSize: 1 }))
				.total;
		const channels = [];
		for (const channel of CHANNELS) {
			const total = await count(channel);
			if (!total) continue;
			const [sent, delivered, undelivered, refused, queued] = await Promise.all([
				count(channel, 'sent'),
				count(channel, 'delivered'),
				count(channel, 'undelivered'),
				count(channel, 'failed'),
				count(channel, 'queued'),
			]);
			// A message the provider accepted and then could not deliver counts as failed, beside those it refused, so the
			// rest (held back by a switch, consent or the plan) stays `suppressed`.
			const failed = refused + undelivered;
			channels.push({
				channel,
				total,
				sent,
				delivered,
				failed,
				queued,
				suppressed: Math.max(0, total - sent - delivered - failed - queued),
			});
		}
		const recent = (await this.outbox.list({ from: since, page: 1, pageSize: 20 })).items.map((m) => ({
			at: m.createdAt,
			channel: m.channel,
			category: m.category,
			template: m.templateKey,
			status: m.status,
		}));
		return { at: now.toISOString(), since, channels, recent };
	}
}
