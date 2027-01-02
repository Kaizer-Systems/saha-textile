import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { MessageOutboxStatus } from './notification';
import { SmsPlace } from './promotional-sms-hours';

/**
 * Marketing consent: offers by email and SMS (consent brief, all 13 cards approved by the owner on 23 Dec 2026).
 *
 * ONE record per person (`marketingConsents`): a customer, or a guest known only by a confirmed (or waiting) email,
 * with an email switch and an SMS switch ("one consent with two action items", owner 22 Dec). Every yes and no is one
 * row of a shared, add-only history (`marketingConsentEvents`): the proof of who agreed to what, where, when and in
 * which words. The cookie box's Marketing category is never read for messages: it is about cookies only.
 *
 * The terms box is kept apart (`termsAcceptances`, add-only): who ticked it, when, and the versions of the Terms and
 * Privacy pages they saw.
 */

/** The two channels offers go by. */
export const OfferChannel = z.enum(['email', 'sms']);
export type OfferChannel = z.infer<typeof OfferChannel>;

/** An email switch can wait for a guest's confirmation; an SMS switch is on or off (guests have no SMS). */
export const EmailOfferState = z.enum(['off', 'waiting', 'on']);
export type EmailOfferState = z.infer<typeof EmailOfferState>;
export const SmsOfferState = z.enum(['off', 'on']);
export type SmsOfferState = z.infer<typeof SmsOfferState>;

/** What one history row did to the channels it names. */
export const OfferAction = z.enum(['on', 'off', 'waiting']);
export type OfferAction = z.infer<typeof OfferAction>;

/** Where a yes or no happened (the data card's `source`). */
export const OfferSource = z.enum([
	'signup',
	'activation',
	'account',
	'newsletter_box',
	'newsletter_confirm',
	'email_link',
	'sms_link',
	'link_undo',
	'mail_app',
	'admin',
	'contact_change',
	'account_closed',
]);
export type OfferSource = z.infer<typeof OfferSource>;

/** How a customer asked staff to stop their offers (the admin's "Stop at the customer's request"). */
export const OfferStopHow = z.enum(['phone', 'email', 'store', 'letter']);
export type OfferStopHow = z.infer<typeof OfferStopHow>;

/* ---------------------------------------------------------------------------------------------- */
/* The words a yes or no was given in                                                             */
/* ---------------------------------------------------------------------------------------------- */

/**
 * Every consent text has a key and a wording date. The row keeps the key, the date, the language and the exact text,
 * so changing the words means a new dated entry here and old rows keep their own text (kept as issued on purpose: the
 * row is the proof of what was shown). The shop shows these same texts, so what is shown is what is stored.
 */
export const ConsentWordingKey = z.enum([
	/** Sign-up and activation: the one optional, unticked box (owner 23 Dec: "Line + optional box"). */
	'offers_box',
	/** Account › Notifications rows. */
	'account_email',
	'account_sms',
	/** The newsletter box: its title and line, ours (`CONSENT_WORDINGS`) or staff's (Page Builder's newsletter section). */
	'newsletter_box',
	/** The newsletter popup: its own title and line. */
	'newsletter_popup',
	/** The stop page's choices and buttons. */
	'stop_email_only',
	'stop_sms_only',
	'stop_email',
	'stop_sms',
	'stop_all',
	'undo',
	'turn_back_on',
]);
export type ConsentWordingKey = z.infer<typeof ConsentWordingKey>;

/** The languages a consent text is kept in (the shop's live locales). */
export const ConsentLocale = z.enum(['en', 'bn']);
export type ConsentLocale = z.infer<typeof ConsentLocale>;

/** A wording date: `yyyy-mm-dd`, the day those words started being shown. */
export const WordingDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'wording_date_shape');
export type WordingDate = z.infer<typeof WordingDate>;

export interface ConsentWordingVersion {
	/** The day these words started (our own text, not a law value). */
	readonly date: string;
	readonly text: Readonly<Record<ConsentLocale, string>>;
}

