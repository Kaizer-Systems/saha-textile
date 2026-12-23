import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Customer, ShopEvent, ShopEventType } from '@saha-textile/contracts';
import {
	type HeldOfferSmsRepository,
	type NewHeldOfferSms,
	type NotificationPort,
	type NotificationResult,
	articleText,
	istDayRange,
	nextPromotionalHoursStart,
	offerSmsKey,
	withinPromotionalHours,
} from '@saha-textile/core-domain';

import { shopLink } from '../common/shop-link';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { MarketingConsentService, type OfferRecipient } from '../consent/marketing-consent.service';
import { LanguageStore } from '../languages/language-store';
import { HELD_OFFER_SMS_REPOSITORY, NOTIFICATION_PORT } from '../infra/tokens';

/**
 * The message each kind of event goes out as (Settings › Notifications, 23 Dec 2026: one message per kind, each with its
 * own SMS row; both emails are the MSG91 template saha_textile_email_shop_event_announcement). Keyed by the event kinds
 * themselves, so a new kind cannot be added without choosing its message here.
 */
export const EVENT_TEMPLATE_KEYS: Readonly<Record<ShopEventType, string>> = {
	sale: 'sale_announcement',
	launch: 'new_launch_announcement',
};

/** Held offer SMS written per round. */
const HOLD_BATCH = 200;

/**
 * Sends an event's customer message (owner log § launch and sale events) to the people whose own consent to offers is
 * on for that channel (consent brief, approved 23 Dec 2026), read from the consent records at send time; the cookie box
 * is never read. Every email carries the person's own Unsubscribe link and every SMS their own stop link, both opening
 * the shop's stop page.
 *
 * The SMS (A19 sale / A20 new collection, Promotional under SAHAT) goes only inside the promotional hours of the dated
 * rule data, to Indian mobiles, and only once its template is approved and onboarded at MSG91 (until then the provider
 * holds every marketing SMS as not approved). Its two variables are the event's link and the person's stop link, both
 * shortened by MSG91. Published outside the hours, each SMS is held and sent when they next open (owner, 23 Dec 2026:
 * "Holding them would be a small extra build. - do it."), by the timed job in `held-offer-sms.job.ts`.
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
		/** Where offer SMS outside the promotional hours wait for them to open; last, as it is optional. */
		@Optional() @Inject(HELD_OFFER_SMS_REPOSITORY) private readonly held: HeldOfferSmsRepository | null = null,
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

	/** One send; a failure for one person never stops the others. */
	private async sendOne(send: () => Promise<unknown>): Promise<boolean> {
		try {
			await send();
			return true;
		} catch (error) {
			this.logger.warn(
				`Event message not sent to one person: ${error instanceof Error ? error.message : 'unknown'}`,
			);
			return false;
		}
	}

	/** Sends to every person who agreed, each in their own language. Returns how many messages it asked for. */
	async announce(event: ShopEvent): Promise<number> {
		const notifications = this.notifications;
		if (!notifications || !this.consents) return 0;
		const consents = this.consents;
		const templateKey = EVENT_TEMPLATE_KEYS[event.type];
		let sent = 0;
		for await (const person of consents.recipients('email')) {
			const locale = this.localeOf(person.customer);
			const ok = await this.sendOne(() =>
				notifications.send({
					channel: 'email',
					category: 'marketing',
					templateKey,
					destination: person.destination,
					userId: person.customer?.id,
					variables: {
						...this.variables(event, locale),
						unsubscribe_url: consents.stopLink(person.record, 'email', person.destination, locale),
					},
					idempotencyKey: `event:${event.id}:email:${person.record.id}`,
				}),
			);
			if (ok) sent += 1;
		}
		const now = new Date();
		if (!withinPromotionalHours(now)) return sent + (await this.holdSms(event, now, consents));
		for await (const person of consents.recipients('sms')) {
			if (await this.sendOne(() => this.sendSms(event, person))) sent += 1;
		}
		return sent;
	}

	/**
	 * Outside the promotional hours, each person's offer SMS is held until they next open (the same day's opening before
	 * it, the next day's after it, from the dated rule data for that day). One row per person under the key the send
	 * would carry, so holding twice holds once. The row keeps no number: at the send the person's record is read again.
	 * Returns how many were held.
	 */
	private async holdSms(event: ShopEvent, now: Date, consents: MarketingConsentService): Promise<number> {
		const dueAt = nextPromotionalHoursStart(now);
		if (!this.held || !dueAt) {
			this.logger.warn(`Event ${event.id}: offer SMS not sent, outside promotional SMS hours and not held`);
			return 0;
		}
		const held = this.held;
		const createdAt = now.toISOString();
		let batch: NewHeldOfferSms[] = [];
		let count = 0;
		for await (const person of consents.recipients('sms')) {
			batch.push({
				id: `heldsms_${randomUUID()}`,
				idempotencyKey: offerSmsKey(event.id, person.record.id),
				eventId: event.id,
				consentRecordId: person.record.id,
				dueAt: dueAt.toISOString(),
				createdAt,
			});
			if (batch.length === HOLD_BATCH) {
				count += await held.hold(batch);
				batch = [];
			}
		}
		count += await held.hold(batch);
		this.logger.log(`Event ${event.id}: ${count} offer SMS held until ${dueAt.toISOString()}`);
		return count;
	}

	/**
	 * One person's offer SMS now, under its one key whether it goes at Publish or was held: the event's link and the
	 * person's own stop link, read at this moment. Copied values, kept as issued on purpose: a sent SMS keeps the link of its send. The sender checks
	 * the kill switches, the person's switch for this number, the hours and the template once more.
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

	/** "Send me a test": the message to the signed-in admin, in every language, with a sample Unsubscribe address. */
	async test(event: ShopEvent, email: string): Promise<void> {
		if (!this.notifications) return;
		for (const locale of this.languages.shop()) {
			await this.notifications.send({
				channel: 'email',
				category: 'transactional',
				templateKey: EVENT_TEMPLATE_KEYS[event.type],
				destination: email,
				variables: {
					...this.variables(event, locale),
					unsubscribe_url: shopLink(this.config?.media.shopOrigin, locale, '/offers'),
				},
			});
		}
	}
}
