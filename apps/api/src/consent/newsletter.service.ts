import { Inject, Injectable } from '@nestjs/common';
import type {
	Coupon,
	MarketingConsent,
	NewsletterConfirmResult,
	NewsletterSubscribeRequest,
	NewsletterSubscribeResult,
	WelcomeCouponView,
} from '@saha-textile/contracts';
import {
	NEWSLETTER_CONFIRM_DAYS,
	maskEmail,
	refreshGuestWait,
	welcomeCouponOnOffer,
	type CouponRepository,
	type CustomerRepository,
	type MarketingConsentRepository,
	type NotificationPort,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { domainRefusal } from '../auth/domain-refusal';
import { shopLink } from '../common/shop-link';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import {
	COUPON_REPOSITORY,
	CUSTOMER_REPOSITORY,
	MARKETING_CONSENT_REPOSITORY,
	NOTIFICATION_PORT,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { type ConsentRequestMeta, MarketingConsentService } from './marketing-consent.service';
import { OfferLinks } from './offer-links';

const DAY_MS = 86_400_000;

/** The welcome coupon as the confirmed page shows it, read from the coupon when the page opens (no copy). */
export function welcomeCouponView(coupon: Coupon): WelcomeCouponView {
	return {
		code: coupon.code,
		kind: coupon.kind,
		value: coupon.value,
		capINR: coupon.capINR,
		minOrderINR: coupon.minOrderINR,
		firstOrderOnly: coupon.audience.kind === 'firstOrder',
		validUntil: coupon.validUntil,
	};
}

/**
 * The newsletter for guests (consent brief, question 2 B, screens approved 23 Dec 2026): a guest joins with just an
 * email, confirmed by a link we email; email offers start only after that tap. Signed in, email offers turn on at once.
 *
 * The box answers the same for every address a guest types (`check_email`), so it never tells anyone whether an address
 * is on the list or has an account: each gets the same confirmation email. An unconfirmed request is removed after 7
 * days (TTL), and its link runs out then too.
 */
@Injectable()
export class NewsletterService {
	constructor(
		private readonly consents: MarketingConsentService,
		private readonly links: OfferLinks,
		@Inject(MARKETING_CONSENT_REPOSITORY) private readonly records: MarketingConsentRepository,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		@Inject(COUPON_REPOSITORY) private readonly coupons: Pick<CouponRepository, 'findWelcome'>,
		@Inject(NOTIFICATION_PORT) private readonly notifications: NotificationPort,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
	) {}

	async subscribe(
		body: NewsletterSubscribeRequest,
		signedIn: string | null,
		meta: ConsentRequestMeta,
	): Promise<NewsletterSubscribeResult> {
		const wording = this.consents.wording('newsletter_box', meta.locale, body.wording?.date);
		if (signedIn) {
			const customer = await this.customers.findById(signedIn);
			const email = customer?.email;
			if (!email) throw domainRefusal('newsletter_no_email', 'There is no email on this account');
			// The account's email: offers by email turn on at once. No confirmation email and no welcome coupon.
			await this.consents.writeRecord(
				() => this.records.findByCustomer(signedIn),
				this.consents.recordFor({ customerId: signedIn }),
				() => ({
					channels: ['email'],
					action: 'on',
					source: 'newsletter_box',
					addresses: { email },
					wording,
					...this.consents.proofFor(meta, `newsletter:${signedIn}`),
				}),
			);
			return { status: 'subscribed' };
		}
		if (!body.email) throw domainRefusal('newsletter_no_email', 'Type an email address');
		const email = body.email.trim().toLowerCase();

		const owner = await this.customers.findByEmail(email);
		let subject: { kind: 'guest' | 'customer'; id: string };
		if (owner) {
			// The address already has an account: its owner confirms for the account's own record.
			subject = { kind: 'customer', id: owner.id };
		} else {
			const result = await this.consents.writeRecord(
				() => this.records.findByGuestEmail(email),
				this.consents.recordFor({ guestEmail: email }),
				(record) =>
					record.email.state === 'on'
						? null
						: {
								channels: ['email'],
								action: 'waiting',
								source: 'newsletter_box',
								addresses: { email },
								wording,
								...this.consents.proofFor(meta, `newsletter:${email}`),
							},
			);
			const record = result?.record ?? ((await this.records.findByGuestEmail(email)) as MarketingConsent);
			// Asked again while waiting: the wait (and the new link) starts over.
			if (!result && record.email.state === 'waiting') {
				await this.records.save(refreshGuestWait(record, new Date().toISOString()), null, false);
			}
			subject = { kind: 'guest', id: record.id };
		}

		const offered = welcomeCouponOnOffer(await this.coupons.findWelcome(), new Date().toISOString());
		const token = this.links.sign({
			kind: 'confirm',
			subject: subject.kind,
			id: subject.id,
			fingerprint: this.links.fingerprint(email),
			issuedAt: Date.now(),
			couponMentioned: offered,
		});
		// A transactional email: no offers and no Unsubscribe in it. Its coupon line shows only while a welcome coupon is
		// offered, and names no code or amount. Copied values, kept as issued on purpose: a sent email never changes.
		await this.notifications.send({
			channel: 'email',
			category: 'transactional',
			templateKey: 'newsletter_confirm',
			destination: email,
			variables: {
				confirm_url: shopLink(this.config.media.shopOrigin, meta.locale, `/offers?confirm=${token}`),
				has_welcome_coupon: offered,
			},
			// The same request again (a double tap, a retry, another server) sends once; a new request is a new email.
			...(meta.requestKey ? { idempotencyKey: `newsletter_confirm:${subject.id}:${meta.requestKey}` } : {}),
		});
		return { status: 'check_email' };
	}

	/** The confirm link, sent by the page after it opens: email offers on, and the welcome coupon read now. */
	async confirm(token: string, meta: ConsentRequestMeta): Promise<NewsletterConfirmResult> {
		const link = this.links.read(token);
		const invalid = () => domainRefusal('newsletter_link_invalid', 'This link no longer works');
		if (link?.kind !== 'confirm') throw invalid();
		if (Date.now() - link.issuedAt > NEWSLETTER_CONFIRM_DAYS * DAY_MS) {
			throw domainRefusal('newsletter_link_expired', 'This link has run out');
		}

		let status: NewsletterConfirmResult['status'];
		let email: string;
		if (link.subject === 'customer') {
			const customer = await this.customers.findById(link.id);
			if (
				customer?.status === 'deleted' ||
				!this.links.fingerprintMatches(customer?.email ?? null, link.fingerprint)
			)
				throw invalid();
			email = customer?.email as string;
			status = await this.confirmForCustomer(link.id, email, meta, null);
		} else {
			const guest = await this.records.findById(link.id);
			// A guest that has since joined an account keeps its record, now the account's.
			const joined = guest?.customerId ? await this.customers.findById(guest.customerId) : null;
			const address = joined ? (joined.email ?? null) : (guest?.guestEmail ?? null);
			if (!guest || !this.links.fingerprintMatches(address, link.fingerprint)) throw invalid();
			email = address as string;
			const owner = guest.customerId ? null : await this.customers.findByEmail(email);
			if (owner) {
				// The email has an account now: the account's record gets the yes, and the guest's record goes.
				status = await this.transactions.withTransaction(async () => {
					const result = await this.confirmForCustomer(owner.id, email, meta, guest);
					await this.records.remove(guest.id);
					return result;
				});
			} else if (guest.email.state === 'on') {
				status = 'already';
			} else if (guest.email.state === 'waiting') {
				await this.consents.writeRecord(
					() => this.records.findById(guest.id),
					null,
					(current) => ({
						channels: ['email'],
						action: 'on',
						source: 'newsletter_confirm',
						addresses: { email },
						wording: this.consents.wording('newsletter_box', meta.locale),
						...this.consents.proofFor(meta, `confirm:${current.id}`),
					}),
				);
				status = 'confirmed';
			} else {
				// Stopped since: an old confirm link never turns offers back on.
				throw invalid();
			}
		}

		const welcome = await this.coupons.findWelcome();
		const offered = welcomeCouponOnOffer(welcome, new Date().toISOString());
		return {
			status,
			maskedEmail: maskEmail(email),
			coupon: offered ? welcomeCouponView(welcome as Coupon) : null,
			couponEnded: link.couponMentioned && !offered,
		};
	}

	/** Email offers on for a customer who confirmed by the newsletter's link. */
	private async confirmForCustomer(
		customerId: string,
		email: string,
		meta: ConsentRequestMeta,
		from: MarketingConsent | null,
	): Promise<NewsletterConfirmResult['status']> {
		const result = await this.consents.writeRecord(
			() => this.records.findByCustomer(customerId),
			this.consents.recordFor({ customerId }),
			() => ({
				channels: ['email'],
				action: 'on',
				source: 'newsletter_confirm',
				addresses: { email },
				wording: this.consents.wording('newsletter_box', meta.locale),
				...this.consents.proofFor(meta, `confirm:${from?.id ?? customerId}`),
			}),
		);
		return result ? 'confirmed' : 'already';
	}
}
