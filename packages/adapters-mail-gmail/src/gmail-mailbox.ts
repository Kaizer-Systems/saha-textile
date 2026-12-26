import type {
	InboxDraft,
	InboxDraftPage,
	InboxFolder,
	InboxLabel,
	InboxThread,
	InboxThreadPage,
	InboxThreadSummary,
	MailboxFilter,
	MailboxFilterWrite,
	MailboxSendAs,
	MailboxVacation,
} from '@saha-textile/contracts';
import {
	FOLDER_LABELS,
	KeptSignIns,
	MailboxAccessRevoked,
	onDomain,
	type ImportedMail,
	type DraftRef,
	type KeptSession,
	type MailboxCredentials,
	type MailboxFeature,
	type MailboxGrant,
	type MailboxPort,
	type OutgoingMail,
} from '@saha-textile/core-domain';
import { z } from 'zod';

import {
	GmailMessage,
	GmailThread,
	inlinePictureParts,
	toDraftSummary,
	toInboxDraft,
	toInboxThread,
	toThreadSummary,
} from './gmail-message.js';
import { cleanComposedHtml, htmlToText } from './clean-html.js';
import { buildImport, buildOutgoing, toRaw } from './mime.js';
import { indiaSearchDays } from './search-days.js';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const REVOKE = 'https://oauth2.googleapis.com/revoke';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
/** Read, send, label and trash. */
const MODIFY = 'https://www.googleapis.com/auth/gmail.modify';
/** Filters, vacation reply and the main address's signature. */
const SETTINGS = 'https://www.googleapis.com/auth/gmail.settings.basic';
/** Full access: the only scope Gmail accepts for deleting mail for good (threads.delete, messages.batchDelete). */
const FULL = 'https://mail.google.com/';
/**
 * What a sign-in asks for (owner log § admin Inbox upgrade, 2026-11-19). A mailbox connected before
 * these were added keeps working with what it granted; the features below wait for a reconnect.
 */
const SCOPES = [MODIFY, SETTINGS, FULL];
/** The scope each optional feature needs. */
const FEATURE_SCOPE: Readonly<Record<MailboxFeature, string>> = { delete_forever: FULL, settings: SETTINGS };
/**
 * Conversations per page. Each line costs one metadata read (10 quota units) and Gmail allows
 * 250 units per mailbox per second, so 20 keeps a page inside one second's allowance.
 */
const PAGE_SIZE = 20;
/** Refresh an access token this long before Google says it expires. */
const EARLY_MS = 60_000;
/** A sign-in Google has not answered by then has failed; the mailbox's next call signs in again. */
const SIGN_IN_TIMEOUT_MS = 15_000;
/** Gmail reads in flight at once in this process, across all mailboxes; more queue. */
const MAX_PARALLEL = 8;
/**
 * Calls a second per mailbox across every API copy, when the API passes a shared pace: Gmail allows 250 quota units
 * per mailbox per second and a metadata read costs 10.
 */
export const GMAIL_CALLS_PER_SECOND = 25;
/** The longest a call waits for room in its mailbox's second before it goes ahead anyway (Gmail's 429 retries remain). */
const MAX_PACE_WAIT_MS = 5_000;
/** Waits before retrying a call Gmail refused as too fast. */
const RETRY_WAITS_MS = [500, 1500];
/** Remembered list pages and conversation lines, oldest forgotten first. */
const MAX_PAGES = 200;
const MAX_SUMMARIES = 5_000;
/** Pictures fetched to show inside one conversation; more stay as attachments. */
const MAX_INLINE_PICTURES = 10;

