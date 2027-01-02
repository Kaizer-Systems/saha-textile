import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { type Customer, messageWent, type ShopEvent, type ShopEventType } from '@saha-textile/contracts';
import {
	type HeldOfferSmsRepository,
	type NewHeldOfferSms,
	type NotificationPort,
	type NotificationResult,
	type SmsSendWindow,
	articleText,
	heldOfferSmsEventCheck,
	istDayRange,
	offerSmsKey,
} from '@saha-textile/core-domain';

import { shopLink } from '../common/shop-link';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { MarketingConsentService, type OfferRecipient } from '../consent/marketing-consent.service';
import { LanguageStore } from '../languages/language-store';
import { HELD_OFFER_SMS_REPOSITORY, NOTIFICATION_PORT, SMS_SEND_WINDOW } from '../infra/tokens';

/**
 * The message each kind of event goes out as (Settings › Notifications, 23 Dec 2026: one message per kind, each with its
 * own SMS row; both emails are the MSG91 template saha_textile_email_shop_event_announcement). Keyed by the event kinds
 * themselves, so a new kind cannot be added without choosing its message here.
 */
export const EVENT_TEMPLATE_KEYS: Readonly<Record<ShopEventType, string>> = {
	sale: 'sale_announcement',
	launch: 'new_launch_announcement',
};

/** Batched offer SMS written per round. */
const HOLD_BATCH = 200;

/** One batch of a Publish's offer SMS, for its log line: the country, when they go, the days with no window before. */
interface BatchTally {
	country: string;
	dueAt: string;
	/** How many people's SMS are in it. */
	people: number;
	skippedDays: string[];
}

/**
 * Sends an event's customer message (owner log § launch and sale events) to the people whose own consent to offers is
 * on for that channel (consent brief, approved 23 Dec 2026), read from the consent records at send time; the cookie box
 * is never read. Every email carries the person's own Unsubscribe link and every SMS their own stop link, both opening
 * the shop's stop page.
 *
 * The SMS (A19 sale / A20 new collection, Promotional) goes to a mobile of any country, each only inside its own
 * country's sending window (owner, 24 Dec 2026: "those SMS for those numbers should be triggered respectively in that
 * particular window"), and only once its template is approved and onboarded at MSG91 (until then the provider holds
 * every marketing SMS as not approved). Its two variables are the event's link and the person's stop link, both
 * shortened by MSG91. At Publish every SMS is batched for its own window's opening (owner, 24 Dec 2026: "each customer
 * is put in a batch for their own next 9 AM. Nobody is tried."), and the timed job in `held-offer-sms.job.ts` sends each
 * when it is due: within the minute when the window is open at Publish.
 */
@Injectable()
export class EventMessenger {
	private readonly logger = new Logger('EventMessenger');

	constructor(
		private readonly languages: LanguageStore,
		// Named, or Nest reads `MarketingConsentService | null` as Object and passes null: no consent check would run.
		@Optional()
		@Inject(MarketingConsentService)
		private readonly consents: MarketingConsentService | null = null,
		@Optional() @Inject(NOTIFICATION_PORT) private readonly notifications: NotificationPort | null = null,
		/** The shop's address, for the email's button. */
		@Optional() @Inject(APP_CONFIG) private readonly config: AppConfig | null = null,
		/** Where each offer SMS waits for its own window to open. */
		@Optional() @Inject(HELD_OFFER_SMS_REPOSITORY) private readonly held: HeldOfferSmsRepository | null = null,
		/** Each number's sending window; last, as it is optional. */
		@Optional() @Inject(SMS_SEND_WINDOW) private readonly window: SmsSendWindow | null = null,
	) {}

	/** How many people the message reaches, by email or SMS (each person once). */
	async count(): Promise<number> {
		if (!this.consents) return 0;
		const people = new Set<string>();
		for (const channel of ['email', 'sms'] as const) {
			for await (const recipient of this.consents.recipients(channel)) people.add(recipient.record.id);
		}
		return people.size;
	}