/** Our own consent texts, oldest version first. The words are the approved brief's (round 5, 23 Dec 2026). */
export const CONSENT_WORDINGS: Readonly<Record<ConsentWordingKey, readonly ConsentWordingVersion[]>> = {
	offers_box: [
		{
			date: '2026-12-23', // law-values:allow our own consent wording's date, not a law value
			text: { en: 'Send me offers by email and SMS.', bn: 'ইমেল ও SMS-এ অফার পাঠান।' },
		},
	],
	account_email: [
		{
			date: '2026-12-23', // law-values:allow our own consent wording's date, not a law value
			text: { en: 'Send me offers by email', bn: 'ইমেলে অফার পাঠান' },
		},
	],
	account_sms: [
		{
			date: '2026-12-23', // law-values:allow our own consent wording's date, not a law value
			text: { en: 'Send me offers by SMS', bn: 'SMS-এ অফার পাঠান' },
		},
	],
	newsletter_box: [
		{
			date: '2026-12-23', // law-values:allow our own consent wording's date, not a law value
			text: {
				en: 'Join our newsletter: offers and news by email.',
				bn: 'আমাদের নিউজলেটারে যোগ দিন: ইমেলে অফার ও খবর।',
			},
		},
		{
			// From here on the box's own title and line, one under the other (`titleAndLine`).
			date: '2026-12-25', // law-values:allow our own consent wording's date, not a law value
			text: {
				en: 'Join Our Newsletter\nNew arrivals and offers, straight to your inbox',
				bn: 'আমাদের নিউজলেটারে যোগ দিন\nনতুন পণ্য আর অফারের খবর, সরাসরি আপনার ইনবক্সে',
			},
		},
	],
	newsletter_popup: [
		{
			date: '2026-12-25', // law-values:allow our own consent wording's date, not a law value
			text: {
				en: 'Subscribe to our newsletter\nNew arrivals, festive collections and offers from Saha Textile, straight to your inbox.',
				bn: 'আমাদের নিউজলেটার সাবস্ক্রাইব করুন\nসাহা টেক্সটাইলের নতুন পণ্য, উৎসবের কালেকশন আর অফার, সরাসরি আপনার ইনবক্সে।',
			},
		},
	],
	stop_email_only: [
		{
			date: '2026-12-23', // law-values:allow our own consent wording's date, not a law value
			text: { en: 'Stop offers by email only', bn: 'শুধু ইমেলে অফার বন্ধ করুন' },
		},
	],
	stop_sms_only: [
		{
			date: '2026-12-23', // law-values:allow our own consent wording's date, not a law value
			text: { en: 'Stop offers by SMS only', bn: 'শুধু SMS-এ অফার বন্ধ করুন' },
		},
	],
	stop_email: [
		{
			date: '2026-12-23', // law-values:allow our own consent wording's date, not a law value
			text: { en: 'Stop offers by email', bn: 'ইমেলে অফার বন্ধ করুন' },
		},
	],
	stop_sms: [
		{
			date: '2026-12-23', // law-values:allow our own consent wording's date, not a law value
			text: { en: 'Stop offers by SMS', bn: 'SMS-এ অফার বন্ধ করুন' },
		},
	],
	stop_all: [
		{
			date: '2026-12-23', // law-values:allow our own consent wording's date, not a law value
			text: { en: 'Stop all offers (email and SMS)', bn: 'সব অফার বন্ধ করুন (ইমেল ও SMS)' },
		},
	],
	undo: [
		{
			date: '2026-12-23', // law-values:allow our own consent wording's date, not a law value
			text: { en: 'Undo: keep sending me offers', bn: 'ফিরিয়ে নিন: আমাকে অফার পাঠাতে থাকুন' },
		},
	],
	turn_back_on: [
		{
			date: '2026-12-23', // law-values:allow our own consent wording's date, not a law value
			text: { en: 'Turn back on', bn: 'আবার চালু করুন' },
		},
	],
};