const TokenResponse = z.object({
	access_token: z.string(),
	expires_in: z.number(),
	refresh_token: z.string().optional(),
	/** Space-separated scopes Google actually granted. */
	scope: z.string().optional(),
});
const Profile = z.object({ emailAddress: z.string(), historyId: z.string().optional() });
const ThreadList = z.object({
	threads: z.array(z.object({ id: z.string(), historyId: z.string().optional() })).default([]),
	nextPageToken: z.string().optional(),
	resultSizeEstimate: z.number().optional(),
});
const Attachment = z.object({ data: z.string() });
const SentMessage = z.object({ id: z.string(), threadId: z.string() });
const Label = z.object({
	id: z.string().default(''),
	name: z.string().default(''),
	type: z.string().default('user'),
	labelListVisibility: z.string().optional(),
	threadsUnread: z.number().default(0),
	threadsTotal: z.number().default(0),
	messagesTotal: z.number().default(0),
});
const LabelList = z.object({ labels: z.array(Label).default([]) });
const IdList = z.object({
	messages: z.array(z.object({ id: z.string() })).optional(),
	threads: z.array(z.object({ id: z.string() })).optional(),
	nextPageToken: z.string().optional(),
});
const MinimalThread = z.object({
	messages: z.array(z.object({ id: z.string(), labelIds: z.array(z.string()).default([]) })).default([]),
});
/** Gmail's category tabs shown under Categories, when the mailbox uses them. Primary is the Inbox itself. */
const CATEGORIES = ['CATEGORY_SOCIAL', 'CATEGORY_PROMOTIONS', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS'];
/** Ids per page when only ids are wanted (Gmail allows 500). */
const ID_PAGE = 500;
/** Gmail's own limit for one batch change or batch delete. */
export const GMAIL_BATCH = 1_000;
const GmailFilter = z.object({
	id: z.string(),
	criteria: z
		.object({
			from: z.string().optional(),
			to: z.string().optional(),
			subject: z.string().optional(),
			query: z.string().optional(),
			hasAttachment: z.boolean().optional(),
		})
		.passthrough()
		.default({}),
	action: z
		.object({
			addLabelIds: z.array(z.string()).default([]),
			removeLabelIds: z.array(z.string()).default([]),
			forward: z.string().optional(),
		})
		.default({ addLabelIds: [], removeLabelIds: [] }),
});
const FilterList = z.object({ filter: z.array(GmailFilter).default([]) });
const GmailVacation = z.object({
	enableAutoReply: z.boolean().default(false),
	responseSubject: z.string().default(''),
	responseBodyPlainText: z.string().default(''),
	responseBodyHtml: z.string().default(''),
	restrictToContacts: z.boolean().default(false),
	restrictToDomain: z.boolean().default(false),
	startTime: z.string().optional(),
	endTime: z.string().optional(),
});

const toFilter = (filter: z.infer<typeof GmailFilter>): MailboxFilter => ({
	id: filter.id,
	criteria: {
		...(filter.criteria.from ? { from: filter.criteria.from } : {}),
		...(filter.criteria.to ? { to: filter.criteria.to } : {}),
		...(filter.criteria.subject ? { subject: filter.criteria.subject } : {}),
		...(filter.criteria.query ? { query: filter.criteria.query } : {}),
		...(filter.criteria.hasAttachment ? { hasAttachment: true } : {}),
	},
	addLabelIds: filter.action.addLabelIds,
	removeLabelIds: filter.action.removeLabelIds,
	forwardTo: filter.action.forward ?? null,
});

const msTime = (value: string | undefined): string | null =>
	value && /^\d+$/.test(value) ? new Date(Number(value)).toISOString() : null;

const toVacation = (vacation: z.infer<typeof GmailVacation>): MailboxVacation => ({
	enabled: vacation.enableAutoReply,
	subject: vacation.responseSubject,
	message: vacation.responseBodyPlainText || htmlToText(vacation.responseBodyHtml).trim(),
	contactsOnly: vacation.restrictToContacts,
	domainOnly: vacation.restrictToDomain,
	startTime: msTime(vacation.startTime),
	endTime: msTime(vacation.endTime),
});

const SendAsList = z.object({
	sendAs: z
		.array(
			z.object({
				sendAsEmail: z.string(),
				displayName: z.string().default(''),
				signature: z.string().default(''),
				isPrimary: z.boolean().default(false),
				verificationStatus: z.string().optional(),
			}),
		)
		.default([]),
});

export interface GmailMailboxConfig {
	clientId: string;
	clientSecret: string;
	/** The API's OAuth callback address, as registered on the Google Cloud client. */
	redirectUri: string;
	/** The shop's Google Workspace domain; sign-ins from any other address are refused. */
	domain: string;
	fetch?: typeof fetch;
	now?: () => number;
	/** Waits between retries; tests pass one that does not wait. */
	sleep?: (ms: number) => Promise<void>;
	/**
	 * Paces each mailbox's calls across every API copy (A-07): counts one call to `key` against `max` per `windowMs`
	 * in a store all copies share, and says when the window starts again when it is full. Absent: only this process's
	 * parallel cap applies.
	 */
	pace?: (key: string, max: number, windowMs: number) => Promise<{ allowed: boolean; retryAfterMs: number }>;
}

/** A map that forgets its oldest entry past `max`, so memory stays bounded. */
class Recent<V> {
	private readonly entries = new Map<string, V>();
	constructor(private readonly max: number) {}

	get(key: string): V | undefined {
		const value = this.entries.get(key);
		if (value !== undefined) {
			this.entries.delete(key);
			this.entries.set(key, value);
		}
		return value;
	}

	delete(key: string): void {
		this.entries.delete(key);
	}

	set(key: string, value: V): void {
		this.entries.delete(key);
		this.entries.set(key, value);
		if (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value as string);
	}
}

/** At most `max` jobs at once; the rest wait their turn. */
class Limiter {
	private running = 0;
	private readonly queue: (() => void)[] = [];
	constructor(private readonly max: number) {}

	async run<T>(job: () => Promise<T>): Promise<T> {
		if (this.running >= this.max) await new Promise<void>((resolve) => this.queue.push(resolve));
		this.running++;
		try {
			return await job();
		} finally {
			this.running--;
			this.queue.shift()?.();
		}
	}
}

/** A Gmail call failed for a reason other than a withdrawn grant. Carries the status only. */
export class GmailApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
		this.name = 'GmailApiError';
	}
}

