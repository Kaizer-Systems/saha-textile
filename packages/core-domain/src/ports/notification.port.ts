import type {
	DeliveryReport,
	DeliveryReportChannel,
	MessageOutboxStatus,
	NotificationCategory,
	NotificationChannel,
} from '@saha-textile/contracts';

/** One row of a list variable, such as an order email's items (`{{#each items}}`). */
export type NotificationListRow = Readonly<Record<string, string | number>>;

/**
 * A template variable. Lists and yes/no flags are for email templates (Handlebars `{{#each}}` and
 * `{{#if}}`); SMS templates take text and numbers only, and an adapter drops anything else.
 */
export type NotificationVariable = string | number | boolean | ReadonlyArray<NotificationListRow>;

/**
 * A file sent with an email, such as a tax invoice PDF. The bytes go with the send itself, as the file (never a public
 * link: owner rule for invoices). Nothing stores or logs them, nor their names.
 */
export interface NotificationAttachment {
	/** The name the recipient sees, such as `INV-25-26-000123.pdf`. */
	fileName: string;
	/** MIME type, such as `application/pdf`. */
	contentType: string;
	bytes: Uint8Array;
}

/**
 * One outbound message request.
 *
 * The destination is the RAW address/number because the adapter has to hand it to the
 * provider — but only its hash is ever persisted or logged (owner lock). `templateKey`
 * rather than a body: SMS/WhatsApp bodies live with the provider under DLT/WhatsApp
 * approval, and we store the approved ids.
 */
export interface NotificationMessage {
	channel: NotificationChannel;
	category: NotificationCategory;
	templateKey: string;
	/** Email address or E.164 phone number. Never logged, never persisted raw. */
	destination: string;
	/** Template variables; must not carry secrets, tokens, or full card data. */
	variables?: Record<string, NotificationVariable>;
	/** Recipient, when the message belongs to a known account. */
	userId?: string;
	/** Caller-supplied key making a retry safe (OTP resend, order-confirmation replay). */
	idempotencyKey?: string;
	/**
	 * Files for an email, sent as the files themselves. Email only: a provider adapter refuses (`failed`) a message on
	 * another channel that carries any, and files its provider cannot carry (too many, too large, no name or type).
	 * Adapters that send nothing (console, sandbox) ignore them.
	 */
	attachments?: ReadonlyArray<NotificationAttachment>;
}

/**
 * Outcome of a send attempt. A suppressed send is a SUCCESSFUL, expected outcome — not
 * an error — so kill-switches and consent checks never surface as failures to a caller.
 */
export interface NotificationResult {
	status: MessageOutboxStatus;
	/** Provider message id when it was actually dispatched. */
	providerMessageId: string | null;
	/** Outbox row recording this attempt. */
	outboxEntryId: string;
	/**
	 * Set with `failed` when the provider was asked: it refused the message, or gave no answer, so the message may have
	 * cost something and may even arrive. A `failed` without it never left this server.
	 */
	providerAsked?: true;
}

/**
 * Customer-messaging boundary (`NotificationPort`).
 *
 * MSG91 is the primary provider for email, SMS, and WhatsApp; Resend/SES/SMTP may exist
 * only as optional EMAIL fallback adapters, never primary. Swapping a provider is an
 * adapter plus DI change — nothing above this interface moves.
 *
 * Behavior every implementation must honour (owner locks):
 *   - a disabled (channel × category) short-circuits BEFORE any provider call and
 *     returns `suppressed_channel_disabled`;
 *   - marketing sends require consent and an approved template, else
 *     `suppressed_no_consent`;
 *   - an SMS to a number of a country we don't offer returns `suppressed_country_not_offered` before any provider call;
 *   - a reached plan limit returns `suppressed_plan_limit` rather than spending, except for a security message
 *     (contracts `CommunicationUse.purpose`): it is counted but never held by a limit, nor by a channel the limit
 *     turned off; only a person switching the channel or the message off stops it;
 *   - every attempt writes an outbox row with a hashed destination;
 *   - OTP codes are never logged, and neither are attachments.
 *
 * OTP generation/verification is NOT here: Saha Textile generates, stores, and verifies
 * its own OTPs (no provider OTP widget). This port only delivers the message.
 */
export interface NotificationPort {
	send(message: NotificationMessage): Promise<NotificationResult>;
	/** Whether a (channel × category) is currently enabled — for pre-flight admin checks. */
	isChannelEnabled(channel: NotificationChannel, category: NotificationCategory): Promise<boolean>;
}

/** A kind of message: what decides whether it may go at all, apart from who it is for and what it carries. */
export type NotificationKind = Pick<NotificationMessage, 'channel' | 'category' | 'templateKey'>;

/**
 * Why messages of one kind cannot go now, whoever they are for. The first three are the answers `send` records for
 * them: the channel's kill switch for the category, the message switched off on the channel in Settings ›
 * Communications, the period's plan used up. `template_disabled`: the message's template on the channel is set to
 * disabled in Settings › Notifications. `no_provider`: this server has no provider to send with.
 */
export type NotificationStop =
	| Extract<MessageOutboxStatus, 'suppressed_channel_disabled' | 'suppressed_use_disabled' | 'suppressed_plan_limit'>
	| 'template_disabled'
	| 'no_provider';

/**
 * Whether a kind of message may go right now, for a job that sends many and should try none while they are off
 * (back-in-stock alerts, owner 23 Dec 2026). Each adapter answers by the same checks its `send` makes before reaching
 * the provider, in the same order, but only reads: nothing is recorded or counted. What depends on the one message
 * (marketing consent, files) stays with `send`.
 */
export interface NotificationSendCheck {
	/** Null when a message of this kind would be tried now; otherwise why not. */
	stoppedNow(kind: NotificationKind): Promise<NotificationStop | null>;
}

/**
 * Whether a kind of message can reach the provider at all, for a page that is about to promise one (a sign-in code, a
 * reset link): nothing stops it (`stoppedNow`) and its template has an id on the channel. It is asked before anything
 * is looked up about the person, so the answer is the same for an address with an account and one without.
 */
export interface NotificationReadiness {
	canGo(kind: NotificationKind): Promise<boolean>;
}

/**
 * Reads the body of a delivery-report call into the shop's own reports (`DeliveryReport`). Each provider's adapter
 * has one for the shape its provider sends; the route tries the readers it is given in order.
 */
export interface DeliveryReportReader {
	/**
	 * The reports the body holds for messages on `channel`, or null when the body is not in this reader's shape. A
	 * report that says nothing final yet (sent on, opened, queued) is left out, so a call can hold none.
	 */
	read(channel: DeliveryReportChannel, body: unknown): DeliveryReport[] | null;
}
