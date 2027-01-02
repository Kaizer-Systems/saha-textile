import type { GiftCardSendQueuePort } from '@saha-textile/core-domain';
import { type Job, Queue, Worker } from 'bullmq';

import { AnswerLimit, type AnswerLimits } from './answer-limit.js';
import { type RedisConnectionConfig, redisConnectionOptions } from './redis-connection.js';
import { queueTelemetry } from './telemetry';

/** Gift cards set to go at a chosen moment (owner, 7 Dec 2026): one delayed job per card, in its own queue. */
export const GIFT_CARD_QUEUE_NAME = 'saha-textile-gift-cards';

interface SendJobData {
	cardId: string;
}

/** One job per card: its id names the card, so a changed moment moves the job already waiting. */
export const giftCardJobId = (cardId: string): string => `send-${cardId}`;

/**
 * The API's side of the scheduled sends: a delayed job, kept in Redis (so it survives restarts), tried a few times
 * with a back-off, removed when done. Changing the moment moves the waiting job in one step, so a failure leaves the
 * old moment in place rather than no send at all.
 */
export class BullMqGiftCardSendQueue implements GiftCardSendQueuePort {
	private queue: Queue<SendJobData> | null = null;
	private readonly limit: AnswerLimit;

	constructor(
		private readonly config: RedisConnectionConfig,
		limits: AnswerLimits = {},
	) {
		this.limit = new AnswerLimit(limits, () => this.connect().count());
	}

	private connect(): Queue<SendJobData> {
		this.queue ??= new Queue<SendJobData>(GIFT_CARD_QUEUE_NAME, {
			connection: redisConnectionOptions(this.config),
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

	schedule(cardId: string, at: Date): Promise<void> {
		return this.limit.keep(() => this.set(cardId, at));
	}

	private async set(cardId: string, at: Date): Promise<void> {
		const queue = this.connect();
		const jobId = giftCardJobId(cardId);
		const delay = Math.max(0, at.getTime() - Date.now());
		const current = await queue.getJob(jobId);
		if (current && (await current.isDelayed())) {
			// BullMQ moves a waiting job's moment in one Redis script: it either moves or stays as it was. (Removing it
			// and adding it again was two steps, and a failed add left the card with no scheduled send.)
			await current.changeDelay(delay);
			return;
		}
		// Any other job under this id is due, running or failed: it can no longer send the card at a future moment
		// (the job's work re-reads the card's own moment), so clearing it first loses no schedule and frees the id.
		if (current) await queue.remove(jobId);
		await queue.add('send', { cardId }, { jobId, delay });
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
		connection: redisConnectionOptions(config),
		concurrency: 2,
		telemetry: queueTelemetry,
	});
}