/**
 * Gmail implementation of `MailboxPort`, over Google's REST API with plain `fetch` (no Google
 * SDK). The client secret and refresh tokens stay inside this class: errors carry an HTTP status
 * and never a token, a body or an address with a token in it. Access tokens live only in memory.
 */
export class GmailMailbox implements MailboxPort {
	private readonly fetchImpl: typeof fetch;
	private readonly now: () => number;
	private readonly sleep: (ms: number) => Promise<void>;
	/** Access tokens, by refresh token. */
	private readonly signIns: KeptSignIns;
	private readonly limiter = new Limiter(MAX_PARALLEL);
	/**
	 * The last answer for each mailbox, folder, search and page, with the mailbox's history id at
	 * the time. Gmail moves that id on every change, so an unchanged id means an unchanged page.
	 */
	private readonly pages = new Recent<{ historyId: string; page: InboxThreadPage }>(MAX_PAGES);
	/** Each conversation's list line, with the conversation's own history id. */
	private readonly summaries = new Recent<{ historyId: string; summary: InboxThreadSummary }>(MAX_SUMMARIES);
	/** Each mailbox's label list, reused while nothing in the mailbox changed. */
	private readonly labelLists = new Recent<{ historyId: string; labels: InboxLabel[] }>(MAX_PAGES);

	constructor(private readonly config: GmailMailboxConfig) {
		this.fetchImpl = config.fetch ?? fetch;
		this.now = config.now ?? Date.now;
		this.signIns = new KeptSignIns(this.now);
		this.sleep = config.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	}

	signInUrl(state: string): string {
		const params = new URLSearchParams({
			client_id: this.config.clientId,
			redirect_uri: this.config.redirectUri,
			response_type: 'code',
			scope: SCOPES.join(' '),
			access_type: 'offline',
			// Always ask, so Google always returns a refresh token, even on a reconnect.
			prompt: 'consent select_account',
			hd: this.config.domain,
			include_granted_scopes: 'false',
			state,
		});
		return `${AUTH}?${params.toString()}`;
	}

	async completeSignIn(code: string): Promise<MailboxGrant> {
		const grant = TokenResponse.parse(
			await this.form(TOKEN, {
				code,
				client_id: this.config.clientId,
				client_secret: this.config.clientSecret,
				redirect_uri: this.config.redirectUri,
				grant_type: 'authorization_code',
			}),
		);
		if (!grant.refresh_token) throw new GmailApiError('Google returned no refresh token', 400);
		const profile = Profile.parse(await this.call(grant.access_token, 'GET', '/profile'));
		const address = profile.emailAddress.toLowerCase();
		if (!onDomain(address, this.config.domain)) {
			// The token is never stored, so a failed withdrawal leaves nothing we can use; the
			// person is still told their address is outside the shop's domain.
			await this.revokeToken(grant.refresh_token).catch(() => undefined);
			throw new GmailApiError(`Only ${this.config.domain} mailboxes can be connected`, 403);
		}
		this.signIns.keep(grant.refresh_token, {
			token: grant.access_token,
			expiresAt: this.now() + grant.expires_in * 1000,
		});
		const scopes = grant.scope ? grant.scope.split(' ').filter(Boolean) : [MODIFY];
		return { address, refreshToken: grant.refresh_token, scopes };
	}

	featuresMissing(grantedScopes: readonly string[]): MailboxFeature[] {
		// Full access includes everything the settings scope allows.
		const has = (scope: string) => grantedScopes.includes(scope) || grantedScopes.includes(FULL);
		return (Object.keys(FEATURE_SCOPE) as MailboxFeature[]).filter((feature) => !has(FEATURE_SCOPE[feature]));
	}

	async revoke(credentials: MailboxCredentials): Promise<void> {
		this.signIns.forget(credentials.refreshToken);
		await this.revokeToken(credentials.refreshToken);
	}