/** The longest text a history row keeps. */
export const CONSENT_TEXT_MAX = 500;

/** The words a history row was given in: key, date, language and the exact text. */
export const ConsentWording = z.object({
	key: ConsentWordingKey,
	date: WordingDate,
	locale: ConsentLocale,
	text: z.string().min(1).max(CONSENT_TEXT_MAX),
});
export type ConsentWording = z.infer<typeof ConsentWording>;

/** Which words a screen showed: the key is fixed by the action, the date says which version. */
export const ShownWording = z.object({ date: WordingDate });
export type ShownWording = z.infer<typeof ShownWording>;

/**
 * The words for a key, in a language: the version of `date` when given (null when no such version exists), else the
 * newest. Bengali falls back to English only for a version that has no Bengali (none today).
 */
export function consentWording(
	key: ConsentWordingKey,
	locale: ConsentLocale,
	date?: string | null,
): ConsentWording | null {
	const versions = CONSENT_WORDINGS[key];
	const version = date ? versions.find((row) => row.date === date) : versions[versions.length - 1];
	if (!version) return null;
	return { key, date: version.date, locale, text: version.text[locale] || version.text.en };
}

/**
 * A title and the line under it as one consent text: plain text, the title first and the line below it, spaces and
 * line breaks inside each closed up as a browser draws them. A part that shows nothing is left out; a text longer than
 * a row keeps ends in "…".
 */
