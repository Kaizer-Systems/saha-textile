import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Customer, GiftCard, GiftCardLot, GiftCardReminderStop } from '@saha-textile/contracts';
import {
	type NotificationMessage,
	type NotificationPort,
	type NotificationSendCheck,
	formatCode,
	greetingName,
	smsDestination,
} from '@saha-textile/core-domain';

import { noticeMoney } from '../admin-orders/order-notices.service';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { NOTIFICATION_PORT } from '../infra/tokens';

const DAY = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** 7 Dec 2027: a day as the card and the emails print it. */
export const cardDay = (day: string): string => DAY.format(new Date(`${day}T00:00:00Z`));

/** 10Jan2027: the day in an SMS, without spaces (DLT's letters-and-digits variable takes none). */
export const smsDay = (day: string): string => cardDay(day).replace(/\s/g, '');

/**
 * The sender's name in the gift card SMS (DLT template gift_card_received): the first word, English letters and digits
 * only, up to 30 characters, since DLT's letters-and-digits variable takes no spaces and a Bengali name would make the
 * SMS Unicode. Empty when nothing is left.
 */
export const smsName = (name: string | null | undefined): string =>
	greetingName(name)
		.replace(/[^A-Za-z0-9]/g, '')
		.slice(0, 30);

/** Where a card goes and what it carries, worked out by the service. */
export interface CardDelivery {
	code: string;
	link: string;
	email: string | null;
	/** The recipient's mobile (E.164) for the card's SMS; null for Give it yourself and for a resend to the holder. */
	mobile: string | null;
	/** "Give it yourself": the printable card to the buyer. */
	self: boolean;
	/** The press of Resend it goes out for, which sends it once. The card's own first message has none. */
	again?: string | undefined;
}

/**
 * The gift card's messages (brief "What the recipient gets"), through the NotificationPort as transactional messages:
 * the recipient's email (the card in the design chosen in the admin, one big button that adds it, the code as text,
 * three facts); "give it yourself" sends the buyer the printable card; reminders 30 and 7 days before a lot lapses.
 * The email always goes, and an SMS beside it to a mobile in any country (owner, 24 Dec 2026: "Gift card, send the email
 * and SMS to every number", ending the 23 Dec stopgap that kept the SMS to Indian mobiles; DLT templates
 * gift_card_received and gift_card_reminder, sent abroad through MSG91's international route). The SMS carries the
 * card's link, never its code. The card's picture and PDF are served behind the card's own
 * signed link, never at a public address.
 */
@Injectable()
export class GiftCardNotices {
	private readonly logger = new Logger('GiftCardNotices');

	constructor(
		@Inject(NOTIFICATION_PORT) private readonly notifications: NotificationPort & Partial<NotificationSendCheck>,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
	) {}

	private shop(path: string): string {
		return `${this.config.media.shopOrigin?.replace(/\/$/, '') ?? ''}/${path}`;
	}

	/** The shop page a card's link opens: the card, and Add to my account. */
	addUrl(link: string): string {
		return this.shop(`en/gift-cards/add/${encodeURIComponent(link)}`);
	}

	/**
	 * Sends a card by email, and by SMS to the recipient's mobile in any country; true when the email went (or was
	 * knowingly held by a switch), since the email carries the card and its code. No email address, nothing goes.
	 */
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
		if (!to.email) return false;
		const once = (channel: 'email' | 'sms'): string =>
			to.again ? `${to.again}:${channel}` : `giftCard:${card.id}:${channel}:first`;
		const sent = await this.deliver(
			[
				{
					channel: 'email',
					category: 'transactional',
					templateKey: to.self ? 'gift_card_to_give' : 'gift_card_received',
					destination: to.email,
					variables: common,
					idempotencyKey: once('email'),
				},
			],
			card.last4,
		);
		// The SMS (DLT 1777179800789709626, re-submitted 23 Dec 2026): "Saha Textile: {sender} has bought you a gift card of
		// Rs {amount}. See your card: {link} It is also in your email." It goes after the card's email, and only to a
		// recipient with an email address. The sender is the From name, else the buyer's name; with neither in letters
		// and digits, no SMS.
		const fromName = smsName(card.fromName) || smsName(card.boughtBy?.name);
		const mobile = smsDestination(to.mobile);
		if (!to.self && mobile && fromName)
			await this.deliver(
				[
					{
						channel: 'sms',
						category: 'transactional',
						templateKey: 'gift_card_received',
						destination: mobile,
						// SMS amounts are whole rupees (DLT's numeric variable); MSG91 shortens the link (question d).
						variables: {
							from_name: fromName,
							amount: String(Math.round(card.amountINR)),
							link: common.add_url,
						},
						idempotencyKey: once('sms'),
					},
				],
				card.last4,
			);
		return sent;
	}

	/**
	 * "₹2,000 on your gift card ••••7Q4R lapses on 10 Jan 2027": 30 and 7 days before (`round`), to the holder's email,
	 * and by SMS to the account's mobile in any country. `days` is how many are left on the day it goes, fewer than the
	 * round's when that day was missed. `sent` when either went, else why neither did; a message that is switched off is
	 * asked about first, so it is never tried or recorded as sent.
	 */
	async remind(
		card: GiftCard,
		lot: GiftCardLot,
		holder: Customer,
		{ round, days }: { round: number; days: number },
	): Promise<'sent' | GiftCardReminderStop> {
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
				idempotencyKey: `giftCardLot:${lot.id}:remind:${round}:email`,
			});
		// DLT 1777179800802148133, re-submitted 23 Dec 2026: "Saha Textile: Rs {amount} of your gift card balance expires
		// on {until}. See your balance: {link} You added this card to your account." The account's own mobile, not the
		// numbers typed by the buyer.
		const phone = smsDestination(holder.phone);
		if (phone)
			messages.push({
				channel: 'sms',
				category: 'transactional',
				templateKey: 'gift_card_reminder',
				destination: phone,
				variables: {
					amount: String(Math.round(lot.leftINR)),
					until: smsDay(lot.expiresOn),
					link: variables.account_url,
				},
				userId: holder.id,
				idempotencyKey: `giftCardLot:${lot.id}:remind:${round}:sms`,
			});
		if (!messages.length) return 'no_address';
		const open: NotificationMessage[] = [];
		for (const message of messages) if (!(await this.notifications.stoppedNow?.(message))) open.push(message);
		if (!open.length) return 'switched_off';
		return (await this.deliver(open, card.last4)) ? 'sent' : 'not_sent';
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
