import type {
	ConsentWording,
	MarketingConsent,
	MarketingConsentEvent,
	OfferAction,
	OfferAdminNote,
	OfferChannel,
	OfferSource,
} from '@saha-textile/contracts';

/**
 * Marketing consent rules (consent brief, all 13 cards approved by the owner on 23 Dec 2026). Pure: the API reads the
 * record, asks these what changes, and writes the record and its one history row in the same transaction.
 *
 * - One record per person, with an email switch and an SMS switch, and one shared add-only history.
 * - Each action is one history row naming the channels it changed; an action that changes nothing writes nothing.
 * - Offers go only to people whose own yes for that channel is on, to the address they gave it for and have proven;
 *   offer SMS to a mobile of any country (owner, 24 Dec 2026: "Same goes for offer SMS as well, both to Indian and
 *   external countries"), each in its own country's sending window (`SmsSendWindow`).
 * - The cookie box's Marketing switch is never read for messages.
 */

/** How long a guest's unconfirmed newsletter request waits (and its confirm link works): 7 days. */
export const NEWSLETTER_CONFIRM_DAYS = 7;
const DAY_MS = 86_400_000;
const secondOf = (ms: number): number => Math.floor(ms / 1000);

/** A new record for a person with no yes or no yet: both switches off. */
export function emptyOfferRecord(
	subject: { customerId: string } | { guestEmail: string },
	id: string,
	now: string,
): MarketingConsent {
	return {
		id,
		customerId: 'customerId' in subject ? subject.customerId : null,
		guestEmail: 'guestEmail' in subject ? subject.guestEmail : null,
		email: { state: 'off', since: null, address: null, eventId: null },
		sms: { state: 'off', since: null, address: null, eventId: null },
		expireAt: null,
		createdAt: now,
		updatedAt: now,
	};
}

/** One action on a record: the channels it sets, to what, from where, in which words. */
export interface OfferChange {
	channels: readonly OfferChannel[];
	action: OfferAction;
	source: OfferSource;
	/** The address of each channel at that moment (the customer's email or mobile, a guest's email). */
	addresses: Partial<Record<OfferChannel, string | null>>;
	wording?: ConsentWording | null;
	/**
	 * Asked again in other words: a row of its own though the switch already stands so. A guest still waiting who joins
	 * once more from another place or in another language has both texts in the history, and confirms the newest.
	 */
	inOtherWords?: boolean;
	admin?: OfferAdminNote | null;
	ipHash?: string | null;
	userAgentHash?: string | null;
	requestKey?: string | null;
}

/** What an action writes: the record as it now is, and its one history row. */
export interface OfferChangeResult {
	record: MarketingConsent;
	event: MarketingConsentEvent;
}

/**
 * Applies one action. A channel already in the asked state at the same address is left out of the row, unless it is
 * asked again in other words; when nothing changes, nothing is written (null). An SMS switch has no waiting state: a
 * `waiting` action touches email only.
 *
 * The switches' state, since and eventId are copies of the newest history row for that channel, written in the same
 * transaction as the row; the address is the one the row names.
 */
export function applyOfferChange(
	current: MarketingConsent,
	change: OfferChange,
	ids: { eventId: string; now: string },
): OfferChangeResult | null {
	const changed: OfferChannel[] = [];
	const record: MarketingConsent = {
		...current,
		email: { ...current.email },
		sms: { ...current.sms },
		updatedAt: ids.now,
	};
	for (const channel of ['email', 'sms'] as const) {
		if (!change.channels.includes(channel)) continue;
		if (channel === 'sms' && change.action === 'waiting') continue;
		const address = change.addresses[channel] ?? null;
		const now = current[channel];
		if (now.state === change.action && now.address === address && !change.inOtherWords) continue;
		changed.push(channel);
		record[channel] = {
			state: change.action as never,
			since: ids.now,
			address,
			eventId: ids.eventId,
		};
	}
	if (!changed.length) return null;
	// A guest's record lives while it waits for the confirmation; a yes or a no keeps it.
	if (record.customerId === null) {
		record.expireAt =
			record.email.state === 'waiting'
				? new Date(Date.parse(ids.now) + NEWSLETTER_CONFIRM_DAYS * DAY_MS).toISOString()
				: null;
	}
	const event: MarketingConsentEvent = {
		id: ids.eventId,
		consentId: current.id,
		channels: changed,
		action: change.action,
		source: change.source,
		destinations: {
			email: changed.includes('email') ? record.email.address : null,
			sms: changed.includes('sms') ? record.sms.address : null,
		},
		wording: change.wording ?? null,
		ipHash: change.ipHash ?? null,
		userAgentHash: change.userAgentHash ?? null,
		admin: change.admin ?? null,
		requestKey: change.requestKey ?? null,
		at: ids.now,
	};
	return { record, event };
}

