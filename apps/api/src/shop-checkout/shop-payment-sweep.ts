import { Inject, Injectable, type OnModuleInit, Optional } from '@nestjs/common';

import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import { ShopPaymentsService } from './shop-payments.service';

export const SHOP_PAYMENT_SWEEP_MS = 60_000;

/**
 * Every minute: asks the gateways again about shop payments still pending (spaced out per attempt, so
 * the gateways' rate limits hold), and lets go of holds whose 15 minutes ran out (OD1). CCAvenue sends
 * a return that can be lost or late, so this is what settles a payment whose return never arrived.
 * One copy runs each round, under the `shop-payment-round` lease (droplet brief round 3, A-03); every step
 * is still safe to repeat, because a lease can lapse under a slow round.
 */
@Injectable()
export class ShopPaymentSweep implements OnModuleInit {
	constructor(
		private readonly payments: ShopPaymentsService,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'shop-payment-round',
				every: SHOP_PAYMENT_SWEEP_MS,
				leaseMs: 2 * SHOP_PAYMENT_SWEEP_MS,
				run: () => this.round(),
			}),
		);
	}

	/** One round; what it did, for the run record. */
	async round(): Promise<string> {
		const { checked, released, cancelled } = await this.payments.sweep();
		return `checked ${checked}, released ${released}, cancelled ${cancelled}`;
	}
}
