import { createHash, createHmac, randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
	CONTACT_MIN_ELAPSED_MS,
	normalisePhone,
	type ContactMessage,
	type ContactMessageParsed,
	type Mailbox,
} from '@saha-textile/contracts';
import { languageName, PRIMARY_LOCALE } from '@saha-textile/core-domain/languages';
import type {
	ContactMessageRepository,
	ImportedMail,
	MailboxCredentials,
	MailboxPort,
	MailboxRepository,
	MailboxTokenStore,
	MailDropPort,
	SiteSettingsRepository,
	TransactionManagerPort,
} from '@saha-textile/core-domain';
import { contactMailId, contactSender, MailboxAccessRevoked, MailDropRefused } from '@saha-textile/core-domain';

import { addingOnce } from '../common/once/adding-once';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { environmentMark } from '../config/deployment-hardening';
import { CLUSTER_HOLDER, defineJob, Draining, ScheduledJobs } from '../infra/cluster';
import { LanguageStore } from '../languages/language-store';
import {
	CONTACT_MESSAGE_REPOSITORY,
	MAIL_DROP,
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
 * How long one API copy holds a message for an attempt (database time). Longer than all of an attempt's calls to Google
 * may take together; a copy that stops mid-attempt lets go when it runs out, and the next round takes over.
 */
export const CONTACT_CLAIM_MS = 10 * 60 * 1000;
/** The round's lease: one copy runs it at a time; a copy that stops lets it lapse after this. */
export const CONTACT_ROUND_LEASE_MS = 5 * 60 * 1000;
/** Messages read at a time; a round reads the next ones as long as messages arrive. */
export const CONTACT_BATCH = 20;
/** How long before the database deletes a message that never arrived the log says so. */
export const CONTACT_LEAVING_MS = 7 * 24 * 60 * 60 * 1000;

/** Where messages go now. */
interface ContactWay {
	address: string;
	/** The mailbox chosen in Settings › Mailboxes, connected or not. */
	mailbox: Mailbox | null;
	/** That mailbox's own sign-in, while it is connected. Never null on a server without the add-only key. */
	own: MailboxCredentials | null;
}

/** Why an attempt failed, without an address, a key or a word of the message. */
function failure(error: unknown): string {
	if (error instanceof MailboxAccessRevoked) return 'Mailbox needs reconnecting.';
	if (error instanceof MailDropRefused) return `Google refused the key (${error.reason}).`;
	return `Gmail ${String((error as { status?: unknown }).status ?? 'error')}`;
}

/** Neither the field no person sees is filled, nor was the form sent sooner than a person can write in it. */
export const fromAPerson = (form: Partial<ContactMessageParsed> | null): boolean =>
	!form?.website && !(Number(form?.elapsedMs) < CONTACT_MIN_ELAPSED_MS);

/**
 * Contact Us (owner log § stores, Contact Us and Gmail mailboxes). A message is stored first, so
 * none is lost while Gmail is unreachable, then placed in the shop's Gmail mailbox with Gmail
 * import: it arrives in that Inbox unread, from the customer, Reply-To the customer. Built-in spam
 * checks only: a hidden field, time on the form, stored rate limits, a link limit (in the contract)
 * and a repeat check.
 *
 * **It always reaches Gmail** (the developer, 2 Jan 2027), whether or not the mailbox is connected in the admin: the
 * add-only key (`MailDropPort`) places it in the mailbox chosen in Settings › Mailboxes, or in the key's own address
 * while none is chosen. The mailbox's own sign-in carries it on a server without that key, and when Google refuses the
 * key. With neither it waits, and nothing is ever given up: waiting messages are tried in turn, the one tried longest ago
 * first, so a message that is refused every time never holds up the others.
 *
 * Any number of API copies may run this. The retry round is a timed job (`contact-messages`): one copy runs it at a
 * time under a lease. Each attempt still claims its message first (`queued` → `sending`, one conditional write), so a
 * message is worked on by one copy at a time. It is imported with a Message-ID fixed by its id, and an attempt that
 * follows an unfinished or failed one first looks for that Message-ID in the mailbox, so a lost answer never places the
 * message twice. The add-only key can't look: with a mailbox that isn't connected, a lost answer is followed by the same
 * mail once more, rather than by none. A copy that is stopping claims nothing new.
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
		/** Null on a server without the add-only key. */
		@Inject(MAIL_DROP) private readonly drop: MailDropPort | null = null,
	) {}

	onModuleInit(): void {
		this.jobs.register(
			defineJob({
				name: 'contact-messages',
				every: CONTACT_SWEEP_MS,
				leaseMs: CONTACT_ROUND_LEASE_MS,
				run: async ({ signal }) => {
					const delivered = await this.sweep(new Date(), signal);
					await this.sayLeaving();
					return this.note(delivered);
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
			triedAt: null,
			leavingSaidAt: null,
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

	/**
	 * Tries the waiting messages, each once, the one tried longest ago first. Goes on as long as messages arrive, so what
	 * waited for weeks is there within minutes; a batch of which none arrived ends the round. Ends early when told to stop.
	 */
	async sweep(now = new Date(), signal?: AbortSignal): Promise<number> {
		let delivered = 0;
		for (;;) {
			const pending = await this.messages.listPending(now.toISOString(), CONTACT_BATCH);
			const before = delivered;
			for (const message of pending) {
				if (signal?.aborted) return delivered;
				if ((await this.deliver(message.id))?.status === 'delivered') delivered += 1;
			}
			if (delivered === before) return delivered;
		}
	}

	/** What the round did and what still waits, for Settings › Timed jobs. */
	private async note(delivered: number): Promise<string | undefined> {
		const { count, lastError } = await this.messages.waiting();
		const why = (await this.way()) ? lastError : 'No mailbox to put them in.';
		const parts = [
			...(delivered ? [`${delivered} delivered`] : []),
			...(count ? [`${count} waiting${why ? `: ${why}` : ''}`] : []),
		];
		return parts.join('; ') || undefined;
	}

	/** A message that never arrived is not deleted unseen: the log names it once, a week before, without a word of it. */
	private async sayLeaving(): Promise<void> {
		const leaving = await this.messages.listLeaving(CONTACT_LEAVING_MS, CONTACT_BATCH);
		for (const { id, createdAt, leavesAt } of leaving) {
			this.logger.warn(
				`Contact Us message ${id} of ${createdAt} has not reached a mailbox yet. The database deletes it on ${leavesAt}, twelve months after it came.`,
			);
		}
		if (leaving.length) await this.messages.saidLeaving(leaving.map(({ id }) => id));
	}

	/** Where messages go at this moment, or null when nothing can carry them: no key, and no chosen, connected mailbox. */
	private async way(): Promise<ContactWay | null> {
		const mailboxId = (await this.settings.get('mailboxes.contact'))?.mailboxId ?? null;
		const mailbox = mailboxId ? await this.mailboxes.findById(mailboxId) : null;
		const address = mailbox?.address ?? this.drop?.address;
		if (!address) return null;
		const refreshToken = mailbox?.status === 'connected' ? await this.tokens.get(mailbox.id) : null;
		const own = refreshToken ? { address, refreshToken } : null;
		return own || this.drop ? { address, mailbox, own } : null;
	}

	/** Places a claimed message's mail with the add-only key; null when the mailbox's own sign-in has to do it. */
	private async byKey({ address, own }: ContactWay, mail: ImportedMail): Promise<{ id: string | null } | null> {
		if (!this.drop) return null;
		try {
			return await this.drop.place(address, mail);
		} catch (error) {
			// Only a refused key has placed nothing for certain; after any other failure the mail may be there.
			if (!own || !(error instanceof MailDropRefused)) throw error;
			this.logger.warn(`Google refused the Contact Us key (${error.reason}): the connected mailbox is used.`);
			return null;
		}
	}

	/**
	 * One attempt, under a claim. Null when another copy holds the message, took it over while this
	 * attempt ran past its hold, or this copy is stopping; also when nothing can carry it, and then it
	 * keeps waiting as it is. What Gmail answered is saved after it, as one step.
	 */
	async deliver(id: string): Promise<ContactMessage | null> {
		// A stopping copy leaves the message queued for another copy's round.
		if (this.draining.isDraining()) return null;
		const way = await this.way();
		if (!way) return null;
		const claimed = await this.messages.claim(id, this.holder, CONTACT_CLAIM_MS);
		if (!claimed) return null;
		const { message, previous } = claimed;
		const { mailbox, own } = way;
		const mail = this.mail(message, way.address);
		/** The chosen mailbox, once Google says in this attempt that its sign-in is over. */
		let signedOut: Mailbox | null = null;
		const settle = (outcome: Partial<ContactMessage>) =>
			this.inOneStep(async () => {
				if (signedOut) await this.mailboxes.change(signedOut, { status: 'needs_reconnect' });
				return this.messages.settle(
					{ ...message, mailboxId: mailbox?.id ?? null, attempts: message.attempts + 1, ...outcome },
					this.holder,
				);
			});
		let placed: { id: string | null };
		try {
			// An earlier attempt that stopped half-way, or failed after Gmail took the mail, may have
			// placed it already: its fixed Message-ID finds it, where the mailbox's own sign-in may look.
			const earlier =
				own && (previous === 'sending' || message.attempts > 0)
					? await this.gmail.findByMessageId(own, mail.messageId).catch((error: unknown) => {
							// The key places the mail without that sign-in, so a look that fails never holds it up.
							if (!this.drop) throw error;
							if (error instanceof MailboxAccessRevoked) signedOut = mailbox;
							return null;
						})
					: null;
			placed =
				earlier ??
				(await this.byKey(way, mail)) ??
				// Without the key, or with a refused one, the way has the mailbox's own sign-in.
				(await this.gmail.importMessage(own as MailboxCredentials, mail));
		} catch (error) {
			if (error instanceof MailboxAccessRevoked) signedOut = mailbox;
			return settle({ status: 'failed', lastError: failure(error) });
		}
		return settle({
			status: 'delivered',
			gmailMessageId: placed.id,
			lastError: null,
			deliveredAt: new Date().toISOString(),
		});
	}

	private inOneStep<T>(work: () => Promise<T>): Promise<T> {
		return this.transactions ? this.transactions.withTransaction(work) : work();
	}

	/** The mail a message becomes, the same at every attempt. */
	private mail(message: ContactMessage, to: string): ImportedMail {
		const { note, ...from } = contactSender(message, this.config.mail.domain);
		return {
			...from,
			to,
			replyTo: message.email,
			subject: `${environmentMark(this.config)}Contact Us: ${message.subject}`,
			text: this.body(message, note),
			messageId: contactMailId(message.id),
			writtenAt: message.createdAt,
		};
	}

	/** What staff read: a warning if there is one, the customer's details, the language to reply in, then the message. */
	private body(message: ContactMessage, note: string | null): string {
		return [
			...(note ? [note, ''] : []),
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
