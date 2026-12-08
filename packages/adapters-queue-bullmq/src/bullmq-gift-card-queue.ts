import type { GiftCardSendQueuePort } from '@saha-textile/core-domain';
import { type Job, Queue, Worker } from 'bullmq';

import type { RedisConnectionConfig } from './bullmq-media-queue.js';
import { queueTelemetry } from './telemetry';

/** Gift cards set to go at a chosen moment (owner, 7 Dec 2026): one delayed job per card, in its own queue. */
export const GIFT_CARD_QUEUE_NAME = 'saha-textile-gift-cards';

interface SendJobData {
	cardId: string;
}

const connectionOptions = (config: RedisConnectionConfig) => ({
	host: config.host,
	port: config.port,
	db: config.db,
	...(config.password ? { password: config.password } : {}),
	maxRetriesPerRequest: null,
});

/** One job per card: its id names the card, so adding it again (a changed moment) replaces the one waiting. */
export const giftCardJobId = (cardId: string): string => `send-${cardId}`;

/**
 * The API's side of the scheduled sends: a delayed job, kept in Redis (so it survives restarts), tried a few times
 * with a back-off, removed when done. Changing the moment removes the waiting job and adds it again.
 */
export class BullMqGiftCardSendQueue implements GiftCardSendQueuePort {
	private queue: Queue<SendJobData> | null = null;

	constructor(private readonly config: RedisConnectionConfig) {}

	private connect(): Queue<SendJobData> {
		this.queue ??= new Queue<SendJobData>(GIFT_CARD_QUEUE_NAME, {
			connection: connectionOptions(this.config),
			defaultJobOptions: {
				attempts: 5,
				backoff: { type: 'exponential', delay: 60_000 },
				removeOnComplete: true,
				removeOnFail: { age: 7 * 86_400 },
			},
			telemetry: queueTelemetry,
		});
		return this.queue;
	}

	async schedule(cardId: string, at: Date): Promise<void> {
		const queue = this.connect();
		await queue.remove(giftCardJobId(cardId));
		await queue.add(
			'send',
			{ cardId },
			{ jobId: giftCardJobId(cardId), delay: Math.max(0, at.getTime() - Date.now()) },
		);
	}

	async cancel(cardId: string): Promise<void> {
		await this.connect().remove(giftCardJobId(cardId));
	}

	async close(): Promise<void> {
		await this.queue?.close();
	}
}

/** The worker side: each due job sends its card through the handler (which sends nothing twice). */
export function startGiftCardSendWorker(
	config: RedisConnectionConfig,
	send: (cardId: string) => Promise<void>,
): Worker<SendJobData> {
	return new Worker<SendJobData>(GIFT_CARD_QUEUE_NAME, (job: Job<SendJobData>) => send(job.data.cardId), {
		connection: connectionOptions(config),
		concurrency: 2,
		telemetry: queueTelemetry,
	});
}
