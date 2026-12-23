import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import type { HeldOfferSms, HeldOfferSmsDrop } from '@saha-textile/contracts';
import {
	type HeldOfferSmsRepository,
	type NotificationResult,
	type ShopEventRepository,
	type SmsSendWindow,
	type SmsWindowRound,
	heldOfferSmsEventCheck,
} from '@saha-textile/core-domain';

import { MarketingConsentService } from '../consent/marketing-consent.service';
import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import { HELD_OFFER_SMS_REPOSITORY, SHOP_EVENT_REPOSITORY, SMS_SEND_WINDOW } from '../infra/tokens';
import { EventMessenger } from './event-messenger';

/** How often the job looks for batched offer SMS whose window has opened. */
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
 * Sends the offer SMS batched at Publish, each when its own window opens (owner, 23 Dec 2026: "Holding them would be a
 * small extra build. - do it."; 24 Dec 2026: "each customer is put in a batch for their own next 9 AM. Nobody is
 * tried." and "before each batch goes, consent is checked again. If the sale ended before a customer's batch, it's
 * dropped.").
 *
 * The timed job `held-offer-sms` runs every minute, all day, in one API copy at a time (a lease); a row is due only once
 * its window has opened, so an Indian batch goes at 09:00 India time and an American one at its own hour. Each due row
 * is taken in one conditional write, so a second copy or an overlapping run never takes it too. At the send everything
 * is read again: the event must still be published and not over, and the person's SMS switch still on for their proven
 * mobile; otherwise the row is dropped with the reason. The number's window is worked out again from the number and the
 * hours in force: shut (the run came late, past the window's close), the row waits for its next opening, never tried
 * outside it. The SMS then goes through the sender under the key it was batched with, which checks the kill switches,
 * the switch for that number, its window and the template once more, and claims the key, so it goes at most once. What
 * each run did is its run row (Release Console › Schedules); a run that found nothing writes none.
 */
@Injectable()
export class HeldOfferSmsJob implements OnModuleInit {
	private readonly logger = new Logger('HeldOfferSmsJob');

	constructor(
		@Inject(HELD_OFFER_SMS_REPOSITORY) private readonly held: HeldOfferSmsRepository,
		@Inject(SHOP_EVENT_REPOSITORY) private readonly events: ShopEventRepository,
		@Inject(MarketingConsentService) private readonly consents: MarketingConsentService,
		@Inject(EventMessenger) private readonly messenger: EventMessenger,
		@Inject(SMS_SEND_WINDOW) private readonly window: SmsSendWindow,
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

	/** One run: every due row, until none is left or the job is told to stop. The hours are read once a run. */
	async release(signal: AbortSignal, clock: () => Date = () => new Date()): Promise<string | undefined> {
		const tally: Tally = new Map();
		const round = await this.window.round();
		while (!signal.aborted) {
			const row = await this.held.claimDue(clock(), HELD_OFFER_SMS_CLAIM_MS);
			if (!row) break;
			add(tally, await this.releaseOne(row, clock(), round));
		}
		if (!tally.size) return undefined;
		const parts = [...tally].map(([outcome, count]) => `${outcome} ${count}`);
		return `Held offer SMS: ${parts.join(', ')}`;
	}

	/** Sends, drops or batches again one row this run took; says what became of it. */
	private async releaseOne(row: HeldOfferSms, now: Date, round: SmsWindowRound): Promise<string> {
		const event = await this.events.findById(row.eventId);
		if (!event) return this.drop(row, 'event_not_published', now);
		const gone = heldOfferSmsEventCheck(event, now);
		if (gone) return this.drop(row, gone, now);
		const person = await this.consents.recipientById(row.consentRecordId, 'sms');
		if (!person) return this.drop(row, 'no_consent', now);
		// The window of the number as it is now, with the hours in force now.
		const place = await round.placeOf(person.destination);
		const batch = round.batchFor(place, now);
		if ('drop' in batch) return this.drop(row, batch.drop, now);
		if (batch.dueAt > now) {
			const over = heldOfferSmsEventCheck(event, batch.dueAt);
			if (over) return this.drop(row, over, now);
			await this.held.defer(row.id, { dueAt: batch.dueAt.toISOString(), ...place });
			return 'waiting for its window';
		}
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
