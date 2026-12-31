import type { QueueCounts, QueueSchedule, QueueStatsPort } from '@saha-textile/core-domain';
import { Queue } from 'bullmq';

import { DOCUMENT_QUEUE_NAME, LONG_DOCUMENT_QUEUE_NAME } from './bullmq-document-queue.js';
import { MEDIA_QUEUE_NAME } from './bullmq-media-queue.js';
import { type RedisConnectionConfig, redisConnectionOptions } from './redis-connection.js';

/** The counts BullMQ keeps for a queue, as `getJobCounts` answers them. */
type JobCounts = Record<string, number>;

/** Opens a queue only to read its counts, then closes it. */
export type CountQueue = (name: string) => Promise<JobCounts>;

/**
 * Opens a queue for one read, then closes it. It does not listen to the Sentinels for a new main Redis: a read is over
 * long before it would matter, and closing a queue leaves those listeners open (BullMQ sends QUIT, and ioredis closes
 * them only when it is told to disconnect). The counts are read every 30 seconds, so the connections left behind filled
 * the links between the servers within half an hour.
 */
async function withQueue<T>(config: RedisConnectionConfig, name: string, read: (queue: Queue) => Promise<T>) {
	const options = redisConnectionOptions(config);
	const queue = new Queue(name, {
		connection: options.sentinels ? { ...options, failoverDetector: false } : options,
	});
	try {
		return await read(queue);
	} finally {
		await queue.close();
	}
}

/** The page is not kept waiting for a Redis that is away: its commands would wait until it is back. */
export const SCHEDULES_WAIT_MS = 2_000;

const answeredInTime = async <T>(read: Promise<T>): Promise<T> => {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<never>((_, refuse) => {
		timer = setTimeout(() => refuse(new Error('No answer in time')), SCHEDULES_WAIT_MS);
	});
	try {
		return await Promise.race([read, late]);
	} finally {
		clearTimeout(timer);
	}
};

const openAndCount =
	(config: RedisConnectionConfig): CountQueue =>
	(name) =>
		withQueue(config, name, (queue) => queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed'));

/**
 * Counts of every queue the worker serves, read for the operations address. A queue Redis cannot
 * answer for is left out rather than failing the whole read.
 */
export class BullMqQueueStats implements QueueStatsPort {
	private readonly count: CountQueue;

	constructor(
		private readonly config: RedisConnectionConfig,
		private readonly names: readonly string[] = [MEDIA_QUEUE_NAME, DOCUMENT_QUEUE_NAME, LONG_DOCUMENT_QUEUE_NAME],
		count?: CountQueue,
	) {
		this.count = count ?? openAndCount(config);
	}

	async counts(): Promise<QueueCounts[]> {
		const out: QueueCounts[] = [];
		for (const queue of this.names) {
			try {
				const c = await this.count(queue);
				out.push({
					queue,
					waiting: c['waiting'] ?? 0,
					active: c['active'] ?? 0,
					delayed: c['delayed'] ?? 0,
					failed: c['failed'] ?? 0,
					completed: c['completed'] ?? 0,
				});
			} catch {
				// Redis did not answer for this queue: the screen shows it as unread.
			}
		}
		return out;
	}

	/** The worker's recurring jobs and when each is next due (BullMQ's job schedulers, all on the media queue). */
	async schedules(): Promise<QueueSchedule[]> {
		try {
			const found = await answeredInTime(
				withQueue(this.config, MEDIA_QUEUE_NAME, (queue) => queue.getJobSchedulers(0, -1)),
			);
			return found.flatMap(({ key, next }) => (next ? [{ scheduler: key, nextAt: new Date(next) }] : []));
		} catch {
			// Redis did not answer: the page shows no next run for these.
			return [];
		}
	}
}
