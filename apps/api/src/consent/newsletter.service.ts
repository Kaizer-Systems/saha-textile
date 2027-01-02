import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
	ConsentLocale,
	type ConsentWording,
	type Coupon,
	type MarketingConsent,
	type NewsletterConfirmResult,
	type NewsletterSectionRef,
	type NewsletterSubscribeRequest,
	type NewsletterSubscribeResult,
	type WelcomeCouponView,
	titleAndLine,
} from '@saha-textile/contracts';
import {
	NEWSLETTER_CONFIRM_DAYS,
	istDay,
	maskEmail,
	newsletterSectionWords,
	refreshGuestWait,
	turnedOffSince,
	welcomeCouponOnOffer,
	type CouponRepository,
	type CustomerRepository,
	type MarketingConsentRepository,
	type NotificationPort,
	type NotificationResult,
	type PageLayoutRepository,
	type TransactionContext,
	type TransactionManagerPort,
	type WaitingMessage,
} from '@saha-textile/core-domain';

import { domainRefusal } from '../auth/domain-refusal';
import { shopLink } from '../common/shop-link';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import {
	COUPON_REPOSITORY,
	CUSTOMER_REPOSITORY,
	MARKETING_CONSENT_REPOSITORY,
	NOTIFICATION_PORT,
	PAGE_LAYOUT_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { WaitingMessages, type WaitingMessageOutcome } from '../infra/waiting-messages';
import { type ConsentRequestMeta, MarketingConsentService } from './marketing-consent.service';
import { type ConfirmLink, OfferLinks, type ShownNewsletterWords } from './offer-links';

const DAY_MS = 86_400_000;

const invalidLink = () => domainRefusal('newsletter_link_invalid', 'This link no longer works');

/** Whether two consent texts are the same place's, in the same language, word for word. */
const sameWords = (a: ConsentWording, b: ConsentWording): boolean =>
	a.key === b.key && a.locale === b.locale && a.text === b.text;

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
 *
 * Each row keeps the words the person saw (owner, 25 Dec 2026: "The words they saw"): the box's title and line, or the
 * popup's, in the page's language. The request only names them and the server finds the text itself (`shownWords`). A
 * guest's words are on their waiting row, and the row their tap writes takes them from there; a customer's are named in
 * the confirm link (see `ConfirmLink`). Copied values, kept as issued on purpose: a row is the proof of what was shown,
 * so it never follows a later change to our words or to the page.
 */
@Injectable()
export class NewsletterService {
	private readonly logger = new Logger('Newsletter');

	constructor(
		private readonly consents: MarketingConsentService,
		private readonly links: OfferLinks,
		@Inject(MARKETING_CONSENT_REPOSITORY) private readonly records: MarketingConsentRepository,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		@Inject(COUPON_REPOSITORY) private readonly coupons: Pick<CouponRepository, 'findWelcome'>,
		@Inject(NOTIFICATION_PORT) private readonly notifications: NotificationPort,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Inject(PAGE_LAYOUT_REPOSITORY)
		private readonly layouts: Pick<PageLayoutRepository, 'revision' | 'layout' | 'page'>,
		private readonly waiting: WaitingMessages,
	) {
		waiting.onSend('newsletter_confirm', (message) => this.confirmEmail(message));
	}

	async subscribe(
		body: NewsletterSubscribeRequest,
		signedIn: string | null,
		meta: ConsentRequestMeta,
	): Promise<NewsletterSubscribeResult> {
		const { wording, shown } = await this.shownWords({
			place: body.place ?? 'newsletter_box',
			locale: meta.locale,
			date: body.wording?.date ?? null,
			section: body.section ?? null,
		});
		if (signedIn) {
			const customer = await this.customers.findById(signedIn);
			const email = customer?.email;
			if (!email) throw domainRefusal('newsletter_no_email', 'There is no email on this account');
			// The account's email: offers by email turn on at once. No confirmation email and no welcome coupon.
			await MarketingConsentService.orRefusal(
				this.consents.writeRecord(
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
				),
				() => domainRefusal('offers_address_changed', 'The email of this account was just changed'),
			);
			return { status: 'subscribed' };
		}
		if (!body.email) throw domainRefusal('newsletter_no_email', 'Type an email address');
		const email = body.email.trim().toLowerCase();

		// The same request again (a double tap, a retry, another server) sends once; a new request is a new email.
		const request = meta.requestKey ?? randomUUID();
		const keyOf = (id: string) => `newsletter_confirm:${id}:${request}`;
		const owner = await this.customers.findByEmail(email);
		let subject: { kind: 'guest' | 'customer'; id: string };
		if (owner) {
			// The address already has an account: its owner confirms for the account's own record.
			subject = { kind: 'customer', id: owner.id };
		} else {
			// A guest's request and its confirmation email are one: the email waits in the step that saves the request.
			const emailFor = ({ id }: MarketingConsent): WaitingMessage => ({
				id: keyOf(id),
				kind: 'newsletter_confirm',
				recordId: id,
				about: { locale: meta.locale },
			});
			const wait = (record: MarketingConsent, context: TransactionContext) =>
				this.waiting.keep(emailFor(record), context);
			// Still waiting and joining again: other words (the popup after the box, the other language) are a row too.
			const before = await this.records.findByGuestEmail(email);
			const asked = await (before?.email.state === 'waiting' ? this.guestWords(before, meta.locale) : null);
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
								inOtherWords: asked !== null && !sameWords(asked, wording),
								...this.consents.proofFor(meta, `newsletter:${email}`),
							},
				wait,
			);
			if (!result) await this.waitAgain(email, wait);
			const record = (await (result?.record ?? this.records.findByGuestEmail(email))) as MarketingConsent;
			if (record.email.state === 'waiting') {
				await this.waiting.send(emailFor(record));
				return { status: 'check_email' };
			}
			subject = { kind: 'guest', id: record.id };
		}

		await this.sendConfirm(subject, email, meta.locale, owner ? shown : null, keyOf(subject.id));
		return { status: 'check_email' };
	}

	/**
	 * Asked again in the same words while waiting: the wait (and the new link) starts over. The record is read in the
	 * step, so a guest who confirms at this very moment stays confirmed.
	 */
	private async waitAgain(
		email: string,
		wait: (record: MarketingConsent, context: TransactionContext) => Promise<void>,
	): Promise<void> {
		await this.transactions.withTransaction(async (context) => {
			const record = await this.records.findByGuestEmail(email);
			if (record?.email.state !== 'waiting') return;
			await this.records.save(refreshGuestWait(record, new Date().toISOString()), null, false, context);
			await wait(record, context);
		});
	}

	/**
	 * The confirmation email of a guest's request, right after its step or by the round of another copy. Nothing goes
	 * once the guest confirmed, stopped or joined an account, or the request was removed: there is nothing to confirm.
	 */
	private async confirmEmail({ id, recordId, about }: WaitingMessage): Promise<WaitingMessageOutcome> {
		const guest = await this.records.findById(recordId);
		if (guest?.email.state !== 'waiting' || !guest.guestEmail) return 'done';
		const locale = ConsentLocale.parse(about['locale']);
		const { status } = await this.sendConfirm({ kind: 'guest', id: guest.id }, guest.guestEmail, locale, null, id);
		return status === 'queued' ? 'held' : 'done';
	}

	private async sendConfirm(
		subject: { kind: 'guest' | 'customer'; id: string },
		email: string,
		locale: ConsentLocale,
		words: ShownNewsletterWords | null,
		idempotencyKey: string,
	): Promise<NotificationResult> {
		const offered = welcomeCouponOnOffer(await this.coupons.findWelcome(), new Date().toISOString());
		const token = this.links.sign({
			kind: 'confirm',
			subject: subject.kind,
			id: subject.id,
			fingerprint: this.links.fingerprint(email),
			issuedAt: Date.now(),
			couponMentioned: offered,
			words,
		});
		// A transactional email: no offers and no Unsubscribe in it. Its coupon line shows only while a welcome coupon is
		// offered, and names no code or amount. Copied values, kept as issued on purpose: a sent email never changes.
		return this.notifications.send({
			channel: 'email',
			category: 'transactional',
			templateKey: 'newsletter_confirm',
			destination: email,
			variables: {
				confirm_url: shopLink(this.config.media.shopOrigin, locale, `/offers?confirm=${token}`),
				has_welcome_coupon: offered,
			},
			idempotencyKey,
		});
	}

	/** The confirm link, sent by the page after it opens: email offers on, and the welcome coupon read now. */
	async confirm(token: string, meta: ConsentRequestMeta): Promise<NewsletterConfirmResult> {
		const link = this.links.read(token);
		if (link?.kind !== 'confirm') throw invalidLink();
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
				throw invalidLink();
			email = customer?.email as string;
			// A link made before links named their words: the box's own.
			const { wording } = await this.shownWords(
				link.words ?? { place: 'newsletter_box', locale: meta.locale, date: null, section: null },
			);
			status = await this.confirmForCustomer(link.id, email, meta, link, wording);
		} else {
			const guest = await this.records.findById(link.id);
			// A guest that has since joined an account keeps its record, now the account's.
			const joined = await (guest?.customerId ? this.customers.findById(guest.customerId) : null);
			const address = joined ? (joined.email ?? null) : (guest?.guestEmail ?? null);
			if (!guest || !this.links.fingerprintMatches(address, link.fingerprint)) throw invalidLink();
			// Stopped since: an old confirm link never turns offers back on, for the guest or for an account opened later.
			if (guest.email.state === 'off') throw invalidLink();
			email = address as string;
			const wording = await this.guestWords(guest, meta.locale);
			const owner = await (guest.customerId ? null : this.customers.findByEmail(email));
			if (owner) {
				// The email has an account now: the account's record gets the yes, and the guest's record goes.
				status = await this.transactions.withTransaction(async () => {
					const result = await this.confirmForCustomer(owner.id, email, meta, link, wording);
					await this.records.remove(guest.id);
					return result;
				});
			} else if (guest.email.state === 'on') {
				status = 'already';
			} else {
				await this.consents.writeRecord(
					() => this.records.findById(guest.id),
					null,
					(current) => ({
						channels: ['email'],
						action: 'on',
						source: 'newsletter_confirm',
						addresses: { email },
						wording,
						...this.consents.proofFor(meta, `confirm:${current.id}`),
					}),
				);
				status = 'confirmed';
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

	/**
	 * The words a box or popup showed, found here from what the request (or the confirm link) names, and the names a
	 * confirm link carries. Text from a browser is never saved.
	 *
	 * - Our own words: that place's version of `date`, the newest when left out. A date we never had is refused.
	 * - Words staff wrote: the newsletter section of the published revision the box stood on. A revision never changes
	 *   and every one that went live is kept, so staff publishing the page again a minute before the join changes
	 *   nothing: the row has the words that were on the screen.
	 * - A section that cannot be found (never published, or no longer stored) falls back to the box's own words. That
	 *   loses no sign-up, saves nothing a browser made up, and is logged: no published page should lead here.
	 */
	private async shownWords(
		named: ShownNewsletterWords,
	): Promise<{ wording: ConsentWording; shown: ShownNewsletterWords }> {
		const { place, locale, date } = named;
		const section = place === 'newsletter_box' ? named.section : null;
		if (section) {
			const written = await this.sectionWords(section, locale);
			if (written) return { wording: written, shown: { place, locale, date: null, section } };
			this.logger.warn(`No published newsletter words for ${JSON.stringify(section)}; the box's own were saved`);
		}
		const wording = this.consents.wording(place, locale, date);
		return { wording, shown: { place, locale, date: wording.date, section: null } };
	}

	/** The words staff wrote for a box, from the revision it stood on; null when shoppers never saw them. */
	private async sectionWords(ref: NewsletterSectionRef, locale: ConsentLocale): Promise<ConsentWording | null> {
		const revision = await this.layouts.revision(ref.revisionId);
		if (!revision) return null;
		const layout = await this.layouts.layout(revision.layoutId);
		const page = layout ? await this.layouts.page(layout.pageType, layout.target) : null;
		const words = newsletterSectionWords(revision, page?.schedule ?? [], {
			sectionId: ref.sectionId,
			locale,
			now: new Date(),
		});
		if (!words) return null;
		return {
			key: 'newsletter_box',
			// The India day these words started being shown.
			date: istDay(words.since),
			locale,
			text: titleAndLine(words.title, words.line),
		};
	}

	/** The words a guest said yes to: those of the history row their own switch follows. */
	private async guestWords(guest: MarketingConsent, locale: ConsentLocale): Promise<ConsentWording> {
		const row = guest.email.eventId ? await this.records.findEvent(guest.email.eventId) : null;
		return row?.wording ?? this.consents.wording('newsletter_box', locale);
	}

	/**
	 * Email offers on for a customer who confirmed by the newsletter's link. Offers turned off since the link was made
	 * stay off and the link is refused, as a stopped guest's is. That is read on the record this write starts from, so a
	 * stop that lands at the same moment counts too.
	 */
	private async confirmForCustomer(
		customerId: string,
		email: string,
		meta: ConsentRequestMeta,
		link: ConfirmLink,
		wording: ConsentWording,
	): Promise<NewsletterConfirmResult['status']> {
		const result = await MarketingConsentService.orRefusal(
			this.consents.writeRecord(
				() => this.records.findByCustomer(customerId),
				this.consents.recordFor({ customerId }),
				(record) => {
					if (turnedOffSince(record, 'email', link.issuedAt)) throw invalidLink();
					return {
						channels: ['email'],
						action: 'on',
						source: 'newsletter_confirm',
						addresses: { email },
						wording,
						// The link's own record or customer: a guest's id when they opened the account after joining.
						...this.consents.proofFor(meta, `confirm:${link.id}`),
					};
				},
			),
			invalidLink,
		);
		return result ? 'confirmed' : 'already';
	}
}
