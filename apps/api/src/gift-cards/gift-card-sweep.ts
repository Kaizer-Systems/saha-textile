import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { startGiftCardSendWorker } from '@saha-textile/adapters-queue-bullmq';

import { APP_CONFIG, type AppConfig } from '../config/app-config';

import { GiftCardsService } from './gift-cards.service';

export const GIFT_CARD_SWEEP_MS = 5 * 60_000;

/**
 * Every five minutes: cards for orders paid any way are issued, cards whose day has come are sent, lots past their last
 * day lapse into income, and the 30- and 7-day reminders go out (brief "Gift cards"). Two API copies may both run it;
 * every step is safe to repeat.
 */
@Injectable()
export class GiftCardSweep implements OnApplicationBootstrap, OnApplicationShutdown {
	private readonly logger = new Logger('GiftCardSweep');
	private timer: NodeJS.Timeout | null = null;
	private running = false;
	private worker: ReturnType<typeof startGiftCardSendWorker> | null = null;

	constructor(
		private readonly giftCards: GiftCardsService,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
	) {}

	onApplicationBootstrap(): void {
		if (process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD === '1' || process.env.VITEST) return;
		this.timer = setInterval(() => void this.tick(), GIFT_CARD_SWEEP_MS);
		this.timer.unref();
		// Cards set for a moment: their delayed jobs, kept in Redis, run here (sending nothing twice).
		this.worker = startGiftCardSendWorker(this.config.redis, async (cardId) => {
			await this.giftCards.sendScheduled(cardId);
		});
	}

	async onApplicationShutdown(): Promise<void> {
		if (this.timer) clearInterval(this.timer);
		await this.worker?.close();
	}

	async tick(now = new Date()): Promise<void> {
		if (this.running) return;
		this.running = true;
		try {
			await this.giftCards.sweep(now);
		} catch (error) {
			this.logger.warn(`Sweep failed: ${error instanceof Error ? error.message : 'unknown'}`);
		} finally {
			this.running = false;
		}
	}
}
