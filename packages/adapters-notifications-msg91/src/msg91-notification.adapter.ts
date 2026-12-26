import { createHash, randomUUID } from 'node:crypto';

import type {
	MessageOutboxStatus,
	NotificationCategory,
	NotificationChannel,
	NotificationChannelSettings,
	NotificationTemplate,
} from '@saha-textile/contracts';
import { COMMUNICATION_USES } from '@saha-textile/contracts';
import {
	isSecurityTemplate,
	offerAllowedTo,
	templateProviderId,
	SMS_COUNTRY_NOT_OFFERED,
	smsCountryNotOffered,
	type CommunicationSendGate,
	type MarketingConsentRepository,
	type MessageOutboxRepository,
	type MobileCountryCheck,
	type NotificationKind,
	type NotificationMessage,
	type NotificationPort,
	type NotificationReadiness,
	type NotificationResult,
	type NotificationSendCheck,
	type NotificationStop,
	type NotificationSettingsRepository,
	type NotificationTemplateRepository,
	type SmsSendWindow,
} from '@saha-textile/core-domain';

import { attachmentProblem } from './attachments.js';
import { Msg91HttpClient } from './client.js';
import { CHANNEL_TOOL, dispatchMsg91Tool } from './tools/registry.js';
import type { Msg91AdapterConfig, Msg91Fetch } from './types.js';

/**
 * How long one API copy holds a send under its idempotency key (`claimSend`, database clock) before another copy may
 * take it over: well past MSG91's 15 s answer limit, short enough that a copy which stopped mid-send holds nobody up.
 */
export const MSG91_SEND_CLAIM_MS = 60_000;

export interface Msg91NotificationAdapterDeps {
	config: Msg91AdapterConfig;
	settings: NotificationSettingsRepository;
	templates: NotificationTemplateRepository;
	outbox: MessageOutboxRepository;
	/**
	 * The marketing consent records (consent brief, approved 23 Dec 2026): an offer goes only when the person's own switch
	 * for its channel is on for exactly this address. The cookie box is never read for messages.
	 */
	offers: Pick<MarketingConsentRepository, 'findByCustomer' | 'findByGuestEmail'>;
	/** Settings › Communications: a message switched off on a channel is not sent. */
	gate?: Pick<CommunicationSendGate, 'allows'>;
	/**
	 * Each number's offer SMS sending window (owner, 24 Dec 2026): the hours of its country, in all its zones. Without
	 * it no marketing SMS goes (fail closed).
	 */
	smsWindow?: Pick<SmsSendWindow, 'openFor'>;
	/** Settings › Countries we don't offer (owner, 24 Dec 2026): no SMS goes to a number of a listed country. */
	countries?: MobileCountryCheck;
	fetchImpl?: Msg91Fetch;
	now?: () => Date;
	idFactory?: () => string;
}

/**
 * MSG91 implementation of `NotificationPort`.
 *
 * Kill-switches / plan limits / marketing consent / outbox live here so auth/CRM
 * callers stay provider-agnostic. Authkey is constructor-only (API env).
 */
export class Msg91NotificationAdapter implements NotificationPort, NotificationSendCheck, NotificationReadiness {
	private readonly client: Msg91HttpClient;
	private readonly config: Msg91AdapterConfig;
	private readonly settings: NotificationSettingsRepository;
	private readonly templates: NotificationTemplateRepository;
	private readonly outbox: MessageOutboxRepository;
	private readonly offers: Pick<MarketingConsentRepository, 'findByCustomer' | 'findByGuestEmail'>;
	private readonly gate: Pick<CommunicationSendGate, 'allows'> | null;
	private readonly smsWindow: Pick<SmsSendWindow, 'openFor'> | null;
	private readonly countries: MobileCountryCheck | null;
	private readonly now: () => Date;
	private readonly idFactory: () => string;

	constructor(deps: Msg91NotificationAdapterDeps) {
		this.config = deps.config;
		this.settings = deps.settings;
		this.templates = deps.templates;
		this.outbox = deps.outbox;
		this.offers = deps.offers;
		this.gate = deps.gate ?? null;
		this.smsWindow = deps.smsWindow ?? null;
		this.countries = deps.countries ?? null;
		this.now = deps.now ?? (() => new Date());
		this.idFactory = deps.idFactory ?? (() => `outbox_${randomUUID()}`);
		this.client = new Msg91HttpClient({
			authKey: deps.config.authKey,
			fetchImpl: deps.fetchImpl,
		});
	}

