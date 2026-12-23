import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import type { HeldOfferSms, HeldOfferSmsDrop } from '@saha-textile/contracts';
import {
	type HeldOfferSmsRepository,
	type NotificationResult,
	type ShopEventRepository,
	heldOfferSmsEventCheck,
	withinPromotionalHours,
} from '@saha-textile/core-domain';

import { MarketingConsentService } from '../consent/marketing-consent.service';
import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import { HELD_OFFER_SMS_REPOSITORY, SHOP_EVENT_REPOSITORY } from '../infra/tokens';
import { EventMessenger } from './event-messenger';

/** How often the job looks for held offer SMS whose hours have opened. */
export const HELD_OFFER_SMS_SWEEP_MS = 60_000;
/** The job's lease: one copy runs it at a time; a copy that stops lets it lapse after this. */
export const HELD_OFFER_SMS_LEASE_MS = 2 * HELD_OFFER_SMS_SWEEP_MS;
/**
 * How long a run holds a row it took before another may take it over (database clock): well past the sender's own
 * claim on the send key (60 s), so a takeover meets the outbox's answer, never a send still under way.
 */
export const HELD_OFFER_SMS_CLAIM_MS = 5 * 60_000;

type Tally = Map<string, number>;
const add = (tally: Tally, key: string) => tally.set(key, (tally.get(key) ?? 0) + 1);

/**
 * Sends the offer SMS held at Publish once the promotional hours open (owner, 23 Dec 2026: "Offer SMS for a sale
 * published outside 9am–9pm are skipped, not held until morning. Holding them would be a small extra build. - do it.").
 *
 * The timed job `held-offer-sms` runs every minute in one API copy at a time (a lease), and only inside the hours of the
 * dated rule data. Each due row is taken in one conditional write, so a second copy or an overlapping run never takes
 * it too. At the send everything is read again: the event must still be published and not over, and the person's SMS
 * switch still on for their proven Indian mobile; otherwise the row is dropped with the reason. The SMS then goes
 * through the sender under the key it was held with, which checks the kill switches, the switch for that number, the
 * hours and the template once more, and claims the key, so it goes at most once. What each run did is its run row
 * (Release Console › Schedules); a run that found nothing writes none.
 */
@Injectable()
export class HeldOfferSmsJob implements OnModuleInit {
	private readonly logger = new Logger('HeldOfferSmsJob');

	constructor(
		@Inject(HELD_OFFER_SMS_REPOSITORY) private readonly held: HeldOfferSmsRepository,
		@Inject(SHOP_EVENT_REPOSITORY) private readonly events: ShopEventRepository,
		@Inject(MarketingConsentService) private readonly consents: MarketingConsentService,
		@Inject(EventMessenger) private readonly messenger: EventMessenger,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'held-offer-sms',
				every: HELD_OFFER_SMS_SWEEP_MS,
				leaseMs: HELD_OFFER_SMS_LEASE_MS,
				// Every minute: a run row only when it sent or dropped something.
				record: 'work-only',
				run: ({ signal }) => this.release(signal),
			}),
		);
	}

	/** One run: every due row while the hours are open, until none is left or the job is told to stop. */
	async release(signal: AbortSignal, clock: () => Date = () => new Date()): Promise<string | undefined> {
		const tally: Tally = new Map();
		while (!signal.aborted && withinPromotionalHours(clock())) {
			const row = await this.held.claimDue(clock(), HELD_OFFER_SMS_CLAIM_MS);
			if (!row) break;
			add(tally, await this.releaseOne(row, clock()));
		}
		if (!tally.size) return undefined;
		const parts = [...tally].map(([outcome, count]) => `${outcome} ${count}`);
		return `Held offer SMS: ${parts.join(', ')}`;
	}

	/** Sends or drops one row this run took; says what became of it. */
	private async releaseOne(row: HeldOfferSms, now: Date): Promise<string> {
		const event = await this.events.findById(row.eventId);
		if (!event) return this.drop(row, 'event_not_published', now);
		const gone = heldOfferSmsEventCheck(event, now);
		if (gone) return this.drop(row, gone, now);
		const person = await this.consents.recipientById(row.consentRecordId, 'sms');
		if (!person) return this.drop(row, 'no_consent', now);
		let result: NotificationResult;
		try {
			result = await this.messenger.sendSms(event, person);
		} catch (error) {
			// Left as taken: another run takes it over after the claim time and sends under the same key.
			this.logger.warn(
				`Held offer SMS ${row.id} not sent: ${error instanceof Error ? error.message : 'unknown'}`,
			);
			return 'left to retry';
		}
		await this.held.finish(row.id, {
			status: 'sent',
			outcome: result.status,
			outboxEntryId: result.outboxEntryId,
			doneAt: now.toISOString(),
		});
		return result.status;
	}

	private async drop(row: HeldOfferSms, why: HeldOfferSmsDrop, now: Date): Promise<string> {
		await this.held.finish(row.id, {
			status: 'dropped',
			outcome: why,
			outboxEntryId: null,
			doneAt: now.toISOString(),
		});
		return `dropped ${why}`;
	}
}
