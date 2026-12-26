import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { PaymentRequestRepository } from '@saha-textile/core-domain';

import { defineJob, ScheduledJobs } from '../infra/cluster';
import { PAYMENT_REQUEST_REPOSITORY } from '../infra/tokens';
import { PaymentRequestsService } from './payment-requests.service';

/** Every minute: a link ends at its exact time (£/$ links: owner, 1 Dec), and its gateway is asked about it then. */
export const REQUEST_SWEEP_MS = 60_000;
/** The round's lease: one copy asks the gateways at a time; a copy that stops lets it lapse after this. */
export const REQUEST_SWEEP_LEASE_MS = 5 * 60_000;
const BATCH = 50;

/**
 * Payment requests that ran out, and those whose gateway still has to be asked (brief pl05, ol03; audit R1-04, A-40).
 *
 * Ran out: every minute an active request past its expiry is marked expired and its order's payment status is worked
 * out again, so the order shows "Link expired, unpaid" under Needs attention until staff send a new one. Reads already
 * treat an out-of-date request as inactive; this keeps the stored state and the list filter in step. The gateway is
 * asked about it first (`closeAtEnd`): paid, it is recorded instead; open, the gateway's request is stopped where it can
 * be, without an email; still processing or not answering, it waits for the next pass.
 *
 * To be asked again (`askAgainAt`): a request that ended here while its gateway's own link may still be open or paid
 * (the order was cancelled, or paid another way), and one still being made because the gateway's answer never came
 * (`askAgain`).
 *
 * The round is a timed job (`payment-request-round`, N-03): one API copy runs it at a time under a lease, so each
 * link is asked about and stopped at its gateway once per round, not once per copy. Each write is guarded by the
 * request's own status, the order's save by its revision and a payment by its gateway key, for a round that outlives
 * its lease.
 */
@Injectable()
export class PaymentRequestSweep implements OnModuleInit {
	private readonly logger = new Logger('PaymentRequestSweep');

	constructor(
		@Inject(PAYMENT_REQUEST_REPOSITORY)
		private readonly requests: Pick<PaymentRequestRepository, 'listExpired' | 'listToAskAgain'>,
		@Inject(PaymentRequestsService)
		private readonly links: Pick<PaymentRequestsService, 'closeAtEnd' | 'expire' | 'askAgain'>,
		private readonly jobs: ScheduledJobs,
	) {}

	onModuleInit(): void {
		this.jobs.register(
			defineJob({
				name: 'payment-request-round',
				every: REQUEST_SWEEP_MS,
				leaseMs: REQUEST_SWEEP_LEASE_MS,
				// Every minute: a run row only when a link was marked or the round failed.
				record: 'work-only',
				run: async ({ signal }) => {
					const marked = await this.sweep(new Date(), signal);
					return marked ? `${marked} marked expired` : undefined;
				},
			}),
		);
	}

	/**
	 * One pass; returns how many requests it marked expired. A failure on one order never stops the rest; the round
	 * stops between requests when it is told to.
	 */
	async sweep(now = new Date(), signal?: AbortSignal): Promise<number> {
		let marked = 0;
		try {
			for (const request of await this.requests.listExpired(now, BATCH)) {
				if (signal?.aborted) break;
				try {
					const end = await this.links.closeAtEnd(request, now);
					if (end === 'paid' || end === 'waiting') continue;
					if (await this.links.expire(request, end, now)) marked += 1;
				} catch (error) {
					this.logger.warn(
						`Request ${request.number} could not be marked expired: ${error instanceof Error ? error.message : 'unknown'}`,
					);
				}
			}
			for (const request of await this.requests.listToAskAgain(now, BATCH)) {
				if (signal?.aborted) break;
				try {
					await this.links.askAgain(request, now);
				} catch (error) {
					this.logger.warn(
						`Request ${request.number} could not be asked about again: ${error instanceof Error ? error.message : 'unknown'}`,
					);
				}
			}
		} catch (error) {
			this.logger.warn(
				`Requests to end or ask about could not be read: ${error instanceof Error ? error.message : 'unknown'}`,
			);
		}
		return marked;
	}
}
