import { createHash, createHmac, randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
	CONTACT_MIN_ELAPSED_MS,
	normalisePhone,
	type ContactMessage,
	type ContactMessageParsed,
} from '@saha-textile/contracts';
import { languageName, PRIMARY_LOCALE } from '@saha-textile/core-domain/languages';
import type {
	ContactMessageRepository,
	MailboxPort,
	MailboxRepository,
	MailboxTokenStore,
	SiteSettingsRepository,
	TransactionManagerPort,
} from '@saha-textile/core-domain';
import { contactMailId, MailboxAccessRevoked } from '@saha-textile/core-domain';

import { addingOnce } from '../common/once/adding-once';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { CLUSTER_HOLDER, defineJob, Draining, ScheduledJobs } from '../infra/cluster';
import { LanguageStore } from '../languages/language-store';
import {
	CONTACT_MESSAGE_REPOSITORY,
	MAILBOX_PORT,
	MAILBOX_REPOSITORY,
	MAILBOX_TOKEN_STORE,
	SITE_SETTINGS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';

/** A repeat of the same message from the same address within a day is not stored again. */
const REPEAT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** How often waiting messages are tried again. */
export const CONTACT_SWEEP_MS = 5 * 60 * 1000;
/**
 * How long a message that Gmail itself refuses is tried again, from the first refusal (the developer, 2 Jan 2027). One that
 * only waits for a connected mailbox has no last day: it goes as soon as there is one.
 */
export const CONTACT_RETRY_FOR_MS = 72 * 60 * 60 * 1000;
/**
 * The rule of which refused messages the round still tries: those Gmail refuses since this moment or later. The round
 * hands it to the store's query, and nothing else decides it. One past its time stays as it is, and never stands before
 * another.
 */
export const contactTriedSince = (now: Date): string => new Date(now.getTime() - CONTACT_RETRY_FOR_MS).toISOString();
/**
 * How long one API copy holds a message for an attempt (database time). Far longer than a Gmail
 * call; a copy that stops mid-attempt lets go when it runs out, and the next round takes over.
 */
export const CONTACT_CLAIM_MS = 2 * 60 * 1000;
/** The round's lease: one copy runs it at a time; a copy that stops lets it lapse after this. */
export const CONTACT_ROUND_LEASE_MS = 5 * 60 * 1000;
const SWEEP_BATCH = 20;

/** Neither the field no person sees is filled, nor was the form sent sooner than a person can write in it. */
export const fromAPerson = (form: Partial<ContactMessageParsed> | null): boolean =>
	!form?.website && !(Number(form?.elapsedMs) < CONTACT_MIN_ELAPSED_MS);

/**
 * Contact Us (owner log § stores, Contact Us and Gmail mailboxes). A message is stored first, so
 * none is lost while Gmail is unreachable or no mailbox is chosen, then placed in the chosen
 * mailbox with Gmail import: it arrives in that Inbox unread, from the customer, Reply-To the
 * customer. Built-in spam checks only: a hidden field, time on the form, stored rate limits, a
 * link limit (in the contract) and a repeat check.
 *
 * While no mailbox is connected a message waits, however long that takes. Only what Gmail itself keeps refusing is given
 * up, 72 hours after the first refusal (`refusedSince`); a mailbox that is switched off or needs reconnecting in between
 * ends that count, because the message then waits for the mailbox again.
 *
 * Any number of API copies may run this. The retry round is a timed job (`contact-messages`): one copy runs it at a
 * time under a lease. Each attempt still claims its message first (`queued` → `sending`, one conditional write), so a
 * message is worked on by one copy at a time; it is imported with a Message-ID fixed by its id, and an attempt that
 * follows an unfinished or failed one first looks for that Message-ID in the mailbox, so a lost answer never places
 * the message twice. A copy that is stopping claims nothing new.
 */
@Injectable()
export class ContactMessagesService implements OnModuleInit {
	private readonly logger = new Logger(ContactMessagesService.name);

	constructor(
		@Inject(CONTACT_MESSAGE_REPOSITORY) private readonly messages: ContactMessageRepository,
		@Inject(MAILBOX_PORT) private readonly gmail: MailboxPort,
		@Inject(MAILBOX_REPOSITORY) private readonly mailboxes: MailboxRepository,
		@Inject(MAILBOX_TOKEN_STORE) private readonly tokens: MailboxTokenStore,
		@Inject(SITE_SETTINGS_REPOSITORY) private readonly settings: SiteSettingsRepository,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		private readonly languages: LanguageStore,
		private readonly jobs: ScheduledJobs,
		private readonly draining: Draining,
		/** This copy's name on the messages it holds. */
		@Inject(CLUSTER_HOLDER) private readonly holder: string,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	onModuleInit(): void {
		this.jobs.register(
			defineJob({
				name: 'contact-messages',
				every: CONTACT_SWEEP_MS,
				leaseMs: CONTACT_ROUND_LEASE_MS,
				run: async ({ signal }) => {
					const delivered = await this.sweep(new Date(), signal);
					return delivered ? `${delivered} delivered` : undefined;
				},
			}),
		);
	}

	/**
	 * Takes a message. A bot (hidden field filled, or the form sent within three seconds) and a
	 * repeat get the same answer as a real message, so neither learns anything from it.
	 */
	async submit(body: ContactMessageParsed, ip: string, now = new Date()): Promise<void> {
		if (!fromAPerson(body)) return;
		const contentHash = createHash('sha256').update(`${body.email}\n${body.message}`).digest('hex');
		const since = new Date(now.getTime() - REPEAT_WINDOW_MS).toISOString();
		const message: ContactMessage = {
			id: `contact_${randomUUID()}`,
			name: body.name,
			email: body.email,
			phone: body.phone ? normalisePhone(body.phone) : null,
			subject: body.subject,
			message: body.message,
			// A language the shop no longer offers is answered in English.
			locale: this.languages.shop().includes(body.locale) ? body.locale : PRIMARY_LOCALE,
			status: 'queued',
			ipHash: this.hashIp(ip),
			contentHash,
			mailboxId: null,
			gmailMessageId: null,
			attempts: 0,
			lastError: null,
			claimedBy: null,
			claimUntil: null,
			createdAt: now.toISOString(),
			deliveredAt: null,
		};
		const saved = await addingOnce(
			this.transactions,
			'contactMessage',
			async () =>
				(await this.messages.findRecentByHash(contentHash, since)) ?? (await this.messages.save(message)),
			({ id }) => ({ id }),
		);
		if (saved.id !== message.id) return;
		// Delivery runs after the answer; the sweep picks it up again if this attempt fails.
		void this.deliver(saved.id).catch((error: unknown) =>
			this.logger.warn(`Contact delivery failed: ${String(error)}`),
		);
	}

	/** Tries the waiting messages, and the refused ones still within their time, oldest first, until told to stop. */
	async sweep(now = new Date(), signal?: AbortSignal): Promise<number> {
		const pending = await this.messages.listPending(contactTriedSince(now), SWEEP_BATCH);
		let delivered = 0;
		for (const message of pending) {
			if (signal?.aborted) break;
			if ((await this.deliver(message.id))?.status === 'delivered') delivered += 1;
		}
		return delivered;
	}

	/**
	 * One attempt, under a claim. Null when another copy holds the message, took it over while this
	 * attempt ran past its hold, or this copy is stopping. Without a chosen, connected mailbox the
	 * message keeps waiting. What Gmail answered is saved after it, as one step.
	 */
	async deliver(id: string): Promise<ContactMessage | null> {
		// A stopping copy leaves the message queued for another copy's round.
		if (this.draining.isDraining()) return null;
		const claimed = await this.messages.claim(id, this.holder, CONTACT_CLAIM_MS);
		if (!claimed) return null;
		const { message, previous } = claimed;
		const settle = (outcome: Partial<ContactMessage>) =>
			this.messages.settle({ ...message, ...outcome }, this.holder);
		const waiting = message.attempts === 0 ? 'queued' : 'failed';
		const mailboxId = (await this.settings.get('mailboxes.contact'))?.mailboxId ?? null;
		const mailbox = mailboxId ? await this.mailboxes.findById(mailboxId) : null;
		const refreshToken = mailbox?.status === 'connected' ? await this.tokens.get(mailbox.id) : null;
		if (!mailbox || !refreshToken) {
			return settle({
				status: waiting,
				lastError: 'No connected Contact Us mailbox is chosen.',
				refusedSince: null,
			});
		}
		const credentials = { address: mailbox.address, refreshToken };
		const messageId = contactMailId(message.id);
		let imported: { id: string };
		try {
			// An earlier attempt that stopped half-way, or failed after Gmail took the mail, may have
			// placed it already: its fixed Message-ID finds it.
			const earlier =
				previous === 'sending' || message.attempts > 0
					? await this.gmail.findByMessageId(credentials, messageId)
					: null;
			imported =
				earlier ??
				(await this.gmail.importMessage(credentials, {
					fromName: message.name,
					fromAddress: message.email,
					to: mailbox.address,
					replyTo: message.email,
					subject: `Contact Us: ${message.subject}`,
					text: this.body(message),
					messageId,
				}));
		} catch (error) {
			const revoked = error instanceof MailboxAccessRevoked;
			const { status } = error as { status?: unknown };
			return this.inOneStep(async () => {
				if (revoked) await this.mailboxes.change(mailbox, { status: 'needs_reconnect' });
				return settle({
					status: 'failed',
					mailboxId: mailbox.id,
					attempts: message.attempts + 1,
					lastError: revoked ? 'Mailbox needs reconnecting.' : `Gmail ${String(status ?? 'error')}`,
					refusedSince: revoked ? null : (message.refusedSince ?? new Date().toISOString()),
				});
			});
		}
		return settle({
			status: 'delivered',
			mailboxId: mailbox.id,
			gmailMessageId: imported.id,
			attempts: message.attempts + 1,
			lastError: null,
			deliveredAt: new Date().toISOString(),
		});
	}

	private inOneStep<T>(work: () => Promise<T>): Promise<T> {
		return this.transactions ? this.transactions.withTransaction(work) : work();
	}

	/** What staff read: the customer's details, the language to reply in, then the message. */
	private body(message: ContactMessage): string {
		return [
			`Name: ${message.name}`,
			`Email: ${message.email}`,
			...(message.phone ? [`Phone: ${message.phone}`] : []),
			`Reply in: ${languageName(message.locale)}`,
			'',
			message.message,
			'',
			'—',
			'Sent from the Contact Us page of the Saha Textile shop.',
		].join('\n');
	}

	/** The connection address, never stored raw: keyed with the mailbox key when there is one. */
	private hashIp(ip: string): string {
		const key = this.config.mail.tokenKey;
		return key
			? createHmac('sha256', Buffer.from(key, 'base64')).update(`contact-ip:${ip}`).digest('hex')
			: createHash('sha256').update(`contact-ip:${ip}`).digest('hex');
	}
}