	async isChannelEnabled(channel: NotificationChannel, category: NotificationCategory): Promise<boolean> {
		const settings = await this.settings.findSettings(channel, category);
		// Missing row = enabled (bootstrap before admin seeds kill-switches).
		return settings?.enabled !== false;
	}

	/**
	 * Whether a kind of message would be tried now, by the checks `send` makes before MSG91 and in its order, reading
	 * only: the two switches, a place left in the period's plan (what `reserveUsage` would take; a security message
	 * needs none), the template set to disabled. Consent and files depend on the one message, so `send` keeps them. A missing template or ID is a fault
	 * `send` records as failed, not a switch, so it is not a stop.
	 */
	async stoppedNow(kind: NotificationKind): Promise<NotificationStop | null> {
		const off = await this.switchedOff(kind);
		if (off) return off;
		const held =
			!isSecurityTemplate(kind.templateKey, COMMUNICATION_USES) &&
			!planHasRoom(await this.settings.findSettings(kind.channel, kind.category));
		if (held) return 'suppressed_plan_limit';
		const template = await this.templates.findByKey(kind.templateKey, kind.channel);
		return template && templateDisabled(template) ? 'template_disabled' : null;
	}

	/** Whether a message of this kind would reach MSG91: not stopped, and its template has an MSG91 id on the channel. */
	async canGo(kind: NotificationKind): Promise<boolean> {
		if (await this.stoppedNow(kind)) return false;
		const template = await this.templates.findByKey(kind.templateKey, kind.channel);
		return !!template && template.channel === kind.channel && !!templateProviderId(template);
	}

	/**
	 * The channel's kill switch for the category wins; then the message's own switch on Settings › Communications. A
	 * channel its limit turned off still carries security messages: only a person's switch stops them.
	 */
	private async switchedOff(
		kind: NotificationKind,
	): Promise<'suppressed_channel_disabled' | 'suppressed_use_disabled' | null> {
		const settings = await this.settings.findSettings(kind.channel, kind.category);
		const passesLimit = !!settings?.stoppedAtLimitAt && isSecurityTemplate(kind.templateKey, COMMUNICATION_USES);
		// A missing row is an open channel (before the admin's rows are seeded).
		if (settings?.enabled === false && !passesLimit) return 'suppressed_channel_disabled';
		if (this.gate && !(await this.gate.allows(kind.templateKey, kind.channel))) return 'suppressed_use_disabled';
		return null;
	}

	async send(message: NotificationMessage): Promise<NotificationResult> {
		const nowIso = this.now().toISOString();
		const entry = {
			id: this.idFactory(),
			channel: message.channel,
			category: message.category,
			templateKey: message.templateKey,
			destinationHash: hashDestination(message.destination),
			userId: message.userId ?? null,
			status: 'queued',
			providerMessageId: null,
			errorMessage: null,
			attempts: 1,
			createdAt: nowIso,
			sentAt: null,
		} as const;

		// The outbox row is the claim (copy safety): two API copies sending under one key reach MSG91 once. The other
		// gets the row's result, `queued` while the first is still sending; a failed send is tried again.
		let outboxEntryId = entry.id;
		if (message.idempotencyKey) {
			const claim = await this.outbox.claimSend(entry, message.idempotencyKey, MSG91_SEND_CLAIM_MS);
			if ('existing' in claim) {
				const { status, providerMessageId, id } = claim.existing;
				return { status, providerMessageId, outboxEntryId: id };
			}
			outboxEntryId = claim.claimed.id;
		} else {
			await this.outbox.append({ ...entry, idempotencyKey: null } as Parameters<
				MessageOutboxRepository['append']
			>[0]);
		}

		// A message whose files cannot go (not email, too many, too large) is the caller's mistake: it fails before any
		// switch or plan is consulted, so it is never mistaken for a suppressed send.
		const problem = attachmentProblem(message.channel, message.attachments ?? []);
		if (problem) {
			return this.finish(outboxEntryId, 'failed', null, problem);
		}

		const off = await this.switchedOff(message);
		if (off) {
			return this.finish(outboxEntryId, off, null, null);
		}
		if (await smsCountryNotOffered(message, this.countries)) {
			return this.finish(outboxEntryId, 'suppressed_country_not_offered', null, SMS_COUNTRY_NOT_OFFERED);
		}

		// The plan's place is taken before sending, in one atomic write, so parallel sends never pass the limit. Only a
		// message MSG91 took keeps it: anything else gives it back, so refusals are never counted. A security message is
		// counted the same way and goes whatever the limit says: a sign-in code never waits for next month's plan.
		const usage = { channel: message.channel, category: message.category, by: 1 };
		if (isSecurityTemplate(message.templateKey, COMMUNICATION_USES)) {
			await this.settings.incrementUsage(usage);
		} else if (!(await this.settings.reserveUsage(usage))) {
			return this.finish(outboxEntryId, 'suppressed_plan_limit', null, null);
		}
		let result: NotificationResult | null = null;
		try {
			result = await this.deliver(message, outboxEntryId, nowIso);
			return result;
		} finally {
			if (result?.status !== 'sent') await this.settings.releaseUsage(usage);
		}
	}