	/**
	 * One page of a folder. Gmail is first asked only whether anything changed (1 quota unit); an
	 * unchanged mailbox answers from memory. Otherwise the list comes back with each
	 * conversation's history id, and only conversations that changed are read again.
	 */
	async listThreads(
		credentials: MailboxCredentials,
		folder: InboxFolder,
		query: string | undefined,
		pageToken: string | undefined,
		labelId?: string,
	): Promise<InboxThreadPage> {
		const key = [credentials.address, folder, labelId ?? '', query ?? '', pageToken ?? ''].join('\u0000');
		const profile = Profile.parse(await this.authorised(credentials, 'GET', '/profile'));
		const cached = this.pages.get(key);
		if (cached && profile.historyId && cached.historyId === profile.historyId) return cached.page;

		const params = placeParams({ folder, label: labelId, query }, PAGE_SIZE);
		if (pageToken) params.set('pageToken', pageToken);
		const list = ThreadList.parse(await this.authorised(credentials, 'GET', `/threads?${params.toString()}`));
		const metadata = new URLSearchParams({ format: 'metadata' });
		for (const name of ['From', 'To', 'Subject', 'Date', 'Message-ID']) metadata.append('metadataHeaders', name);
		const threads = await Promise.all(
			list.threads.map(async ({ id, historyId }) => {
				const lineKey = `${credentials.address}\u0000${id}`;
				const known = this.summaries.get(lineKey);
				if (known && historyId && known.historyId === historyId) return known.summary;
				const summary = toThreadSummary(
					GmailThread.parse(
						await this.authorised(
							credentials,
							'GET',
							`/threads/${encodeURIComponent(id)}?${metadata.toString()}`,
						),
					),
				);
				if (historyId) this.summaries.set(lineKey, { historyId, summary });
				return summary;
			}),
		);
		const page = { threads, nextPageToken: list.nextPageToken ?? null, estimate: list.resultSizeEstimate ?? null };
		if (profile.historyId) this.pages.set(key, { historyId: profile.historyId, page });
		return page;
	}

	async listThreadIds(
		credentials: MailboxCredentials,
		place: { folder: InboxFolder; label?: string; query?: string },
		pageToken: string | undefined,
	): Promise<{ ids: string[]; nextPageToken: string | null }> {
		const params = placeParams(place, ID_PAGE);
		if (pageToken) params.set('pageToken', pageToken);
		const list = IdList.parse(await this.authorised(credentials, 'GET', `/threads?${params.toString()}`));
		return { ids: (list.threads ?? []).map((thread) => thread.id), nextPageToken: list.nextPageToken ?? null };
	}

	/**
	 * The labels Gmail shows in the mailbox's own list (hidden ones stay hidden), and the category
	 * tabs the mailbox actually uses, with conversation counts. Gmail lists labels without counts,
	 * so each is asked for once; the whole list is reused while nothing in the mailbox changed.
	 */
	async listLabels(credentials: MailboxCredentials): Promise<InboxLabel[]> {
		const profile = Profile.parse(await this.authorised(credentials, 'GET', '/profile'));
		const cached = this.labelLists.get(credentials.address);
		if (cached && profile.historyId && cached.historyId === profile.historyId) return cached.labels;
		const all = LabelList.parse(await this.authorised(credentials, 'GET', '/labels')).labels;
		const wanted = all.filter((label) =>
			label.type === 'user' ? label.labelListVisibility !== 'labelHide' : CATEGORIES.includes(label.id),
		);
		const counted = await Promise.all(
			wanted.map(async (label) =>
				Label.parse(await this.authorised(credentials, 'GET', `/labels/${encodeURIComponent(label.id)}`)),
			),
		);
		const labels = counted
			.filter((label) => label.type === 'user' || label.threadsTotal > 0)
			.map(toInboxLabel)
			.sort((a, b) => a.name.localeCompare(b.name));
		if (profile.historyId) this.labelLists.set(credentials.address, { historyId: profile.historyId, labels });
		return labels;
	}

	async createLabel(credentials: MailboxCredentials, name: string): Promise<InboxLabel> {
		this.labelLists.delete(credentials.address);
		const body = await this.authorised(credentials, 'POST', '/labels', {
			json: { name, labelListVisibility: 'labelShow', messageListVisibility: 'show' },
		});
		return toInboxLabel(Label.parse(body));
	}

	async renameLabel(credentials: MailboxCredentials, labelId: string, name: string): Promise<InboxLabel | null> {
		this.labelLists.delete(credentials.address);
		const body = await this.authorised(credentials, 'PATCH', `/labels/${encodeURIComponent(labelId)}`, {
			json: { name },
			missing: true,
		});
		return body === null ? null : toInboxLabel(Label.parse(body));
	}

	async deleteLabel(credentials: MailboxCredentials, labelId: string): Promise<void> {
		this.labelLists.delete(credentials.address);
		await this.authorised(credentials, 'DELETE', `/labels/${encodeURIComponent(labelId)}`, { missing: true });
	}

