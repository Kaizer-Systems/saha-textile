import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import type { RefundVoucher, WorklistRow } from '@saha-textile/contracts';
import {
	byLongestUnasked,
	daysWithoutAnswer,
	istDay,
	type OrderSettingsRepository,
	refundReaskDue,
	refundUnfinished,
	type RefundVoucherRepository,
	waitsForGateway,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { everyPage } from '../common/every-page';
import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import { ORDER_SETTINGS_REPOSITORY, REFUND_VOUCHER_REPOSITORY } from '../infra/tokens';
import { listReach } from '../locations/location-reach.guard';
import { LocationsService } from '../locations/locations.service';
import { RefundVouchersService } from '../returns/refund-vouchers.service';

/** How often the round looks for refunds that are due to be asked about; how long each one waits is a setting. */
export const REFUND_REASK_ROUND_MS = 5 * 60_000;
/** The round's lease: one copy asks the gateways at a time; a copy that stops lets it lapse after this. */
export const REFUND_REASK_LEASE_MS = 15 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** "2,100" or "1,850.50": rupees with Indian grouping, English digits in every language (BN rules). */
const amountWords = (rupees: number) =>
	rupees.toLocaleString('en-IN', {
		minimumFractionDigits: Number.isInteger(rupees) ? 0 : 2,
		maximumFractionDigits: 2,
	});

/**
 * Refunds that are not finished (audit L-09; lead's decision, 23 Dec 2026). A gateway that gave no answer leaves its
 * refund voucher "waiting", and a server that stops between a cancel and its refunds leaves their vouchers "to send".
 *
 * The round (`refund-reask-round`, one API copy at a time under its lease) takes each of them that is due by the setting
 * and resumes it from its own row through the voucher's own step (`RefundVouchersService.retry`). For a gateway refund
 * the gateway's refund list is read for the voucher's reference, a refund the gateway made or refused is saved on that
 * voucher, and only when the gateway holds none is the refund asked for again, with the same reference. A refund that
 * needs no gateway moves its money and posts, as it would have at once; one out of a cash box is left to a person of the
 * box, who alone knows that the cash was handed over. It never makes a voucher. Safe with two copies
 * and a lapsed lease: the gateway knows the reference, the voucher is saved over the copy that was read (one copy's
 * answer stands, the other's whole step is undone), and the books take one entry per voucher.
 *
 * A refund with no answer for the set number of days shows on the Worklist (Accounts) for those who may refund, at
 * the places they work at, until it is answered; worked out from the vouchers at each read, nothing is stored.
 *
 * It sits with the disputes because that module already holds the other timed gateway check and may import the
 * refund vouchers' module; the orders module cannot (the refund vouchers' module imports it).
 */
@Injectable()
export class RefundReask implements OnModuleInit {
	private readonly logger = new Logger('RefundReask');

	constructor(
		@Inject(REFUND_VOUCHER_REPOSITORY) private readonly vouchers: Pick<RefundVoucherRepository, 'list'>,
		@Inject(ORDER_SETTINGS_REPOSITORY) private readonly settings: Pick<OrderSettingsRepository, 'get'>,
		@Inject(RefundVouchersService)
		private readonly refunds: Pick<RefundVouchersService, 'retry' | 'leavesCashBox'>,
		@Inject(LocationsService) private readonly locations: Pick<LocationsService, 'scope'>,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'refund-reask-round',
				every: REFUND_REASK_ROUND_MS,
				leaseMs: REFUND_REASK_LEASE_MS,
				// A run row only when a gateway was asked, or the round failed.
				record: 'work-only',
				run: async ({ signal }) => {
					const done = await this.sweep(new Date(), signal);
					return done.asked ? `${done.asked} asked again; ${done.answered} answered` : undefined;
				},
			}),
		);
	}

	/** Every unfinished refund, the one left alone the longest first: none waits behind newer ones. */
	private async unfinished(now: Date): Promise<RefundVoucher[]> {
		const found: RefundVoucher[] = [];
		// Every voucher's day: from the start of time to tomorrow in India (a list range; it decides nothing).
		const range = { from: istDay(new Date(0)), to: istDay(new Date(now.getTime() + DAY_MS)), search: '' };
		for (const status of ['waiting_for_gateway', 'to_send'] as const) {
			const saved = await everyPage((page) => this.vouchers.list({ ...range, status, ...page }));
			found.push(...saved.filter(refundUnfinished));
		}
		return found.sort(byLongestUnasked);
	}

	/**
	 * One round: each unfinished refund that is due is resumed from its own row. A failure on one (its gateway is down,
	 * the other copy answered it first) never stops the rest; the round stops between vouchers when it is told to.
	 */
	async sweep(now = new Date(), signal?: AbortSignal): Promise<{ asked: number; answered: number }> {
		const { refundReaskAfterMinutes } = await this.settings.get();
		let asked = 0;
		let answered = 0;
		for (const voucher of await this.unfinished(now)) {
			if (signal?.aborted) break;
			if (!refundReaskDue(voucher, now, refundReaskAfterMinutes)) continue;
			try {
				// Cash handed out of a box is a person's to confirm: it waits for "Send it now".
				if (await this.refunds.leavesCashBox(voucher)) continue;
				const next = await this.refunds.retry(voucher.id, null, now);
				asked += 1;
				if (next.status === 'refunded' || next.status === 'failed') answered += 1;
			} catch (error) {
				this.logger.warn(
					`Refund ${voucher.number} could not be asked about: ${error instanceof Error ? error.message : 'unknown'}`,
				);
			}
		}
		return { asked, answered };
	}

	/**
	 * The Worklist's rows (Accounts): each refund with no answer from its gateway for the set number of days
	 * (`refundWaitingWorklistAfterDays`), for those who may refund (Refund › Action), at the places they work at. Nobody
	 * asked for it, so it is never under "Asked by me"; the eye opens the refund voucher, whose own buttons resume it.
	 */
	async worklistRows(principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<WorklistRow[]> {
		if (!principal?.permissions.includes('refund.action')) return [];
		const { refundWaitingWorklistAfterDays } = await this.settings.get();
		const reach = listReach(await this.locations.scope(principal));
		return (await this.unfinished(now))
			.filter(
				(voucher) =>
					waitsForGateway(voucher) &&
					daysWithoutAnswer(voucher, now) >= refundWaitingWorklistAfterDays &&
					(!reach || reach.includes(voucher.locationId)),
			)
			.map((voucher) => ({
				id: `refund_waiting:${voucher.id}`,
				kind: 'refund_waiting' as const,
				needs: 'check' as const,
				area: 'accounts' as const,
				params: {
					number: voucher.number,
					orderNumber: voucher.orderNumber,
					amount: amountWords(voucher.amountINR),
					days: daysWithoutAnswer(voucher, now),
				},
				askedBy: null,
				since: voucher.createdAt,
				open: { path: ['/accounts/refund-vouchers', voucher.id], query: {} },
				answerable: false,
			}));
	}
}