	/** Consent, the template, then MSG91 itself, once the send holds its place in the plan. */
	private async deliver(
		message: NotificationMessage,
		outboxEntryId: string,
		nowIso: string,
	): Promise<NotificationResult> {
		if (message.category === 'marketing') {
			const allowed = await this.hasMarketingConsent(message);
			if (!allowed) {
				return this.finish(outboxEntryId, 'suppressed_no_consent', null, null);
			}
			// Promotional SMS only inside the window of the number's country (dated rule data, all its zones, read at the
			// moment of sending); no window to read: none goes.
			if (message.channel === 'sms' && !(await this.smsWindow?.openFor(message.destination, this.now()))) {
				return this.finish(outboxEntryId, 'suppressed_no_consent', null, 'Outside promotional SMS hours');
			}
		}

		// One row per message and channel (templates brief question f): the message goes from its row for this channel,
		// so a message with an SMS row and an email row sends on each.
		const template = await this.templates.findByKey(message.templateKey, message.channel);
		if (!template || template.channel !== message.channel) {
			return this.finish(outboxEntryId, 'failed', null, 'Notification template missing or channel mismatch');
		}
		if (message.category === 'marketing' && template.status !== 'approved') {
			return this.finish(outboxEntryId, 'suppressed_no_consent', null, 'Marketing template is not approved');
		}
		if (templateDisabled(template)) {
			return this.finish(outboxEntryId, 'failed', null, 'Notification template is disabled');
		}

		const providerTemplateId = templateProviderId(template);
		if (!providerTemplateId) {
			return this.finish(
				outboxEntryId,
				'failed',
				null,
				`Provider template id missing for ${message.channel}/${message.templateKey}`,
			);
		}

		const toolResult = await dispatchMsg91Tool(this.client, this.config, {
			tool: CHANNEL_TOOL[message.channel],
			templateKey: message.templateKey,
			providerTemplateId,
			destination: message.destination,
			variables: message.variables ?? {},
			attachments: message.attachments,
		});

		if (!toolResult.ok) {
			const failed = await this.finish(
				outboxEntryId,
				'failed',
				toolResult.providerMessageId,
				toolResult.errorMessage,
			);
			return { ...failed, providerAsked: true };
		}

		return this.finish(outboxEntryId, 'sent', toolResult.providerMessageId, null, nowIso);
	}

	/**
	 * The person's own switch for this channel, on for exactly this address: a customer's record by their id, a guest's
	 * by the email. WhatsApp has no offer switch, so a marketing WhatsApp message never goes.
	 */
	private async hasMarketingConsent(message: NotificationMessage): Promise<boolean> {
		if (message.channel === 'whatsapp') return false;
		const record = message.userId
			? await this.offers.findByCustomer(message.userId)
			: await this.offers.findByGuestEmail(message.destination);
		return offerAllowedTo(record, message.channel, message.destination);
	}

	private async finish(
		outboxEntryId: string,
		status: MessageOutboxStatus,
		providerMessageId: string | null,
		errorMessage: string | null,
		sentAt: string | null = null,
	): Promise<NotificationResult> {
		await this.outbox.updateStatus({
			entryId: outboxEntryId,
			status,
			providerMessageId,
			errorMessage,
			sentAt,
		});
		return { status, providerMessageId, outboxEntryId };
	}
}

/**
 * Whether the period's plan has a place for one more send: the rule `reserveUsage` applies in one atomic write, for a
 * check that only reads. No settings row, or no limit: a place.
 */
function planHasRoom(settings: Pick<NotificationChannelSettings, 'planLimit' | 'usedThisPeriod'> | null): boolean {
	return !settings || settings.planLimit === null || settings.usedThisPeriod + 1 <= settings.planLimit;
}

/** A template stopped in Settings › Notifications: `send` fails it, and `stoppedNow` says so before trying. */
function templateDisabled(template: NotificationTemplate): boolean {
	return template.status === 'disabled';
}

function hashDestination(destination: string): string {
	return createHash('sha256').update(destination).digest('hex');
}