	async binCount(credentials: MailboxCredentials): Promise<{ threads: number; messages: number }> {
		const bin = Label.parse(await this.authorised(credentials, 'GET', '/labels/TRASH'));
		return { threads: bin.threadsTotal, messages: bin.messagesTotal };
	}

	async threadMessageLabels(
		credentials: MailboxCredentials,
		threadId: string,
	): Promise<{ id: string; labelIds: string[] }[] | null> {
		const body = await this.authorised(
			credentials,
			'GET',
			`/threads/${encodeURIComponent(threadId)}?format=minimal`,
			{ missing: true },
		);
		return body === null ? null : MinimalThread.parse(body).messages;
	}

	async modifyMessages(
		credentials: MailboxCredentials,
		messageIds: readonly string[],
		change: { add: readonly string[]; remove: readonly string[] },
	): Promise<void> {
		for (let start = 0; start < messageIds.length; start += GMAIL_BATCH) {
			await this.authorised(credentials, 'POST', '/messages/batchModify', {
				json: {
					ids: messageIds.slice(start, start + GMAIL_BATCH),
					addLabelIds: change.add,
					removeLabelIds: change.remove,
				},
			});
		}
	}

	async deleteThreadForever(credentials: MailboxCredentials, threadId: string): Promise<void> {
		await this.authorised(credentials, 'DELETE', `/threads/${encodeURIComponent(threadId)}`, { missing: true });
	}

	async deleteMessagesForever(credentials: MailboxCredentials, messageIds: readonly string[]): Promise<void> {
		for (let start = 0; start < messageIds.length; start += GMAIL_BATCH) {
			await this.authorised(credentials, 'POST', '/messages/batchDelete', {
				json: { ids: messageIds.slice(start, start + GMAIL_BATCH) },
			});
		}
	}

	async createDraft(credentials: MailboxCredentials, mail: OutgoingMail): Promise<DraftRef> {
		const raw = toRaw(buildOutgoing(mail, new Date(this.now())));
		return toRef(
			await this.authorised(credentials, 'POST', '/drafts', {
				json: { message: { raw, ...(mail.threadId ? { threadId: mail.threadId } : {}) } },
			}),
		);
	}

	/**
	 * Gmail replaces a draft whole, so files already in it are copied from Gmail into the new
	 * version when asked; the browser sends each file once.
	 */
	async updateDraft(
		credentials: MailboxCredentials,
		draftId: string,
		mail: OutgoingMail,
		keepAttachments: boolean,
	): Promise<DraftRef | null> {
		const attachments = [...mail.attachments];
		if (keepAttachments) {
			const current = await this.getDraft(credentials, draftId);
			if (!current) return null;
			for (const file of current.attachments) {
				const copy = await this.getAttachment(credentials, current.version, file.id);
				if (copy) attachments.push({ filename: file.filename, mimeType: file.mimeType, data: copy.data });
			}
		}
		const raw = toRaw(buildOutgoing({ ...mail, attachments }, new Date(this.now())));
		const body = await this.authorised(credentials, 'PUT', `/drafts/${encodeURIComponent(draftId)}`, {
			json: { id: draftId, message: { raw, ...(mail.threadId ? { threadId: mail.threadId } : {}) } },
			missing: true,
		});
		return body === null ? null : toRef(body);
	}

	async getDraft(credentials: MailboxCredentials, draftId: string): Promise<InboxDraft | null> {
		const body = await this.authorised(credentials, 'GET', `/drafts/${encodeURIComponent(draftId)}?format=full`, {
			missing: true,
		});
		if (body === null) return null;
		const draft = z.object({ id: z.string(), message: GmailMessage }).parse(body);
		return toInboxDraft(draft.id, draft.message);
	}

	async listDrafts(credentials: MailboxCredentials, pageToken: string | undefined): Promise<InboxDraftPage> {
		const params = new URLSearchParams({ maxResults: String(PAGE_SIZE) });
		if (pageToken) params.set('pageToken', pageToken);
		const list = DraftList.parse(await this.authorised(credentials, 'GET', `/drafts?${params.toString()}`));
		const metadata = new URLSearchParams({ format: 'metadata' });
		for (const name of ['To', 'Subject', 'Date']) metadata.append('metadataHeaders', name);
		const drafts = await Promise.all(
			(list.drafts ?? []).map(async ({ id }) => {
				const body = await this.authorised(
					credentials,
					'GET',
					`/drafts/${encodeURIComponent(id)}?${metadata.toString()}`,
					{ missing: true },
				);
				if (body === null) return null;
				const draft = z.object({ id: z.string(), message: GmailMessage }).parse(body);
				return toDraftSummary(draft.id, draft.message);
			}),
		);
		return {
			drafts: drafts.filter((draft): draft is NonNullable<typeof draft> => draft !== null),
			nextPageToken: list.nextPageToken ?? null,
		};
	}

