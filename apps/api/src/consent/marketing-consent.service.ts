import { randomUUID } from 'node:crypto';

import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	type AccountOffersResponse,
	type AccountOffersUpdateRequest,
	type AdminCustomerOffersQuery,
	type AdminCustomerOffersResponse,
	type AdminOffersStopRequest,
	type ConsentLocale,
	type ConsentWording,
	type ConsentWordingKey,
	type Customer,
	type MarketingConsent,
	type OfferChannel,
	type OffersLinkStatus,
	type OffersRestoreResult,
	type OffersStopRequest,
	type OffersStopResult,
	type OfferSource,
	type TermsSource,
	type TermsVersions,
	consentWording,
} from '@saha-textile/contracts';
import {
	ConsentRecordTakenError,
	RepeatedConsentRequestError,
	applyOfferChange,
	emptyOfferRecord,
	joinGuestToAccount,
	maskEmail,
	maskPhone,
	offerDestination,
	offersOn,
	type CustomerRepository,
	type LegalPageRepository,
	type MarketingConsentRepository,
	type OfferChange,
	type OfferChangeResult,
	type TermsAcceptanceRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { domainRefusal } from '../auth/domain-refusal';
import { TokenHasher } from '../auth/token-hasher';
import { codedRefusal } from '../common/coded-refusal';
import { shopLink } from '../common/shop-link';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import {
	CUSTOMER_REPOSITORY,
	LEGAL_PAGE_REPOSITORY,
	MARKETING_CONSENT_REPOSITORY,
	TERMS_ACCEPTANCE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { OfferLinks, type StopLink } from './offer-links';

/** Who asked, as far as the proof needs: hashed IP and browser, the page's language, the client's request key. */
export interface ConsentRequestMeta {
	ip?: string | null;
	userAgent?: string | null;
	locale: ConsentLocale;
	requestKey?: string | null;
}

/** One person an offer may go to, and where. */
export interface OfferRecipient {
	record: MarketingConsent;
	destination: string;
	/** The account, or null for a newsletter guest. */
	customer: Customer | null;
}

/**
 * A yes was given for an address the account does not have any more: it was changed since the person saw it, or at that
 * very moment. Nothing is saved, and the new address's switch stays as it is.
 */
export class OfferAddressChangedError extends Error {
	constructor() {
		super('The account has another address by now');
		this.name = 'OfferAddressChangedError';
	}
}

const PAGE = 200;
const other = (channel: OfferChannel): OfferChannel => (channel === 'email' ? 'sms' : 'email');
const linkSource = (channel: OfferChannel): OfferSource => (channel === 'email' ? 'email_link' : 'sms_link');

/**
 * Marketing consent (consent brief, all 13 cards approved by the owner on 23 Dec 2026): the one place that reads and
 * writes the consent records. Every write puts the record and its history row in one transaction; a request key makes
 * a double tap or a retry write once (unique index), and two first writes for one person end with one record.
 *
 * Copied values and how they follow their source: the switches' state, since and eventId copy their newest history row
 * in the same transaction; a switch's address copies the customer's email or mobile, changed in the same transaction as
 * a contact change; the words and addresses on a history row, and the page versions on a terms row, are kept as issued
 * on purpose (they are the proof). Nothing else copies the record: senders and coupons read it live.
 */
@Injectable()
export class MarketingConsentService {
	private readonly tokens: TokenHasher;

	constructor(
		@Inject(MARKETING_CONSENT_REPOSITORY) private readonly records: MarketingConsentRepository,
		@Inject(TERMS_ACCEPTANCE_REPOSITORY) private readonly terms: TermsAcceptanceRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		@Inject(LEGAL_PAGE_REPOSITORY) private readonly legal: LegalPageRepository,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		readonly links: OfferLinks,
	) {
		this.tokens = new TokenHasher(config);
	}

	/* ------------------------------------------------------------------------------------------ */
	/* Words, hashes and the one write path                                                       */
	/* ------------------------------------------------------------------------------------------ */

	/** The words of a key in a language, the version shown when named; unknown words are refused. */
	wording(key: ConsentWordingKey, locale: ConsentLocale, date?: string | null): ConsentWording {
		const found = consentWording(key, locale, date);
		if (!found) throw domainRefusal('consent_wording_unknown', 'Those words are not ours');
		return found;
	}

	/** Hashes only, never the raw value, keyed by the server's token key. */
	private hashOf(kind: 'ip' | 'ua', value: string | null | undefined): string | null {
		return value ? this.tokens.hash(`consent-${kind}\n${value}`) : null;
	}

	private proof(meta: ConsentRequestMeta, scope: string) {
		return {
			ipHash: this.hashOf('ip', meta.ip),
			userAgentHash: this.hashOf('ua', meta.userAgent),
			requestKey: meta.requestKey ? `${scope}:${meta.requestKey}` : null,
		};
	}

	/**
	 * Reads the record, asks what changes and writes the record with its row, in one transaction. A first write that
	 * loses the race for the person's record is applied once more to the record that won; a repeated request key means
	 * the request was already saved, so nothing more is written (null). `also` is written in the same transaction. A yes
	 * for an address the account does not have any more writes nothing either (`OfferAddressChangedError`).
	 */
	private async write(
		load: () => Promise<MarketingConsent | null>,
		create: (() => MarketingConsent) | null,
		changeOf: (record: MarketingConsent) => OfferChange | null,
		also?: (record: MarketingConsent, context: TransactionContext) => Promise<void>,
	): Promise<OfferChangeResult | null> {
		const attempt = () =>
			this.transactions.withTransaction(async (context) => {
				const found = await load();
				const record = found ?? create?.() ?? null;
				if (!record) return null;
				const change = await this.forAddressesHeld(record, changeOf(record), context);
				if (!change) return null;
				const result = applyOfferChange(record, change, {
					eventId: `mce_${randomUUID()}`,
					now: new Date().toISOString(),
				});
				if (!result) return null;
				await this.records.save(result.record, result.event, !found);
				await also?.(result.record, context);
				return result;
			});
		try {
			try {
				return await attempt();
			} catch (error) {
				if (error instanceof ConsentRecordTakenError) return await attempt();
				throw error;
			}
		} catch (error) {
			if (error instanceof RepeatedConsentRequestError) return null;
			throw error;
		}
	}

	/**
	 * A yes belongs to the address it was given for. The account is held for the step, so its email or mobile changing in
	 * the same moment meets it, and whichever comes second sees the other: the change turns the switch off, or the yes
	 * finds another address here. Turning off needs no address, and a guest's never changes.
	 */
	private async forAddressesHeld(
		record: MarketingConsent,
		change: OfferChange | null,
		context: TransactionContext,
	): Promise<OfferChange | null> {
		if (change?.action !== 'on' || !change.channels.length || !record.customerId) return change;
		const account = await this.customers.hold(record.customerId, context);
		const channels = change.channels.filter(
			(channel) => account && MarketingConsentService.addressOf(account, channel) === change.addresses[channel],
		);
		if (!channels.length) throw new OfferAddressChangedError();
		return { ...change, channels };
	}

	/** What `write` saved, or `refusal` when the yes was for an address the account does not have any more. */
	static async orRefusal<T>(saved: Promise<T>, refusal: () => Error): Promise<T> {
		try {
			return await saved;
		} catch (error) {
			throw error instanceof OfferAddressChangedError ? refusal() : error;
		}
	}

	private newRecord(subject: { customerId: string } | { guestEmail: string }): () => MarketingConsent {
		return () => emptyOfferRecord(subject, `mc_${randomUUID()}`, new Date().toISOString());
	}

	private async customer(customerId: string): Promise<Customer> {
		const customer = await this.customers.findById(customerId);
		if (!customer || customer.status === 'deleted')
			throw new NotFoundException(codedRefusal('customer_not_found', 'Customer not found', 'customer'));
		return customer;
	}

	/** The email or mobile a channel goes to for a customer. */
	private static addressOf(customer: Customer, channel: OfferChannel): string | null {
		return (channel === 'email' ? customer.email : customer.phone) ?? null;
	}

	/** Change a customer's switches; their record is made on the first change. */
	private changeCustomer(customerId: string, changeOf: (record: MarketingConsent) => OfferChange | null) {
		return this.write(() => this.records.findByCustomer(customerId), this.newRecord({ customerId }), changeOf);
	}

	/* ------------------------------------------------------------------------------------------ */
	/* Account › Notifications                                                                    */
	/* ------------------------------------------------------------------------------------------ */

	async accountView(customerId: string): Promise<AccountOffersResponse> {
		const [customer, record] = await Promise.all([
			this.customer(customerId),
			this.records.findByCustomer(customerId),
		]);
		const view = async (channel: OfferChannel) => ({
			on: record?.[channel].state === 'on',
			address: MarketingConsentService.addressOf(customer, channel),
			since: record?.[channel].since ?? null,
			source: await this.setBy(record?.[channel].eventId),
		});
		const [email, sms] = await Promise.all([view('email'), view('sms')]);
		return { email, sms };
	}

	/** Where a switch was last set: the source of the history row it follows. */
	private async setBy(eventId: string | null | undefined): Promise<OfferSource | null> {
		const event = eventId ? await this.records.findEvent(eventId) : null;
		return event?.source ?? null;
	}

	/**
	 * One switch, saved at once, in that row's words. Turned on for the address the row showed: when the account has
	 * another by now, nothing is saved and the answer shows the switch for that one, as it stands.
	 */
	async setFromAccount(
		customerId: string,
		body: AccountOffersUpdateRequest,
		meta: ConsentRequestMeta,
	): Promise<AccountOffersResponse> {
		const customer = await this.customer(customerId);
		const address = MarketingConsentService.addressOf(customer, body.channel);
		if (body.on && !address) throw domainRefusal('offers_no_address', 'There is no address for these offers');
		const wording = this.wording(
			body.channel === 'email' ? 'account_email' : 'account_sms',
			meta.locale,
			body.wording?.date,
		);
		const seen = body.on && body.address !== undefined ? body.address : address;
		try {
			await this.changeCustomer(customerId, () => ({
				channels: [body.channel],
				action: body.on ? 'on' : 'off',
				source: 'account',
				addresses: { [body.channel]: seen },
				wording,
				...this.proof(meta, `account:${customerId}`),
			}));
		} catch (error) {
			if (!(error instanceof OfferAddressChangedError)) throw error;
		}
		return this.accountView(customerId);
	}

	/** Which offers a customer has on, read live (the coupon check at apply and at Pay). */
	async offersOf(customerId: string): Promise<{ email: boolean; sms: boolean }> {
		return offersOn(await this.records.findByCustomer(customerId));
	}

	/* ------------------------------------------------------------------------------------------ */
	/* Sign-up and activation: the terms row, the offers box, a newsletter guest joining          */
	/* ------------------------------------------------------------------------------------------ */

	/** The versions of the Terms and Privacy pages now. A missing page cannot be agreed to. */
	async currentTerms(): Promise<TermsVersions> {
		const [terms, privacy] = await Promise.all([
			this.legal.find('terms-conditions'),
			this.legal.find('privacy-policy'),
		]);
		if (!terms || !privacy) throw domainRefusal('terms_version_unknown', 'The terms are not published');
		return { terms: terms.version, privacy: privacy.version };
	}

	/** The versions the page showed, checked against the pages: none may be newer than the page now. */
	async termsShown(shown: TermsVersions | undefined): Promise<TermsVersions> {
		const current = await this.currentTerms();
		if (!shown) return current;
		if (shown.terms > current.terms || shown.privacy > current.privacy) {
			throw domainRefusal('terms_version_unknown', 'Those terms are not ours');
		}
		return shown;
	}

	/**
	 * Inside the transaction that creates or activates the account: the terms row, and the offers box. At sign-up a
	 * confirmed newsletter guest with the account's email joins the account (no separate subscriber list); the box,
	 * ticked, turns on email and SMS whatever the country of the mobile, in one history row in the box's words. The box
	 * never turns anything off.
	 */
	async afterAccountCreated(input: {
		customer: Pick<Customer, 'id' | 'email' | 'phone'>;
		source: TermsSource;
		terms: TermsVersions;
		offers: boolean;
		offersWording?: { date: string };
		meta: ConsentRequestMeta;
	}): Promise<void> {
		const { customer, source, meta } = input;
		const now = new Date().toISOString();
		const wording = input.offers ? this.wording('offers_box', meta.locale, input.offersWording?.date) : null;
		await this.terms.append({
			id: `ta_${randomUUID()}`,
			customerId: customer.id,
			at: now,
			termsVersion: input.terms.terms,
			privacyVersion: input.terms.privacy,
			source,
			ipHash: this.hashOf('ip', meta.ip),
			requestKey: `${source}:${customer.id}`,
		});

		let record: MarketingConsent | null = null;
		let isNew = false;
		if (source === 'signup' && customer.email) {
			const guest = await this.records.findByGuestEmail(customer.email);
			if (guest?.email.state === 'on') record = joinGuestToAccount(guest, customer.id, now);
		}
		if (!record) {
			if (!input.offers) return;
			record = emptyOfferRecord({ customerId: customer.id }, `mc_${randomUUID()}`, now);
			isNew = true;
		}
		const ticked = wording
			? applyOfferChange(
					record,
					{
						channels: ['email', 'sms'],
						action: 'on',
						source,
						addresses: { email: customer.email ?? null, sms: customer.phone ?? null },
						wording,
						ipHash: this.hashOf('ip', meta.ip),
						userAgentHash: this.hashOf('ua', meta.userAgent),
						requestKey: `${source}:${customer.id}`,
					},
					{ eventId: `mce_${randomUUID()}`, now },
				)
			: null;
		await this.records.save(ticked?.record ?? record, ticked?.event ?? null, isNew);
	}

	/* ------------------------------------------------------------------------------------------ */
	/* Contact change, closed or blocked accounts, staff stops                                    */
	/* ------------------------------------------------------------------------------------------ */

	/**
	 * Inside the contact change's transaction: the yes named the old address, so that channel's offers turn off, with a
	 * history row naming the new address. A switch already off has nothing to stop.
	 */
	async contactChanged(customerId: string, channel: OfferChannel, newAddress: string): Promise<void> {
		const record = await this.records.findByCustomer(customerId);
		if (record?.[channel].state !== 'on') return;
		const result = applyOfferChange(
			record,
			{ channels: [channel], action: 'off', source: 'contact_change', addresses: { [channel]: newAddress } },
			{ eventId: `mce_${randomUUID()}`, now: new Date().toISOString() },
		);
		/* The switch was on, so turning it off always changes it. */
		await this.records.save((result as OfferChangeResult).record, (result as OfferChangeResult).event, false);
	}

	/** Closing or blocking an account turns both off. */
	async accountClosed(customerId: string): Promise<void> {
		await this.changeCustomer(customerId, (record) => {
			const on = (['email', 'sms'] as const).filter((channel) => record[channel].state === 'on');
			return on.length
				? {
						channels: on,
						action: 'off',
						source: 'account_closed',
						addresses: { email: record.email.address, sms: record.sms.address },
					}
				: null;
		});
	}

	async adminView(customerId: string, query: AdminCustomerOffersQuery): Promise<AdminCustomerOffersResponse> {
		const customer = await this.customer(customerId);
		const record = await this.records.findByCustomer(customerId);
		const view = async (channel: OfferChannel) => {
			const sw = record?.[channel];
			return {
				state: sw?.state ?? 'off',
				address: sw?.address ?? MarketingConsentService.addressOf(customer, channel),
				since: sw?.since ?? null,
				source: await this.setBy(sw?.eventId),
			};
		};
		const history = record
			? await this.records.listEvents(record.id, { page: query.page, pageSize: query.pageSize })
			: { items: [], total: 0 };
		return { email: await view('email'), sms: await view('sms'), history: history.items, total: history.total };
	}

	/** "Stop at the customer's request": staff can stop offers, never start them. */
	async adminStop(
		customerId: string,
		body: AdminOffersStopRequest,
		staff: { id: string; name: string },
		query: AdminCustomerOffersQuery,
	): Promise<AdminCustomerOffersResponse> {
		await this.customer(customerId);
		await this.changeCustomer(customerId, (record) => {
			const on = body.channels.filter((channel) => record[channel].state === 'on');
			if (!on.length) return null;
			return {
				channels: on,
				action: 'off',
				source: 'admin',
				addresses: { email: record.email.address, sms: record.sms.address },
				admin: { staffId: staff.id, staffName: staff.name, how: body.how, note: body.note || null },
				requestKey: body.requestKey ? `admin:${customerId}:${body.requestKey}` : null,
			};
		});
		return this.adminView(customerId, query);
	}

	/* ------------------------------------------------------------------------------------------ */
	/* The personal links: stop page, Undo, Turn back on, the mail app's one-click                */
	/* ------------------------------------------------------------------------------------------ */

	/** The stop link a message to this record by this channel carries: the shop's /offers page with the person's own key. */
	stopLink(record: MarketingConsent, channel: OfferChannel, destination: string, locale: string): string {
		const token = this.links.sign({
			kind: 'stop',
			recordId: record.id,
			channel,
			fingerprint: this.links.fingerprint(destination),
		});
		return shopLink(this.config.media.shopOrigin, locale, `/offers?stop=${token}`);
	}

	/** The address a record's channel goes to now: the account's email or mobile, a guest's email. */
	private async currentAddress(record: MarketingConsent, channel: OfferChannel): Promise<string | null> {
		if (record.customerId === null) return channel === 'email' ? record.guestEmail : null;
		const customer = await this.customers.findById(record.customerId);
		if (!customer || customer.status === 'deleted') return null;
		return MarketingConsentService.addressOf(customer, channel);
	}

	/** A stop link that still works: signed, its record there, and sent to the address the channel goes to now. */
	private async openStop(token: string): Promise<{ link: StopLink; record: MarketingConsent; address: string }> {
		const link = this.links.read(token);
		const invalid = () => domainRefusal('offers_link_invalid', 'This link no longer works');
		if (link?.kind !== 'stop') throw invalid();
		const record = await this.records.findById(link.recordId);
		if (!record) throw invalid();
		const address = await this.currentAddress(record, link.channel);
		if (!this.links.fingerprintMatches(address, link.fingerprint)) throw invalid();
		return { link, record, address: address as string };
	}

	/** Whether the stop page offers "this channel only" or "all offers": both channels on, for a customer. */
	private static offersChoice(record: MarketingConsent, channel: OfferChannel): boolean {
		return record.customerId !== null && record[channel].state === 'on' && record[other(channel)].state === 'on';
	}

	async linkStatus(token: string): Promise<OffersLinkStatus> {
		const { link, record, address } = await this.openStop(token);
		const maskedAddress = link.channel === 'email' ? maskEmail(address) : maskPhone(address);
		const state =
			record[link.channel].state !== 'on'
				? 'already_off'
				: MarketingConsentService.offersChoice(record, link.channel)
					? 'choose'
					: 'confirm';
		return { state, channel: link.channel, maskedAddress, guest: record.customerId === null };
	}

	/** Confirm on the stop page: the link's channel, or all offers. Nothing stops on open. */
	async stopByLink(body: OffersStopRequest, meta: ConsentRequestMeta): Promise<OffersStopResult> {
		const { link, record } = await this.openStop(body.token);
		const result = await this.write(
			() => this.records.findById(record.id),
			null,
			(current) => {
				const channels = (body.scope === 'all' ? (['email', 'sms'] as const) : [link.channel]).filter(
					(channel) => current[channel].state === 'on',
				);
				if (!channels.length) return null;
				const key: ConsentWordingKey =
					body.scope === 'all'
						? 'stop_all'
						: MarketingConsentService.offersChoice(current, link.channel)
							? link.channel === 'email'
								? 'stop_email_only'
								: 'stop_sms_only'
							: link.channel === 'email'
								? 'stop_email'
								: 'stop_sms';
				return {
					channels,
					action: 'off',
					source: linkSource(link.channel),
					addresses: { email: current.email.address, sms: current.sms.address },
					wording: this.wording(key, meta.locale),
					...this.proof(meta, `stop:${record.id}`),
				};
			},
		);
		if (!result) return { stopped: [], undoToken: null };
		const fingerprints = result.event.channels.map((channel) =>
			this.links.fingerprint(result.record[channel].address as string),
		);
		const undoToken = this.links.sign({
			kind: 'undo',
			recordId: record.id,
			eventId: result.event.id,
			channels: result.event.channels,
			fingerprints,
		});
		return { stopped: result.event.channels, undoToken };
	}

	/** Undo on the done page: turns back on exactly what that stop turned off, as a new yes in the Undo button's words. */
	async undo(undoToken: string, meta: ConsentRequestMeta): Promise<OffersRestoreResult> {
		const link = this.links.read(undoToken);
		if (link?.kind !== 'undo') throw domainRefusal('offers_link_invalid', 'This link no longer works');
		const stale = () => domainRefusal('offers_undo_stale', 'Those offers have changed since');
		const record = await this.records.findById(link.recordId);
		if (!record) throw stale();
		const addresses: Partial<Record<OfferChannel, string | null>> = {};
		const back: OfferChannel[] = [];
		for (const [index, channel] of link.channels.entries()) {
			const address = await this.currentAddress(record, channel);
			const untouched = record[channel].eventId === link.eventId && record[channel].state === 'off';
			if (untouched && this.links.fingerprintMatches(address, link.fingerprints[index] as string)) {
				back.push(channel);
				addresses[channel] = address;
			}
		}
		if (!back.length) throw stale();
		const result = await MarketingConsentService.orRefusal(
			this.write(
				() => this.records.findById(record.id),
				null,
				(current) => ({
					channels: back.filter((channel) => current[channel].eventId === link.eventId),
					action: 'on',
					source: 'link_undo',
					addresses,
					wording: this.wording('undo', meta.locale),
					...this.proof(meta, `undo:${link.eventId}`),
				}),
			),
			stale,
		);
		return { restored: result?.event.channels ?? [] };
	}

	/** "Turn back on" for a link whose channel is already off: a new yes, in that button's words. */
	async resume(token: string, meta: ConsentRequestMeta): Promise<OffersRestoreResult> {
		const { link, record, address } = await this.openStop(token);
		const result = await MarketingConsentService.orRefusal(
			this.write(
				() => this.records.findById(record.id),
				null,
				() => ({
					channels: [link.channel],
					action: 'on',
					source: linkSource(link.channel),
					addresses: { [link.channel]: address },
					wording: this.wording('turn_back_on', meta.locale),
					...this.proof(meta, `resume:${record.id}`),
				}),
			),
			() => domainRefusal('offers_link_invalid', 'This link no longer works'),
		);
		return { restored: result?.event.channels ?? [] };
	}

	/**
	 * A mail app's own Unsubscribe button (RFC 8058 one-click): email offers stop straight away. Only an email link
	 * counts; the mail app shows no words.
	 */
	async oneClick(token: string): Promise<void> {
		const { link, record, address } = await this.openStop(token);
		if (link.channel !== 'email') throw domainRefusal('offers_link_invalid', 'This link no longer works');
		await this.write(
			() => this.records.findById(record.id),
			null,
			() => ({ channels: ['email'], action: 'off', source: 'mail_app', addresses: { email: address } }),
		);
	}

	/* ------------------------------------------------------------------------------------------ */
	/* Senders                                                                                    */
	/* ------------------------------------------------------------------------------------------ */

	/**
	 * Everyone an offer by this channel may go to now, read from the records at send time (no copy): customers whose
	 * account is active and whose switch is on for their own proven address (an SMS to a mobile of any country, sent in
	 * its own country's window), and confirmed newsletter guests, unless an account now holds that email (its own record
	 * decides).
	 */
	async *recipients(channel: OfferChannel): AsyncGenerator<OfferRecipient> {
		let after: string | null = null;
		for (;;) {
			const page: MarketingConsent[] = await this.records.listOn(channel, after, PAGE);
			for (const record of page) {
				const recipient = await this.recipientOf(record, channel);
				if (recipient) yield recipient;
			}
			if (page.length < PAGE) return;
			after = (page[page.length - 1] as MarketingConsent).id;
		}
	}

	/**
	 * One record, by the same checks as `recipients`, read now: the person and where the offer goes, or null when it may
	 * not go to them any more (the switch off, the address changed or unproven, the account not active, the record
	 * gone). A held offer SMS asks this again at its send.
	 */
	async recipientById(recordId: string, channel: OfferChannel): Promise<OfferRecipient | null> {
		const record = await this.records.findById(recordId);
		return record ? this.recipientOf(record, channel) : null;
	}

	private async recipientOf(record: MarketingConsent, channel: OfferChannel): Promise<OfferRecipient | null> {
		if (record.customerId) {
			const customer = await this.customers.findById(record.customerId);
			if (customer?.status !== 'active') return null;
			const destination = offerDestination(record, channel, {
				email: customer.email ?? null,
				emailVerified: customer.emailVerified,
				phone: customer.phone ?? null,
				phoneVerified: customer.phoneVerified,
			});
			return destination ? { record, destination, customer } : null;
		}
		const destination = offerDestination(record, channel, null);
		if (!destination || (await this.customers.findByEmail(destination))) return null;
		return { record, destination, customer: null };
	}

	/* ------------------------------------------------------------------------------------------ */
	/* Shared with the newsletter                                                                 */
	/* ------------------------------------------------------------------------------------------ */

	/** The write path, for the newsletter's guest records. */
	writeRecord(
		load: () => Promise<MarketingConsent | null>,
		create: (() => MarketingConsent) | null,
		changeOf: (record: MarketingConsent) => OfferChange | null,
		also?: (record: MarketingConsent, context: TransactionContext) => Promise<void>,
	): Promise<OfferChangeResult | null> {
		return this.write(load, create, changeOf, also);
	}

	/** A new record for a guest email or a customer, for the write path. */
	recordFor(subject: { customerId: string } | { guestEmail: string }): () => MarketingConsent {
		return this.newRecord(subject);
	}

	/** Hashes and the stored request key for a newsletter action. */
	proofFor(meta: ConsentRequestMeta, scope: string) {
		return this.proof(meta, scope);
	}
}