	private localeOf(customer: Customer | null): string {
		const asked = customer?.preferredLocale;
		return asked && this.languages.shop().includes(asked) ? asked : 'en';
	}

	/**
	 * What the email (`saha_textile_email_shop_event_announcement`) reads, in the person's language. Copied values, kept
	 * as issued on purpose: a sent email keeps the title, words, days and link of its send; editing the event afterwards
	 * never changes it.
	 */
	private variables(event: ShopEvent, locale: string): Record<string, string> {
		const pick = (values: Readonly<Record<string, string>>) => values[locale]?.trim() || values['en']?.trim() || '';
		return {
			title: pick(event.title),
			// The rich editor's markup as plain words: the template prints {{message}} as text, and as the inbox preview.
			message: articleText(pick(event.message)),
			// The days it runs, in India time, as the template's sample writes them: "25–30 Nov 2026".
			when_line: istDayRange(event.startsAt, event.endsAt, locale),
			// The whole address: the template's button opens {{link}} as it is.
			link: shopLink(this.config?.media.shopOrigin, locale, event.linkHref ?? '/'),
		};
	}

	/** One send, and whether it went; a failure for one person never stops the others. */
	private async sendOne(send: () => Promise<NotificationResult>): Promise<boolean> {
		try {
			return messageWent((await send()).status) === 'sent';
		} catch (error) {
			this.logger.warn(
				`Event message not sent to one person: ${error instanceof Error ? error.message : 'unknown'}`,
			);
			return false;
		}
	}

	/**
	 * Sends to every person who agreed, each in their own language. Returns how many went: the SMS batched for their
	 * window and the emails the provider took, never one it refused or that was held back.
	 *
	 * The SMS are batched first, each for its own window. The emails then go one after another, which takes a while for a
	 * long list, so `current` reads the event again before each one: null stops the emails not sent yet, and an edited
	 * event goes out as it now is. Run again for one event, it finishes what an earlier run left: every message carries
	 * the event's and the person's key, so nobody gets it twice.
	 */
	async announce(event: ShopEvent, current: () => Promise<ShopEvent | null> = async () => event): Promise<number> {
		const notifications = this.notifications;
		if (!notifications || !this.consents) return 0;
		const consents = this.consents;
		const templateKey = EVENT_TEMPLATE_KEYS[event.type];
		let sent = await this.batchSms(event, new Date(), consents);
		for await (const person of consents.recipients('email')) {
			const now = await current();
			if (!now) return sent;
			const locale = this.localeOf(person.customer);
			const ok = await this.sendOne(() =>
				notifications.send({
					channel: 'email',
					category: 'marketing',
					templateKey,
					destination: person.destination,
					userId: person.customer?.id,
					variables: {
						...this.variables(now, locale),
						unsubscribe_url: consents.stopLink(person.record, 'email', person.destination, locale),
					},
					idempotencyKey: `event:${event.id}:email:${person.record.id}`,
				}),
			);
			if (ok) sent += 1;
		}
		return sent;
	}

