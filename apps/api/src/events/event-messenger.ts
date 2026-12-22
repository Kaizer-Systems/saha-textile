import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Customer, ShopEvent, ShopEventType } from '@saha-textile/contracts';
import {
	type ConsentRepository,
	type CustomerRepository,
	type NotificationPort,
	articleText,
	istDayRange,
} from '@saha-textile/core-domain';

import { shopLink } from '../common/shop-link';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { LanguageStore } from '../languages/language-store';
import { CONSENT_REPOSITORY, CUSTOMER_REPOSITORY, NOTIFICATION_PORT } from '../infra/tokens';

/**
 * The message each kind of event goes out as (Settings › Notifications, 23 Dec 2026: one message per kind, each with its
 * own SMS row; both emails are the MSG91 template saha_textile_email_shop_event_announcement). Keyed by the event kinds
 * themselves, so a new kind cannot be added without choosing its message here.
 */
export const EVENT_TEMPLATE_KEYS: Readonly<Record<ShopEventType, string>> = {
	sale: 'sale_announcement',
	launch: 'new_launch_announcement',
};
const PAGE = 200;

/**
 * Sends an event's customer message (owner log § launch and sale events).
 *
 * Email only for now: SMS and WhatsApp need pre-approved templates, an open item for the MSG91
 * discussion (API roadmap, Chunk I). The notification port checks marketing consent and the
 * kill-switches itself; this class only finds who to ask about and counts who agreed.
 */
@Injectable()
export class EventMessenger {
	private readonly logger = new Logger('EventMessenger');

	constructor(
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		private readonly languages: LanguageStore,
		@Optional() @Inject(CONSENT_REPOSITORY) private readonly consents: ConsentRepository | null = null,
		@Optional() @Inject(NOTIFICATION_PORT) private readonly notifications: NotificationPort | null = null,
		/** The shop's address, for the email's button; last, as it is optional. */
		@Optional() @Inject(APP_CONFIG) private readonly config: AppConfig | null = null,
	) {}

	/** Active customers with an email whose saved consent includes marketing. */
	private async *recipients(): AsyncGenerator<Customer & { email: string }> {
		if (!this.consents) return;
		for (let page = 1; ; page += 1) {
			const { items, meta } = await this.customers.list({ page, pageSize: PAGE, status: 'active' });
			for (const customer of items) {
				if (!customer.email) continue;
				const latest = await this.consents.findLatestForUser(customer.id);
				if (latest?.categories.marketing === true) yield customer as Customer & { email: string };
			}
			if (!items.length || page * PAGE >= meta.total) return;
		}
	}

	async count(): Promise<number> {
		let total = 0;
		for await (const _ of this.recipients()) total += 1;
		return total;
	}

	/**
	 * What the email (`saha_textile_email_shop_event_announcement`) reads, in the customer's language. Copied values, kept as issued on purpose: a sent
	 * email keeps the title, words, days and link of its send; editing the event afterwards never changes it.
	 *
	 * `unsubscribe_url` is not sent: the shop has no unsubscribe page yet (the consent brief's one-click unsubscribe), so
	 * the footer's Unsubscribe link has nowhere to go until it is built.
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

	/** Sends to every customer who agreed, each in their own language. Returns how many it asked. */
	async announce(event: ShopEvent): Promise<number> {
		if (!this.notifications) return 0;
		let sent = 0;
		for await (const customer of this.recipients()) {
			const locale =
				customer.preferredLocale && this.languages.shop().includes(customer.preferredLocale)
					? customer.preferredLocale
					: 'en';
			try {
				await this.notifications.send({
					channel: 'email',
					category: 'marketing',
					templateKey: EVENT_TEMPLATE_KEYS[event.type],
					destination: customer.email,
					userId: customer.id,
					variables: this.variables(event, locale),
					idempotencyKey: `event:${event.id}:${customer.id}`,
				});
				sent += 1;
			} catch (error) {
				this.logger.warn(
					`Event message not sent to one customer: ${error instanceof Error ? error.message : 'unknown'}`,
				);
			}
		}
		return sent;
	}

	/** "Send me a test": the message to the signed-in admin, in every language. */
	async test(event: ShopEvent, email: string): Promise<void> {
		if (!this.notifications) return;
		for (const locale of this.languages.shop()) {
			await this.notifications.send({
				channel: 'email',
				category: 'transactional',
				templateKey: EVENT_TEMPLATE_KEYS[event.type],
				destination: email,
				variables: this.variables(event, locale),
			});
		}
	}
}