	async deleteDraft(credentials: MailboxCredentials, draftId: string): Promise<void> {
		await this.authorised(credentials, 'DELETE', `/drafts/${encodeURIComponent(draftId)}`, { missing: true });
	}

	async sendDraft(
		credentials: MailboxCredentials,
		draftId: string,
	): Promise<{ id: string; threadId: string } | null> {
		const body = await this.authorised(credentials, 'POST', '/drafts/send', {
			json: { id: draftId },
			missing: true,
		});
		return body === null ? null : SentMessage.parse(body);
	}

	async findByMessageId(
		credentials: MailboxCredentials,
		messageId: string,
	): Promise<{ id: string; threadId: string } | null> {
		const params = new URLSearchParams({
			q: `rfc822msgid:${messageId.replace(/[<>\s]/g, '')}`,
			maxResults: '1',
			includeSpamTrash: 'true',
		});
		const list = MessageList.parse(await this.authorised(credentials, 'GET', `/messages?${params.toString()}`));
		return list.messages?.[0] ?? null;
	}

	async listBinMessageIds(
		credentials: MailboxCredentials,
		pageToken: string | undefined,
	): Promise<{ ids: string[]; nextPageToken: string | null }> {
		const params = new URLSearchParams({
			labelIds: 'TRASH',
			includeSpamTrash: 'true',
			maxResults: String(ID_PAGE),
		});
		if (pageToken) params.set('pageToken', pageToken);
		const list = IdList.parse(await this.authorised(credentials, 'GET', `/messages?${params.toString()}`));
		return { ids: (list.messages ?? []).map((message) => message.id), nextPageToken: list.nextPageToken ?? null };
	}

	/** A whole conversation, with pictures sent inside its mails (under 1 MB) shown in place. */
	async getThread(credentials: MailboxCredentials, threadId: string): Promise<InboxThread | null> {
		const body = await this.authorised(credentials, 'GET', `/threads/${encodeURIComponent(threadId)}?format=full`, {
			missing: true,
		});
		if (body === null) return null;
		const thread = GmailThread.parse(body);
		const wanted = thread.messages
			.flatMap((message) => inlinePictureParts(message).map((picture) => ({ ...picture, messageId: message.id })))
			.slice(0, MAX_INLINE_PICTURES);
		const inline = new Map<string, string>();
		await Promise.all(
			wanted.map(async (picture) => {
				// A picture that cannot be read stays an attachment; the message still opens.
				const file = await this.getAttachment(credentials, picture.messageId, picture.attachmentId).catch(
					() => null,
				);
				if (file)
					inline.set(
						picture.cid,
						`data:${picture.mimeType};base64,${Buffer.from(file.data).toString('base64')}`,
					);
			}),
		);
		return toInboxThread(thread, inline);
	}

