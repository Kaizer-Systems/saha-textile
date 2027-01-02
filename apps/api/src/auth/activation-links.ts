import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Customer, NotificationChannel, PasswordResetToken } from '@saha-textile/contracts';
import {
	type CustomerRepository,
	type EmailVerificationTokenRepository,
	greetingName,
	type NotificationPort,
	type PasswordResetTokenRepository,
	type TransactionContext,
	type WaitingMessage,
} from '@saha-textile/core-domain';

import {
	CUSTOMER_REPOSITORY,
	EMAIL_VERIFICATION_TOKEN_REPOSITORY,
	NOTIFICATION_PORT,
	PASSWORD_RESET_TOKEN_REPOSITORY,
} from '../infra/tokens';
import { WaitingMessages, type WaitingMessageOutcome } from '../infra/waiting-messages';
import { holdsTheAddress, linkProblem } from './activation.service';
import { AuthService, LINK_ROW_KEPT_MS } from './auth.service';

const ACTIVATION_TEMPLATE = 'customer_activation';
const ACTIVATION_TTL_MS = 48 * 60 * 60 * 1000;

/**
 * The links that turn on an account staff made: one per channel (consent brief, 23 Dec 2026), in the
 * `passwordResetTokens` store as `activation` rows (hash only, single use), so the link used proves only its own
 * address. The SMS goes to the customer's mobile in any country (owner, 24 Dec 2026: "Activation SMS again to both to
 * Indian as well as international numbers", ending the 23 Dec "for now indian only").
 *
 * A link and its message are written down in the step that makes it. The token is made from the link's id with a key
 * only the server holds, so a copy that sends the message for a stopped one makes the same link.
 */
@Injectable()
export class ActivationLinks {
	private readonly logger = new Logger('ActivationLinks');

	constructor(
		private readonly auth: AuthService,
		private readonly waiting: WaitingMessages,
		@Inject(NOTIFICATION_PORT) private readonly notifications: Pick<NotificationPort, 'send'>,
		@Inject(PASSWORD_RESET_TOKEN_REPOSITORY)
		private readonly resets: Pick<
			PasswordResetTokenRepository,
			'create' | 'endActivations' | 'expireAllForUser' | 'findByHash'
		>,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: Pick<CustomerRepository, 'findById'>,
		@Inject(EMAIL_VERIFICATION_TOKEN_REPOSITORY)
		private readonly verifications: Pick<EmailVerificationTokenRepository, 'expireAllForUser'>,
	) {
		waiting.onSend('customer_activation', (message) => this.message(message));
	}

	/**
	 * New links in the caller's step, with their messages written down; the older ones end (they read "expired"). The
	 * answer goes to `send` once the step is saved.
	 */
	async make(
		customer: Customer,
		channels: readonly NotificationChannel[],
		context: TransactionContext,
	): Promise<WaitingMessage[]> {
		const nowMs = Date.now();
		const usableUntil = nowMs + ACTIVATION_TTL_MS;
		await this.resets.endActivations(customer.id, new Date(nowMs).toISOString(), 'expired');

		const messages: WaitingMessage[] = [];
		for (const channel of channels) {
			const linkId = `prt_${randomUUID()}`;
			await this.resets.create({
				id: linkId,
				userId: customer.id,
				tokenHash: this.auth.hash(this.auth.messageSecrets(linkId)[0]),
				audience: 'storefront',
				ipHash: null,
				userAgentHash: null,
				createdAt: new Date(nowMs).toISOString(),
				expiresAt: new Date(usableUntil + LINK_ROW_KEPT_MS).toISOString(),
				consumedAt: null,
				purpose: 'activation',
				channel: channel === 'email' ? 'email' : 'sms',
				// Copied value, kept as issued on purpose: the link proves the address it was sent to and no other.
				sentTo: channel === 'email' ? customer.email : customer.phone,
				usableUntil: new Date(usableUntil).toISOString(),
			});
			const message: WaitingMessage = {
				id: `customer_activation:${linkId}`,
				kind: 'customer_activation',
				recordId: customer.id,
				about: { linkId, channel },
			};
			await this.waiting.keep(message, context);
			messages.push(message);
		}
		return messages;
	}

	/**
	 * Every link the customer still holds ends, in the caller's step, as staff disable or lock the account: the activation,
	 * a new password and "verify your email". Each reads "expired", and a message still waiting with one is not sent.
	 */
	async end(customerId: string): Promise<void> {
		const now = new Date().toISOString();
		await this.resets.expireAllForUser(customerId, now);
		await this.verifications.expireAllForUser(customerId, now);
	}

	/** Sends them now. The links stand whatever happens here; staff can send new ones from the customer's page. */
	async send(messages: readonly WaitingMessage[]): Promise<void> {
		for (const message of messages) await this.waiting.send(message);
	}

	/** Nothing goes once the link was used or ended, or the account was turned on, closed or moved to another address. */
	private async message({ id, recordId, about }: WaitingMessage): Promise<WaitingMessageOutcome> {
		const link = await this.linkOf(about['linkId'] as string);
		const customer = await this.customers.findById(recordId);
		if (!link || !customer) {
			this.logger.warn(`${id} was not sent: its ${customer ? 'link' : 'account'} is gone`);
			return 'done';
		}
		const { row, token } = link;
		const over = customer.status === 'active' || customer.status === 'deleted';
		if (over || linkProblem(row, new Date().toISOString()) || !holdsTheAddress(row, customer)) return 'done';
		const { status } = await this.notifications.send({
			channel: about['channel'] as NotificationChannel,
			category: 'transactional',
			templateKey: ACTIVATION_TEMPLATE,
			destination: row.sentTo as string,
			userId: customer.id,
			// The shop's activation page on this deployment, with this channel's own token. `token` alone is for the MSG91
			// version that built the link itself, until the one with `activate_url` is approved. `name` is what the email's
			// "Welcome, {{name}}" reads: the first name. Copied value, kept as issued on purpose: a sent message keeps the
			// name of its day.
			variables: {
				activate_url: this.auth.accountLink('storefront', '/auth/activate', token),
				token,
				name: greetingName(customer.displayName),
			},
			idempotencyKey: id,
		});
		return status === 'queued' ? 'held' : 'done';
	}

	/** Made again as it was made then: with the key before today's when the key was changed in between. */
	private async linkOf(linkId: string): Promise<{ token: string; row: PasswordResetToken } | null> {
		for (const token of this.auth.messageSecrets(linkId)) {
			const row = await this.auth.findByHash(token, (hash) => this.resets.findByHash(hash));
			if (row) return { token, row };
		}
		return null;
	}
}
