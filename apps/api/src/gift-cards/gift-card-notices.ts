import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Customer, GiftCard, GiftCardLot } from '@saha-textile/contracts';
import { type NotificationMessage, type NotificationPort, formatCode } from '@saha-textile/core-domain';

import { noticeMoney } from '../admin-orders/order-notices.service';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { NOTIFICATION_PORT } from '../infra/tokens';

const DAY = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** 7 Dec 2027: a day as the card and the emails print it. */
export const cardDay = (day: string): string => DAY.format(new Date(`${day}T00:00:00Z`));

/** Where a card goes and what it carries, worked out by the service. */
export interface CardDelivery {
	code: string;
	link: string;
	email: string | null;
	mobile: string | null;
	/** "Give it yourself": the printable card to the buyer. */
	self: boolean;
}

/**
 * The gift card's messages (brief "What the recipient gets"), through the NotificationPort as transactional messages:
 * the recipient's email (the card, one big button that adds it, the code as text, three facts) and a text message with a
 * short link to the same card; "give it yourself" sends the buyer the printable card; reminders 30 and 7 days before a
 * lot lapses, by email and text message. The card's picture and PDF are served behind the card's own signed link, never
 * at a public address.
 */
@Injectable()
export class GiftCardNotices {
	private readonly logger = new Logger('GiftCardNotices');

	constructor(
		@Inject(NOTIFICATION_PORT) private readonly notifications: NotificationPort,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
	) {}

	private shop(path: string): string {
		return `${this.config.media.shopOrigin?.replace(/\/$/, '') ?? ''}/${path}`;
	}

	/** The shop page a card's link opens: the card, and Add to my account. */
	addUrl(link: string): string {
		return this.shop(`en/gift-cards/add/${encodeURIComponent(link)}`);
	}

	/** Sends a card; true when at least one message went (or was knowingly held by a switch). */
	async sendCard(card: GiftCard, to: CardDelivery): Promise<boolean> {
		const amount = noticeMoney(card.amountINR, 'INR');
		const common = {
			recipient_name: card.recipientName,
			from_name: card.fromName,
			amount,
			code: formatCode(to.code),
			add_url: this.addUrl(to.link),
			valid_until: cardDay(card.expiresOn),
			card_image_url: this.shop(`gift-cards/card/${encodeURIComponent(to.link)}.png`),
			pdf_url: this.shop(`gift-cards/card/${encodeURIComponent(to.link)}.pdf`),
			design_name: card.designName['en'] ?? '',
			has_message: card.message.length > 0,
			message: card.message,
		};
		const messages: NotificationMessage[] = [];
		if (to.email)
			messages.push({
				channel: 'email',
				category: 'transactional',
				templateKey: to.self ? 'gift_card_to_give' : 'gift_card_received',
				destination: to.email,
				variables: common,
				idempotencyKey: `giftCard:${card.id}:email:${card.sentAt ?? 'first'}`,
			});
		if (to.mobile)
			messages.push({
				channel: 'sms',
				category: 'transactional',
				templateKey: 'gift_card_received',
				destination: to.mobile,
				// SMS amounts are whole rupees (DLT's #numeric#).
				variables: {
					from_name: card.fromName,
					amount: String(Math.round(card.amountINR)),
					link: common.add_url,
				},
				idempotencyKey: `giftCard:${card.id}:sms:${card.sentAt ?? 'first'}`,
			});
		return this.deliver(messages, card.last4);
	}

	/** "₹2,000 on your gift card ••••7Q4R lapses on 10 Jan 2027": 30 and 7 days before, to the holder. */
	async remind(card: GiftCard, lot: GiftCardLot, holder: Customer, days: number): Promise<boolean> {
		const variables = {
			name: holder.displayName ?? '',
			amount: noticeMoney(lot.leftINR, 'INR'),
			last4: card.last4,
			until: cardDay(lot.expiresOn),
			days,
			account_url: this.shop('en/account/gift-cards'),
		};
		const messages: NotificationMessage[] = [];
		if (holder.email)
			messages.push({
				channel: 'email',
				category: 'transactional',
				templateKey: 'gift_card_reminder',
				destination: holder.email,
				variables,
				userId: holder.id,
				idempotencyKey: `giftCardLot:${lot.id}:remind:${days}:email`,
			});
		if (holder.phone)
			messages.push({
				channel: 'sms',
				category: 'transactional',
				templateKey: 'gift_card_reminder',
				destination: holder.phone,
				variables: {
					amount: String(Math.round(lot.leftINR)),
					until: variables.until,
					link: variables.account_url,
				},
				userId: holder.id,
				idempotencyKey: `giftCardLot:${lot.id}:remind:${days}:sms`,
			});
		return this.deliver(messages, card.last4);
	}

	private async deliver(messages: readonly NotificationMessage[], last4: string): Promise<boolean> {
		let delivered = false;
		for (const message of messages) {
			try {
				const result = await this.notifications.send(message);
				if (result.status !== 'failed') delivered = true;
				else this.logger.warn(`${message.templateKey} by ${message.channel} for card ${last4} failed`);
			} catch (error) {
				this.logger.warn(
					`${message.templateKey} by ${message.channel} for card ${last4} not sent: ${
						error instanceof Error ? error.message : 'unknown'
					}`,
				);
			}
		}
		return delivered;
	}
}