/**
 * A guest's waiting request asked again in the same words: the wait starts over (the record and its new confirm link
 * last 7 more days). Nothing else changes and no row is written: asking again is not a new yes.
 */
export function refreshGuestWait(current: MarketingConsent, now: string): MarketingConsent {
	return {
		...current,
		expireAt: new Date(Date.parse(now) + NEWSLETTER_CONFIRM_DAYS * DAY_MS).toISOString(),
		updatedAt: now,
	};
}

/**
 * Whether a channel's offers were turned off after a link was made: that link never turns them back on. Compared by the
 * second, so a stop in the same second as the link counts too: sending nothing is the safe side. A switch never touched,
 * or off since before the link, was not turned off after it.
 */
export function turnedOffSince(record: MarketingConsent, channel: OfferChannel, linkMadeAt: number): boolean {
	const { state, since } = record[channel];
	return state === 'off' && since !== null && secondOf(Date.parse(since)) >= secondOf(linkMadeAt);
}

/**
 * A confirmed guest signs up with the same email: the record joins the account in the sign-up transaction, keeping
 * email offers on (no separate subscriber list). The guest email moves into the account; the switch's address is the
 * account's email, which is the same address.
 */
export function joinGuestToAccount(guest: MarketingConsent, customerId: string, now: string): MarketingConsent {
	return { ...guest, customerId, guestEmail: null, expireAt: null, updatedAt: now };
}

/** Which channels have offers on. */
export function offersOn(record: MarketingConsent | null): { email: boolean; sms: boolean } {
	return { email: record?.email.state === 'on', sms: record?.sms.state === 'on' };
}

/** The account's facts an offer's destination is checked against. */
export interface OfferAccountFacts {
	email: string | null;
	emailVerified: boolean;
	phone: string | null;
	phoneVerified: boolean;
}

/**
 * Where an offer by this channel may go for this record, or null when it may not go at all: the switch is on, the
 * address it was given for is still the account's own and proven, whatever the mobile's country (its sending window is
 * checked apart). A guest (no account) has email only, at the confirmed address.
 */
export function offerDestination(
	record: MarketingConsent,
	channel: OfferChannel,
	account: OfferAccountFacts | null,
): string | null {
	const sw = record[channel];
	if (sw.state !== 'on' || !sw.address) return null;
	if (record.customerId === null) {
		return channel === 'email' && record.guestEmail === sw.address ? sw.address : null;
	}
	if (!account) return null;
	if (channel === 'email') return account.emailVerified && account.email === sw.address ? sw.address : null;
	return account.phoneVerified && account.phone === sw.address ? sw.address : null;
}

/**
 * The provider's last check before an offer leaves (`NotificationPort`): the record's switch for this channel is on
 * for exactly this address. Senders have already checked the account; this stops anything that slipped past them.
 */
export function offerAllowedTo(record: MarketingConsent | null, channel: OfferChannel, destination: string): boolean {
	if (!record) return false;
	const sw = record[channel];
	return sw.state === 'on' && sw.address === destination;
}

/** An email part-hidden for a page that needs no sign-in: "ri•••@example.com". */
export function maskEmail(email: string): string {
	const at = email.lastIndexOf('@');
	if (at < 1) return '•••';
	return `${email.slice(0, Math.min(2, at))}•••${email.slice(at)}`;
}

/** A mobile part-hidden: "+91 ••••• •3210" (the last four digits). */
export function maskPhone(phone: string): string {
	const digits = phone.replace(/\D/g, '');
	const prefix = phone.trim().startsWith('+') && digits.length > 10 ? `+${digits.slice(0, digits.length - 10)} ` : '';
	return `${prefix}••••• •${digits.slice(-4)}`;
}
