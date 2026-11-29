import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';

import { CHECKOUT_GATEWAYS } from '../infra/tokens';
import type { CheckoutGateways } from '../infra/payment-gateway-factory';
import { paypalDisputeNotice, type PayPalDisputeEvent } from './paypal-dispute-notice';
import { PaymentDisputesService } from './payment-disputes.service';

export const DISPUTE_CHECK_MS = 60 * 60_000;
/** How far back each check looks; the same case is never drafted twice, so the overlap is safe. */
const LOOK_BACK_MS = 7 * 24 * 60 * 60_000;

/**
 * The scheduled check of PayPal's dispute list (30 Nov 2026): every hour, disputes opened in the last week become drafts
 * on their orders, the same as PayPal's notices make. Local machines rely on it (PayPal can't reach them); on staging and
 * production it catches a missed notice. When PayPal refuses the call (the app's "Customer disputes" feature is off), it
 * says so once and tries again next time.
 */
@Injectable()
export class DisputeCheck implements OnApplicationBootstrap, OnApplicationShutdown {
	private readonly logger = new Logger('DisputeCheck');
	private timer: NodeJS.Timeout | null = null;
	private warned = false;

	constructor(
		@Inject(CHECKOUT_GATEWAYS) private readonly gateways: CheckoutGateways,
		private readonly disputes: PaymentDisputesService,
	) {}

	onApplicationBootstrap(): void {
		if (process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD === '1' || process.env.VITEST) return;
		this.timer = setInterval(() => void this.check(), DISPUTE_CHECK_MS);
		this.timer.unref();
	}

	onApplicationShutdown(): void {
		if (this.timer) clearInterval(this.timer);
	}

	/** One pass; says how many disputes PayPal listed and how many became drafts (null when PayPal refused). */
	async check(now = new Date()): Promise<{ listed: number; drafted: number } | null> {
		const paypal = this.gateways.paypal;
		if (!paypal) return { listed: 0, drafted: 0 };
		let found: Record<string, unknown>[];
		try {
			found = await paypal.listDisputes(new Date(now.getTime() - LOOK_BACK_MS).toISOString());
		} catch (error) {
			if (!this.warned) this.logger.warn(`PayPal's dispute list is not available: ${(error as Error).message}`);
			this.warned = true;
			return null;
		}
		let drafted = 0;
		for (const resource of found) {
			const notice = paypalDisputeNotice(
				{ event_type: 'CUSTOMER.DISPUTE.CREATED', resource } as PayPalDisputeEvent,
				now,
			);
			if (!notice) continue;
			try {
				if (await this.disputes.draft({ ...notice, source: 'scheduled' }, now)) drafted += 1;
			} catch (error) {
				this.logger.warn(`Dispute ${notice.caseId}: ${(error as Error).message}`);
			}
		}
		return { listed: found.length, drafted };
	}
}
