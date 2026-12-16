import {
	Inject,
	Injectable,
	type OnApplicationBootstrap,
	type OnApplicationShutdown,
	type OnModuleInit,
	Optional,
} from '@nestjs/common';
import { startGiftCardSendWorker } from '@saha-textile/adapters-queue-bullmq';

import { APP_CONFIG, type AppConfig } from '../config/app-config';
import type { ClusterOptions } from '../infra/cluster/cluster-config';
import { CLUSTER_OPTIONS } from '../infra/cluster/cluster-tokens';
import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';

import { GiftCardsService } from './gift-cards.service';

export const GIFT_CARD_SWEEP_MS = 5 * 60_000;

/**
 * Every five minutes: cards for orders paid any way are issued, cards whose day has come are sent, lots past their last
 * day lapse into income, and the 30- and 7-day reminders go out (brief "Gift cards"). One copy runs each round, under
 * the `gift-card-round` lease (droplet brief round 3, A-03); every step is still safe to repeat.
 */
@Injectable()
export class GiftCardSweep implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
	private worker: ReturnType<typeof startGiftCardSendWorker> | null = null;

	constructor(
		private readonly giftCards: GiftCardsService,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
		@Optional() @Inject(CLUSTER_OPTIONS) private readonly cluster: Pick<ClusterOptions, 'timers'> | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'gift-card-round',
				every: GIFT_CARD_SWEEP_MS,
				leaseMs: GIFT_CARD_SWEEP_MS,
				run: () => this.round(),
			}),
		);
	}

	/**
	 * Cards set for a moment: their delayed jobs, kept in Redis, run in whichever API copy takes them (BullMQ hands each
	 * job to one consumer, and a send checks `sentAt` and carries its message key). Only the long-running API consumes
	 * them: a script or a test composes the application with background work off, and never opens the queue.
	 */
	onApplicationBootstrap(): void {
		if (!this.cluster?.timers) return;
		this.worker = startGiftCardSendWorker(this.config.redis, async (cardId) => {
			await this.giftCards.sendScheduled(cardId);
		});
	}

	async onApplicationShutdown(): Promise<void> {
		await this.worker?.close();
	}

	/** One round; what it did, for the run record. */
	async round(now = new Date()): Promise<string> {
		const { issued, sent, lapsed, reminded } = await this.giftCards.sweep(now);
		return `issued ${issued}, sent ${sent}, lapsed ${lapsed}, reminded ${reminded}`;
	}
}