export function titleAndLine(title: string | null, line: string | null): string {
	const text = [title, line]
		.map((words) => (words ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim())
		.filter((words) => words.length > 0)
		.join('\n');
	if (text.length <= CONSENT_TEXT_MAX) return text;
	// Never half of a character that takes two units (an emoji).
	return `${text.slice(0, CONSENT_TEXT_MAX - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

/* ---------------------------------------------------------------------------------------------- */
/* The record and its history                                                                     */
/* ---------------------------------------------------------------------------------------------- */

/**
 * One switch on the record. Copies of the newest history row for that channel (state, since, eventId), written in the
 * same transaction as that row; `address` is the email or mobile the switch is about, changed in the same transaction
 * as a contact change (which also turns the switch off).
 */
export const EmailOfferSwitch = z.object({
	state: EmailOfferState.default('off'),
	since: IsoDateTime.nullable().default(null),
	address: z.string().nullable().default(null),
	eventId: Id.nullable().default(null),
});
export type EmailOfferSwitch = z.infer<typeof EmailOfferSwitch>;

export const SmsOfferSwitch = z.object({
	state: SmsOfferState.default('off'),
	since: IsoDateTime.nullable().default(null),
	address: z.string().nullable().default(null),
	eventId: Id.nullable().default(null),
});
export type SmsOfferSwitch = z.infer<typeof SmsOfferSwitch>;

/** `marketingConsents`: one per person (unique customerId; unique guestEmail). */
export const MarketingConsent = z.object({
	id: Id,
	/** The account, or null for a guest. */
	customerId: Id.nullable().default(null),
	/** A guest's confirmed (or waiting) email; cleared when the record joins an account. */
	guestEmail: z.string().nullable().default(null),
	email: EmailOfferSwitch,
	sms: SmsOfferSwitch,
	/** Only while a guest has not confirmed: the record is removed then (TTL), 7 days after the last request. */
	expireAt: IsoDateTime.nullable().default(null),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
});
export type MarketingConsent = z.infer<typeof MarketingConsent>;

/** Staff's part of a row written by "Stop at the customer's request". */
export const OfferAdminNote = z.object({
	staffId: Id,
	staffName: z.string().max(120),
	how: OfferStopHow,
	note: z.string().max(500).nullable().default(null),
});
export type OfferAdminNote = z.infer<typeof OfferAdminNote>;

/**
 * `marketingConsentEvents`: one shared history, added to and never changed or deleted. Each action is one row naming
 * the channels it changed. `destinations` and `wording` are kept as issued on purpose: they are the proof.
 */
export const MarketingConsentEvent = z.object({
	id: Id,
	consentId: Id,
	channels: z.array(OfferChannel).min(1).max(2),
	action: OfferAction,
	source: OfferSource,
	/** The address of each channel named, at that moment. */
	destinations: z.object({
		email: z.string().nullable().default(null),
		sms: z.string().nullable().default(null),
	}),
	wording: ConsentWording.nullable().default(null),
	/** Hashes only, never the raw values. */
	ipHash: z.string().nullable().default(null),
	userAgentHash: z.string().nullable().default(null),
	admin: OfferAdminNote.nullable().default(null),
	/** One row per request: a double tap or a retry writes one (unique). */
	requestKey: z.string().min(1).max(200).nullable().default(null),
	at: IsoDateTime,
});
export type MarketingConsentEvent = z.infer<typeof MarketingConsentEvent>;

/** Where the terms box was ticked. */
export const TermsSource = z.enum(['signup', 'activation']);
export type TermsSource = z.infer<typeof TermsSource>;

/** The versions of the Terms and Privacy pages a person agreed to (every save of a legal page is a new version). */
export const TermsVersions = z.object({
	terms: z.number().int().positive(),
	privacy: z.number().int().positive(),
});
export type TermsVersions = z.infer<typeof TermsVersions>;

/** `termsAcceptances`: add-only. The page versions are kept as issued on purpose: the proof of what was agreed. */
export const TermsAcceptance = z.object({
	id: Id,
	customerId: Id,
	at: IsoDateTime,
	termsVersion: z.number().int().positive(),
	privacyVersion: z.number().int().positive(),
	source: TermsSource,
	ipHash: z.string().nullable().default(null),
	/** One row per request (unique). */
	requestKey: z.string().min(1).max(200),
});
export type TermsAcceptance = z.infer<typeof TermsAcceptance>;

/* ---------------------------------------------------------------------------------------------- */
/* Shop: Account › Notifications                                                                  */
/* ---------------------------------------------------------------------------------------------- */

/** A client's key for one action, so a double tap or a retry is saved once. */
export const RequestKey = z.uuid();
export type RequestKey = z.infer<typeof RequestKey>;

/** One switch as the account page shows it: on or off, where it goes, since when and where it was last set. */
export const OfferSwitchView = z.object({
	on: z.boolean(),
	address: z.string().nullable(),
	since: IsoDateTime.nullable(),
	/** The source of the history row that set it ("at sign-up"), read live from the history; null before any change. */
	source: OfferSource.nullable(),
});
export type OfferSwitchView = z.infer<typeof OfferSwitchView>;

/** `GET /storefront/account/offers` (signed in): both switches; no record yet means both off. */
export const AccountOffersResponse = z.object({
	email: OfferSwitchView,
	sms: OfferSwitchView,
});
export type AccountOffersResponse = z.infer<typeof AccountOffersResponse>;

/**
 * `PUT /storefront/account/offers` (signed in, CSRF): one switch. The words saved are that row's
 * (`account_email` / `account_sms`); `wording.date` says which version the page showed (newest when left out).
 * `address` is the email or mobile the row showed: a yes is for that one. When the account has another by now nothing is
 * saved, and the answer shows the switches as they stand, for the address it has.
 */
export const AccountOffersUpdateRequest = z.object({
	channel: OfferChannel,
	on: z.boolean(),
	address: z.string().max(320).nullable().optional(),
	wording: ShownWording.optional(),
	requestKey: RequestKey.optional(),
});
export type AccountOffersUpdateRequest = z.infer<typeof AccountOffersUpdateRequest>;

/* ---------------------------------------------------------------------------------------------- */
/* Shop: the stop page (personal links in every offer email and SMS)                              */
/* ---------------------------------------------------------------------------------------------- */

/** The person's own signed link (`/offers?k=…`), as the page sends it back. Never an email or number in it. */
export const OffersLinkRequest = z.object({ token: z.string().min(10).max(600) });
export type OffersLinkRequest = z.infer<typeof OffersLinkRequest>;

/**
 * `POST /offers/link` (public, rate limited; opening changes nothing):
 * - `choose`: both channels on, the choice shows with the link's channel picked;
 * - `confirm`: only the link's channel is on (or a guest): no choice, just Confirm;
 * - `already_off`: the link's channel is off: "Offers by email are already off", with Turn back on.
 * A link for an address since changed, or a broken link, is refused `offers_link_invalid` ("This link no longer works").
 */
export const OffersLinkStatus = z.object({
	state: z.enum(['choose', 'confirm', 'already_off']),
	channel: OfferChannel,
	/** The address the link was sent to, part-hidden ("ri•••@example.com", "+91 ••••• •3210"). */
	maskedAddress: z.string(),
	guest: z.boolean(),
});
export type OffersLinkStatus = z.infer<typeof OffersLinkStatus>;

/** `POST /offers/stop`: Confirm on the stop page. Nothing stops on open; `scope` is the person's choice. */
export const OffersStopRequest = z.object({
	token: z.string().min(10).max(600),
	scope: z.enum(['channel', 'all']),
	requestKey: RequestKey.optional(),
	locale: ConsentLocale.optional(),
});
export type OffersStopRequest = z.infer<typeof OffersStopRequest>;

/** What stopped, and the signed Undo link that turns back on exactly that. */
export const OffersStopResult = z.object({
	stopped: z.array(OfferChannel),
	undoToken: z.string().nullable(),
});
export type OffersStopResult = z.infer<typeof OffersStopResult>;

/** `POST /offers/undo`: Undo on the done page (a new yes, in the Undo button's words). */
export const OffersUndoRequest = z.object({
	undoToken: z.string().min(10).max(600),
	requestKey: RequestKey.optional(),
	locale: ConsentLocale.optional(),
});
export type OffersUndoRequest = z.infer<typeof OffersUndoRequest>;

/** `POST /offers/resume`: "Turn back on" for a link whose channel is already off. */
export const OffersResumeRequest = z.object({
	token: z.string().min(10).max(600),
	requestKey: RequestKey.optional(),
	locale: ConsentLocale.optional(),
});
export type OffersResumeRequest = z.infer<typeof OffersResumeRequest>;

/** What Undo or Turn back on switched on again. */
export const OffersRestoreResult = z.object({ restored: z.array(OfferChannel) });
export type OffersRestoreResult = z.infer<typeof OffersRestoreResult>;

/* ---------------------------------------------------------------------------------------------- */
/* Shop: the newsletter for guests                                                                */
/* ---------------------------------------------------------------------------------------------- */

/** Where a person joins the newsletter. Each place shows, and saves, words of its own. */
export const NewsletterPlace = ConsentWordingKey.extract(['newsletter_box', 'newsletter_popup']);
export type NewsletterPlace = z.infer<typeof NewsletterPlace>;

/**
 * A newsletter box whose words staff wrote: the published revision of the Page Builder page it stood on, and its
 * section there. A revision never changes, so this names the exact words whatever was published since.
 */
export const NewsletterSectionRef = z.object({
	revisionId: Id.max(64),
	sectionId: z.string().min(1).max(40),
});
export type NewsletterSectionRef = z.infer<typeof NewsletterSectionRef>;

/**
 * `POST /newsletter/subscribe` (public, rate limited, CSRF). Signed in, the account's own email is used.
 *
 * The request names the words the page showed and never carries them: the place (the box when left out), then either
 * `wording.date`, the version of our own words (the newest when left out), or `section`, the box staff wrote (read for
 * the box only). The server finds the text itself.
 */
export const NewsletterSubscribeRequest = z.object({
	email: z.email().max(254).optional(),
	place: NewsletterPlace.optional(),
	wording: ShownWording.optional(),
	section: NewsletterSectionRef.optional(),
	locale: ConsentLocale.optional(),
	requestKey: RequestKey.optional(),
});
export type NewsletterSubscribeRequest = z.infer<typeof NewsletterSubscribeRequest>;

/**
 * `check_email`: the same answer for every address a guest types, so the box never tells anyone whether an address is
 * already on the list. `subscribed`: signed in, email offers are on at once (no email, no coupon).
 */
export const NewsletterSubscribeResult = z.object({ status: z.enum(['check_email', 'subscribed']) });
export type NewsletterSubscribeResult = z.infer<typeof NewsletterSubscribeResult>;

/** `POST /newsletter/confirm`: the confirm link's token, sent by the page after it opens. */
export const NewsletterConfirmRequest = z.object({ token: z.string().min(10).max(600) });
export type NewsletterConfirmRequest = z.infer<typeof NewsletterConfirmRequest>;

/** The welcome coupon as the confirmed page shows it, read from the coupon itself when the page opens. */
export const WelcomeCouponView = z.object({
	code: z.string(),
	kind: z.enum(['percentOff', 'amountOff', 'freeDelivery']),
	value: z.number().nonnegative(),
	capINR: z.number().nonnegative().nullable(),
	minOrderINR: z.number().nonnegative(),
	firstOrderOnly: z.boolean(),
	validUntil: IsoDateTime.nullable(),
});
export type WelcomeCouponView = z.infer<typeof WelcomeCouponView>;

/**
 * `confirmed`: "You're on the list" (email offers on from now). `already`: the link opened again within its days.
 * `coupon`: the welcome coupon offered now, or null. `couponEnded`: the email promised one that is no longer offered
 * ("The welcome coupon in our email has ended, but you're on the list."). A run-out link is refused
 * `newsletter_link_expired`; a broken one, or one made before the person turned email offers off,
 * `newsletter_link_invalid`.
 */
export const NewsletterConfirmResult = z.object({
	status: z.enum(['confirmed', 'already']),
	maskedEmail: z.string(),
	coupon: WelcomeCouponView.nullable(),
	couponEnded: z.boolean(),
});
export type NewsletterConfirmResult = z.infer<typeof NewsletterConfirmResult>;

/* ---------------------------------------------------------------------------------------------- */
/* Admin: the customer's Offers tab                                                               */
/* ---------------------------------------------------------------------------------------------- */

/** One switch on the admin tab: state, address, since when and how (the source of the row that set it). */
export const AdminOfferSwitchView = z.object({
	state: EmailOfferState,
	address: z.string().nullable(),
	since: IsoDateTime.nullable(),
	source: OfferSource.nullable(),
});
export type AdminOfferSwitchView = z.infer<typeof AdminOfferSwitchView>;

/** `GET /admin/customers/:id/offers` (customer.index): both switches and the history, newest first. */
export const AdminCustomerOffersResponse = z.object({
	email: AdminOfferSwitchView,
	sms: AdminOfferSwitchView,
	history: z.array(MarketingConsentEvent),
	total: z.number().int().nonnegative(),
});
export type AdminCustomerOffersResponse = z.infer<typeof AdminCustomerOffersResponse>;

export const AdminCustomerOffersQuery = z.object({
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type AdminCustomerOffersQuery = z.infer<typeof AdminCustomerOffersQuery>;

/** `POST /admin/customers/:id/offers/stop` (customer.update): staff can stop offers, never start them. */
export const AdminOffersStopRequest = z.object({
	channels: z.array(OfferChannel).min(1).max(2),
	how: OfferStopHow,
	note: z.string().trim().max(500).optional(),
	requestKey: RequestKey.optional(),
});
export type AdminOffersStopRequest = z.infer<typeof AdminOffersStopRequest>;

/* ---------------------------------------------------------------------------------------------- */
/* Refusals the shop turns into a toast or a page state                                           */
/* ---------------------------------------------------------------------------------------------- */

export const ConsentErrorCode = z.enum([
	/** A stop link for an address since changed, or a broken link: "This link no longer works". */
	'offers_link_invalid',
	/** An Undo for offers since changed again: nothing to undo. */
	'offers_undo_stale',
	/** Signed in, the newsletter box: the account's email was changed at that very moment. Trying again says yes for the new one. */
	'offers_address_changed',
	/** The newsletter confirm link ran out (7 days): "This link has run out". */
	'newsletter_link_expired',
	'newsletter_link_invalid',
	/** Signed in with no email on the account, or a guest who typed none. */
	'newsletter_no_email',
	/** A switch turned on for a channel the account has no address for. */
	'offers_no_address',
	/** Words the server does not know (a key or a date). */
	'consent_wording_unknown',
	/** Terms versions newer than the pages. */
	'terms_version_unknown',
]);
export type ConsentErrorCode = z.infer<typeof ConsentErrorCode>;

/* ---------------------------------------------------------------------------------------------- */
/* Offer SMS held until the promotional hours open                                                */
/* ---------------------------------------------------------------------------------------------- */

/**
 * Where a held offer SMS stands: waiting for the hours (`held`), taken by a run (`sending`), handed to the sender
 * (`sent`, whatever the provider answered), or not sent (`dropped`).
 */
export const HeldOfferSmsStatus = z.enum(['held', 'sending', 'sent', 'dropped']);
export type HeldOfferSmsStatus = z.infer<typeof HeldOfferSmsStatus>;

/** Why a held offer SMS was not sent when the hours opened. */
export const HeldOfferSmsDrop = z.enum([
	/** The person's SMS switch is off now, the mobile changed or is no longer proven, or the account is not active. */
	'no_consent',
	/** The event is gone or back in draft. */
	'event_not_published',
	/** The event ended or was cancelled before the hours opened. */
	'event_ended',
	/**
	 * No sending hours open for the number on any day searched: no rule in force, or no hours common to all its
	 * country's time zones (owner, 24 Dec 2026: send only while it is daytime in all of a country's zones).
	 */
	'no_promotional_hours',
	/** The number's country is not known, or the time zone table has no zone for it, so no window can be worked out. */
	'no_time_zone',
]);
export type HeldOfferSmsDrop = z.infer<typeof HeldOfferSmsDrop>;

/**
 * `heldOfferSms`: one offer SMS batched for the opening of its own sending window (owner, 23 Dec 2026: "Holding them
 * would be a small extra build. - do it."; 24 Dec 2026: each customer is put in a batch for their own next 9 AM). Every
 * offer SMS of a published event gets one row, due at once when the person's window is open, else when it next opens.
 * One row per event and person: the row's key is the key the send carries, so it is held once and sent at most once.
 * It keeps no phone number: at the send the person's record is read again, and the number, the links and every check
 * come from that moment.
 */
export const HeldOfferSms = z.object({
	id: Id,
	/** The send's own key (`event:<eventId>:sms:<consentRecordId>`); unique, and the outbox claims it at the send. */
	idempotencyKey: z.string().min(1),
	eventId: Id,
	consentRecordId: Id,
	/** When the person's sending window next opens (or the moment of Publish, when it was open then). */
	dueAt: IsoDateTime,
	/**
	 * The number's country and zones the row was batched by. Copied values, kept as issued on purpose: the window this
	 * send was batched for; refreshed only when the job finds the window shut at the send and batches the row again.
	 */
	country: SmsPlace.shape.country.default(null),
	timeZones: SmsPlace.shape.timeZones.default([]),
	status: HeldOfferSmsStatus,
	/** Sent: the sender's answer (the outbox status). Dropped: why. Null while waiting. */
	outcome: z.union([MessageOutboxStatus, HeldOfferSmsDrop]).nullable().default(null),
	/** The outbox row of the send, when it reached the sender. */
	outboxEntryId: z.string().nullable().default(null),
	createdAt: IsoDateTime,
	doneAt: IsoDateTime.nullable().default(null),
});
export type HeldOfferSms = z.infer<typeof HeldOfferSms>;
