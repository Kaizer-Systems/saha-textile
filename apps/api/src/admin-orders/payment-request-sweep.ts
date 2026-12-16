import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { PaymentRequestRepository, TransactionManagerPort } from '@saha-textile/core-domain';

import { defineJob, ScheduledJobs } from '../infra/cluster';
import { PAYMENT_REQUEST_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { AdminOrdersService } from './admin-orders.service';
import { PaymentRequestsService } from './payment-requests.service';

/** Every minute: a £/$ link ends at its exact time (owner, 1 Dec), and PayPal is asked about it then. */
export const REQUEST_SWEEP_MS = 60_000;
/** The round's lease: one copy asks PayPal at a time; a copy that stops lets it lapse after this. */
export const REQUEST_SWEEP_LEASE_MS = 5 * 60_000;
const BATCH = 50;
const SYSTEM = { id: null, name: 'System' };

/**
 * Payment requests that ran out (brief pl05, ol03): every minute an active request past its expiry is marked expired
 * and its order's payment status is worked out again, so the order shows "Link expired, unpaid" under Needs attention
 * until staff send a new one. Reads already treat an out-of-date request as inactive; this keeps the stored state and
 * the list filter in step. A PayPal request is first asked about once (£/$ links brief, owner 1 Dec): paid, it is
 * recorded instead; open, PayPal's request is cancelled without an email; still processing or not answering, it waits
 * for the next pass.
 *
 * The round is a timed job (`payment-request-round`, N-03): one API copy runs it at a time under a lease, so each
 * expired link is asked about and cancelled at PayPal once per round, not once per copy. The order's save stays
 * guarded by its revision and a payment by its gateway key, for a round that outlives its lease.
 */
@Injectable()
export class PaymentRequestSweep implements OnModuleInit {
	private readonly logger = new Logger('PaymentRequestSweep');

	constructor(
		private readonly orders: AdminOrdersService,
		@Inject(PAYMENT_REQUEST_REPOSITORY) private readonly requests: PaymentRequestRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(PaymentRequestsService) private readonly links: Pick<PaymentRequestsService, 'closeAtEnd'>,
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
			const expired = await this.requests.listExpired(now, BATCH);
			for (const request of expired) {
				if (signal?.aborted) break;
				try {
					const end = request.gateway === 'paypal' ? await this.links.closeAtEnd(request, now) : 'expired';
					if (end === 'paid' || end === 'waiting') continue;
					await this.transactions.withTransaction(async (context) => {
						await this.requests.save(
							{
								...request,
								status: 'expired',
								...(end === 'cancelled' ? { gatewayCancelled: true } : {}),
							},
							context,
						);
						const order = await this.orders.get(request.orderId);
						await this.orders.settle(order, order.revision, SYSTEM, now.toISOString(), context, {
							kind: 'paymentRequest',
							detail: { number: request.number, expired: true },
						});
					});
					marked += 1;
				} catch (error) {
					this.logger.warn(
						`Request ${request.number} could not be marked expired: ${error instanceof Error ? error.message : 'unknown'}`,
					);
				}
			}
		} catch (error) {
			this.logger.warn(
				`Expired requests could not be read: ${error instanceof Error ? error.message : 'unknown'}`,
			);
		}
		return marked;
	}
}