	async getAttachment(
		credentials: MailboxCredentials,
		messageId: string,
		attachmentId: string,
	): Promise<{ data: Uint8Array } | null> {
		const body = await this.authorised(
			credentials,
			'GET',
			`/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
			{ missing: true },
		);
		if (body === null) return null;
		return { data: new Uint8Array(Buffer.from(Attachment.parse(body).data, 'base64url')) };
	}

	async send(credentials: MailboxCredentials, mail: OutgoingMail): Promise<{ id: string; threadId: string }> {
		const raw = toRaw(buildOutgoing(mail, new Date(this.now())));
		return SentMessage.parse(
			await this.authorised(credentials, 'POST', '/messages/send', {
				json: { raw, ...(mail.threadId ? { threadId: mail.threadId } : {}) },
			}),
		);
	}

	async modifyThread(
		credentials: MailboxCredentials,
		threadId: string,
		change: { add: readonly string[]; remove: readonly string[] },
	): Promise<void> {
		await this.authorised(credentials, 'POST', `/threads/${encodeURIComponent(threadId)}/modify`, {
			json: { addLabelIds: change.add, removeLabelIds: change.remove },
		});
	}

	async trashThread(credentials: MailboxCredentials, threadId: string, restore: boolean): Promise<void> {
		await this.authorised(
			credentials,
			'POST',
			`/threads/${encodeURIComponent(threadId)}/${restore ? 'untrash' : 'trash'}`,
		);
	}

	async importMessage(credentials: MailboxCredentials, mail: ImportedMail): Promise<{ id: string }> {
		const raw = toRaw(buildImport(mail, new Date(this.now())));
		const body = await this.authorised(credentials, 'POST', '/messages/import?neverMarkSpam=true', {
			json: { raw, labelIds: ['INBOX', 'UNREAD'] },
		});
		return { id: z.object({ id: z.string() }).parse(body).id };
	}

	async unreadCount(credentials: MailboxCredentials): Promise<number> {
		return Label.parse(await this.authorised(credentials, 'GET', '/labels/INBOX')).threadsUnread;
	}

	async listSendAs(credentials: MailboxCredentials): Promise<MailboxSendAs[]> {
		const list = SendAsList.parse(await this.authorised(credentials, 'GET', '/settings/sendAs'));
		// An alias still waiting for its verification email cannot send yet.
		return list.sendAs
			.filter((entry) => entry.isPrimary || entry.verificationStatus === 'accepted')
			.map((entry) => ({
				address: entry.sendAsEmail.toLowerCase(),
				displayName: entry.displayName,
				signature: entry.signature,
				isPrimary: entry.isPrimary,
			}));
	}

	async listFilters(credentials: MailboxCredentials): Promise<MailboxFilter[]> {
		const list = FilterList.parse(await this.authorised(credentials, 'GET', '/settings/filters'));
		return list.filter.map(toFilter);
	}

	async createFilter(credentials: MailboxCredentials, filter: MailboxFilterWrite): Promise<MailboxFilter> {
		const criteria = Object.fromEntries(
			Object.entries(filter.criteria).filter(
				([, value]) => value !== undefined && value !== '' && value !== false,
			),
		);
		const body = await this.authorised(credentials, 'POST', '/settings/filters', {
			json: { criteria, action: { addLabelIds: filter.addLabelIds, removeLabelIds: filter.removeLabelIds } },
		});
		return toFilter(GmailFilter.parse(body));
	}

	async deleteFilter(credentials: MailboxCredentials, filterId: string): Promise<boolean> {
		const body = await this.authorised(credentials, 'DELETE', `/settings/filters/${encodeURIComponent(filterId)}`, {
			missing: true,
		});
		return body !== null;
	}

	async getVacation(credentials: MailboxCredentials): Promise<MailboxVacation> {
		return toVacation(GmailVacation.parse(await this.authorised(credentials, 'GET', '/settings/vacation')));
	}

	async updateVacation(credentials: MailboxCredentials, vacation: MailboxVacation): Promise<MailboxVacation> {
		const body = await this.authorised(credentials, 'PUT', '/settings/vacation', {
			json: {
				enableAutoReply: vacation.enabled,
				responseSubject: vacation.subject,
				responseBodyPlainText: vacation.message,
				restrictToContacts: vacation.contactsOnly,
				restrictToDomain: vacation.domainOnly,
				...(vacation.startTime ? { startTime: String(Date.parse(vacation.startTime)) } : {}),
				...(vacation.endTime ? { endTime: String(Date.parse(vacation.endTime)) } : {}),
			},
		});
		return toVacation(GmailVacation.parse(body));
	}

	async updateSignature(credentials: MailboxCredentials, address: string, html: string): Promise<void> {
		await this.authorised(credentials, 'PATCH', `/settings/sendAs/${encodeURIComponent(address)}`, {
			json: { signature: cleanComposedHtml(html) },
		});
	}

	/** An access token for the mailbox, from memory or from its refresh token; `stale` is one Google just refused. */
	private async accessToken(credentials: MailboxCredentials, stale?: string): Promise<string> {
		const { token } = await this.signIns.get(credentials.refreshToken, () => this.refreshed(credentials), {
			marginMs: EARLY_MS,
			...(stale === undefined ? {} : { stale }),
		});
		return token;
	}

	private async refreshed(credentials: MailboxCredentials): Promise<KeptSession> {
		const response = await this.fetchImpl(TOKEN, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				refresh_token: credentials.refreshToken,
				client_id: this.config.clientId,
				client_secret: this.config.clientSecret,
				grant_type: 'refresh_token',
			}),
			// Every call of the mailbox waits for this one sign-in, so it never waits long.
			signal: AbortSignal.timeout(SIGN_IN_TIMEOUT_MS),
		});
		// `invalid_grant`: the mailbox's owner or an admin withdrew access, or the password changed.
		if (response.status === 400 || response.status === 401) throw new MailboxAccessRevoked(credentials.address);
		if (!response.ok) throw new GmailApiError('Google token refresh failed', response.status);
		const token = TokenResponse.parse(await response.json());
		return { token: token.access_token, expiresAt: this.now() + token.expires_in * 1000 };
	}

	/** A Gmail call as the mailbox; a 401 drops the kept token and is retried once. */
	private async authorised(
		credentials: MailboxCredentials,
		method: Method,
		path: string,
		options: { json?: unknown; missing?: boolean } = {},
	): Promise<unknown> {
		const token = await this.accessToken(credentials);
		const first = await this.call(token, method, path, options, credentials.address);
		if (first !== UNAUTHORISED) return first;
		const fresh = await this.accessToken(credentials, token);
		const second = await this.call(fresh, method, path, options, credentials.address);
		if (second === UNAUTHORISED) throw new MailboxAccessRevoked(credentials.address);
		return second;
	}

	/**
	 * Waits until the mailbox's shared second has room for one more call, at most `MAX_PACE_WAIT_MS`, then goes ahead.
	 * Without a shared pace (or for the sign-in's own profile read, before the mailbox is known) it never waits.
	 */
	private async paced(mailbox: string | null): Promise<void> {
		const pace = this.config.pace;
		if (!pace || !mailbox) return;
		for (let waited = 0; waited < MAX_PACE_WAIT_MS;) {
			const turn = await pace(`gmail:${mailbox.toLowerCase()}`, GMAIL_CALLS_PER_SECOND, 1_000);
			if (turn.allowed) return;
			const wait = Math.max(turn.retryAfterMs, 1);
			await this.sleep(wait);
			waited += wait;
		}
	}

	/**
	 * One Gmail call, at most eight at a time in this process and within the mailbox's shared pace. "Too many
	 * requests" (429, or 403 with a rate-limit reason) waits and tries again twice before giving up.
	 */
	private async call(
		accessToken: string,
		method: Method,
		path: string,
		options: { json?: unknown; missing?: boolean } = {},
		mailbox: string | null = null,
	): Promise<unknown> {
		let response: Response;
		for (let attempt = 0; ; attempt++) {
			await this.paced(mailbox);
			response = await this.limiter.run(() =>
				this.fetchImpl(`${API}${path}`, {
					method,
					headers: {
						Authorization: `Bearer ${accessToken}`,
						...(options.json === undefined ? {} : { 'Content-Type': 'application/json' }),
					},
					...(options.json === undefined ? {} : { body: JSON.stringify(options.json) }),
				}),
			);
			const wait = RETRY_WAITS_MS[attempt];
			if (wait === undefined || !(await tooFast(response))) break;
			await this.sleep(wait);
		}
		if (response.status === 401) return UNAUTHORISED;
		if (response.status === 404 && options.missing) return null;
		if (!response.ok) throw new GmailApiError(`Gmail ${method} failed`, response.status);
		const text = await response.text();
		return text ? JSON.parse(text) : {};
	}

	private async form(url: string, fields: Record<string, string>): Promise<unknown> {
		const response = await this.fetchImpl(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams(fields),
		});
		if (!response.ok) throw new GmailApiError('Google sign-in failed', response.status);
		return response.json();
	}

	/**
	 * Google answers 400 for a token that is already invalid: the outcome wanted either way. Any
	 * other answer (or no answer) means Google may still trust the grant, so it throws and the
	 * caller records that the withdrawal needs trying again.
	 */
	private async revokeToken(token: string): Promise<void> {
		const response = await this.fetchImpl(REVOKE, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ token }),
		});
		if (!response.ok && response.status !== 400) {
			throw new GmailApiError('Google did not confirm the withdrawal', response.status);
		}
	}
}

const UNAUTHORISED = Symbol('unauthorised');

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const DraftBody = z.object({
	id: z.string(),
	message: z.object({ id: z.string(), threadId: z.string().optional() }).passthrough(),
});
const DraftList = z.object({
	drafts: z.array(z.object({ id: z.string() })).optional(),
	nextPageToken: z.string().optional(),
});
const MessageList = z.object({
	messages: z.array(z.object({ id: z.string(), threadId: z.string() })).optional(),
});
const toRef = (body: unknown): DraftRef => {
	const draft = DraftBody.parse(body);
	return { draftId: draft.id, version: draft.message.id, threadId: draft.message.threadId ?? null };
};

/** List parameters for a folder, or a label or category instead of it, with Gmail search words. */
function placeParams(
	place: { folder: InboxFolder; label?: string; query?: string },
	pageSize: number,
): URLSearchParams {
	const params = new URLSearchParams({ maxResults: String(pageSize) });
	const label = place.label ?? FOLDER_LABELS[place.folder];
	if (label) params.set('labelIds', label);
	if (place.query) params.set('q', indiaSearchDays(place.query));
	if (!place.label && (place.folder === 'spam' || place.folder === 'trash')) params.set('includeSpamTrash', 'true');
	return params;
}

function toInboxLabel(label: z.infer<typeof Label>): InboxLabel {
	return {
		id: label.id,
		name: label.name,
		kind: label.type === 'user' ? 'label' : 'category',
		threadsUnread: label.threadsUnread,
		threadsTotal: label.threadsTotal,
	};
}

/** Gmail's "slow down": 429, or 403 whose reason is a rate limit (not a refused permission). */
async function tooFast(response: Response): Promise<boolean> {
	if (response.status === 429) return true;
	if (response.status !== 403) return false;
	const body = await response.clone().text();
	return /rateLimitExceeded|userRateLimitExceeded/.test(body);
}
