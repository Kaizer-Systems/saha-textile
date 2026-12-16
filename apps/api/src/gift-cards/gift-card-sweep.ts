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

	/** Cards set for a moment: their delayed jobs, kept in Redis, run in whichever copy takes them (sending nothing twice). */
	onApplicationBootstrap(): void {
		if (process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD === '1' || process.env.VITEST) return;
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