	/**
	 * Each person's offer SMS goes in a batch for their own window (owner, 24 Dec 2026): due now when the window of their
	 * number's country is open, else at its next opening (each day's hours from that day's entry, in all the country's
	 * zones, daylight saving from the tz data). A number with no known zone, a window that opens on no day searched, or a
	 * sale that ends before the opening is recorded as dropped at once, with the reason. One row per person under the key
	 * the send would carry, so batching twice batches once. The row keeps no number: at the send the person's record is
	 * read again. Returns how many were batched to go; each batch is logged with its country, time and skipped days.
	 */
	private async batchSms(event: ShopEvent, now: Date, consents: MarketingConsentService): Promise<number> {
		if (!this.held || !this.window) {
			this.logger.warn(`Event ${event.id}: offer SMS not sent, no place to batch them`);
			return 0;
		}
		const held = this.held;
		const round = await this.window.round();
		const createdAt = now.toISOString();
		const tallies = new Map<string, BatchTally>();
		let waiting: NewHeldOfferSms[] = [];
		let dropped: NewHeldOfferSms[] = [];
		let count = 0;
		const flush = async (force: boolean) => {
			if (force || waiting.length === HOLD_BATCH) {
				count += await held.hold(waiting);
				waiting = [];
			}
			if (force || dropped.length === HOLD_BATCH) {
				await held.hold(dropped);
				dropped = [];
			}
		};
		for await (const person of consents.recipients('sms')) {
			const place = await round.placeOf(person.destination);
			const batch = round.batchFor(place, now);
			const base = {
				id: `heldsms_${randomUUID()}`,
				idempotencyKey: offerSmsKey(event.id, person.record.id),
				eventId: event.id,
				consentRecordId: person.record.id,
				// Copied values, kept as issued on purpose: the window this SMS was batched for.
				country: place.country,
				timeZones: place.timeZones,
				createdAt,
			};
			if ('drop' in batch) dropped.push({ ...base, dueAt: createdAt, dropped: batch.drop });
			else {
				// A sale that ends before the window opens is over for this person: dropped now, never tried.
				const over = heldOfferSmsEventCheck(event, batch.dueAt);
				const dueAt = batch.dueAt.toISOString();
				if (over) dropped.push({ ...base, dueAt: createdAt, dropped: over });
				else {
					waiting.push({ ...base, dueAt });
					// A place with zones always has its country.
					tally(tallies, place.country as string, dueAt, batch.skippedDays);
				}
			}
			await flush(false);
		}
		await flush(true);
		for (const one of tallies.values()) {
			const skipped = one.skippedDays.length
				? `; no hours in all its zones on ${one.skippedDays.join(', ')}`
				: '';
			this.logger.log(`Event ${event.id}: ${one.people} offer SMS for ${one.country} due ${one.dueAt}${skipped}`);
		}
		return count;
	}

	/**
	 * One person's offer SMS now, under its one key whether it goes at Publish or was held: the event's link and the
	 * person's own stop link, read at this moment. Copied values, kept as issued on purpose: a sent SMS keeps the link of
	 * its send. The sender checks the kill switches, the person's switch for this number, the number's sending window and
	 * the template once more.
	 */
	sendSms(event: ShopEvent, person: OfferRecipient): Promise<NotificationResult> {
		const notifications = this.notifications;
		const consents = this.consents;
		if (!notifications || !consents) return Promise.reject(new Error('Offer SMS cannot be sent: no sender'));
		const locale = this.localeOf(person.customer);
		return notifications.send({
			channel: 'sms',
			category: 'marketing',
			templateKey: EVENT_TEMPLATE_KEYS[event.type],
			destination: person.destination,
			userId: person.customer?.id,
			variables: {
				link: this.variables(event, locale)['link'] as string,
				stop_url: consents.stopLink(person.record, 'sms', person.destination, locale),
			},
			idempotencyKey: offerSmsKey(event.id, person.record.id),
		});
	}

	/**
	 * "Send me a test": the message to the signed-in admin, in every language, with a sample Unsubscribe address. True
	 * when each of them went.
	 */
	async test(event: ShopEvent, email: string): Promise<boolean> {
		if (!this.notifications) return false;
		let went = true;
		for (const locale of this.languages.shop()) {
			const { status } = await this.notifications.send({
				channel: 'email',
				category: 'transactional',
				templateKey: EVENT_TEMPLATE_KEYS[event.type],
				destination: email,
				variables: {
					...this.variables(event, locale),
					unsubscribe_url: shopLink(this.config?.media.shopOrigin, locale, '/offers'),
				},
			});
			if (messageWent(status) !== 'sent') went = false;
		}
		return went;
	}
}

/** Counts one SMS into the batch of its country and due time. */
function tally(tallies: Map<string, BatchTally>, country: string, dueAt: string, skippedDays: string[]): void {
	const key = `${country}|${dueAt}`;
	const known = tallies.get(key);
	if (known) known.people += 1;
	else tallies.set(key, { country, dueAt, people: 1, skippedDays });
}
