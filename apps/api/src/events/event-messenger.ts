import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Customer, ShopEvent, ShopEventType } from '@saha-textile/contracts';
import { type NotificationPort, articleText, istDayRange, withinPromotionalHours } from '@saha-textile/core-domain';

import { shopLink } from '../common/shop-link';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { MarketingConsentService, type OfferRecipient } from '../consent/marketing-consent.service';
import { LanguageStore } from '../languages/language-store';
import { NOTIFICATION_PORT } from '../infra/tokens';

/**
 * The message each kind of event goes out as (Settings › Notifications, 23 Dec 2026: one message per kind, each with its
 * own SMS row; both emails are the MSG91 template saha_textile_email_shop_event_announcement). Keyed by the event kinds
 * themselves, so a new kind cannot be added without choosing its message here.
 */
export const EVENT_TEMPLATE_KEYS: Readonly<Record<ShopEventType, string>> = {
	sale: 'sale_announcement',
	launch: 'new_launch_announcement',
};

/**
 * Sends an event's customer message (owner log § launch and sale events) to the people whose own consent to offers is
 * on for that channel (consent brief, approved 23 Dec 2026), read from the consent records at send time; the cookie box
 * is never read. Every email carries the person's own Unsubscribe link and every SMS their own stop link, both opening
 * the shop's stop page.
 *
 * The SMS (A19 sale / A20 new collection, Promotional under SAHAT) goes only inside the promotional hours of the dated
 * rule data, to Indian mobiles, and only once its template is approved and onboarded at MSG91 (until then the provider
 * holds every marketing SMS as not approved). Its two variables are the event's link and the person's stop link, both
 * shortened by MSG91.
 */
@Injectable()
export class EventMessenger {
	private readonly logger = new Logger('EventMessenger');

	constructor(
		private readonly languages: LanguageStore,
		@Optional() private readonly consents: MarketingConsentService | null = null,
		@Optional() @Inject(NOTIFICATION_PORT) private readonly notifications: NotificationPort | null = null,
		/** The shop's address, for the email's button; last, as it is optional. */
		@Optional() @Inject(APP_CONFIG) private readonly config: AppConfig | null = null,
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
		if (!withinPromotionalHours(new Date())) {
			this.logger.log(`Event ${event.id}: offer SMS not sent, outside promotional SMS hours`);
			return sent;
		}
		for await (const person of consents.recipients('sms')) sent += (await this.sms(event, person)) ? 1 : 0;
		return sent;
	}

	private sms(event: ShopEvent, person: OfferRecipient): Promise<boolean> {
		const locale = this.localeOf(person.customer);
		const notifications = this.notifications as NotificationPort;
		const consents = this.consents as MarketingConsentService;
		return this.sendOne(() =>
			notifications.send({
				channel: 'sms',
				category: 'marketing',
				templateKey: EVENT_TEMPLATE_KEYS[event.type],
				destination: person.destination,
				userId: person.customer?.id,
				variables: {
					link: this.variables(event, locale)['link'] as string,
					stop_url: consents.stopLink(person.record, 'sms', person.destination, locale),
				},
				idempotencyKey: `event:${event.id}:sms:${person.record.id}`,
			}),
		);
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
