import type { MarketingConsent, MarketingConsentEvent, OfferChannel, TermsAcceptance } from '@saha-textile/contracts';

import type { PageQuery, Paginated } from './pagination';
import type { TransactionContext } from './transaction-manager.port';

/**
 * A history row's request key was already written: the same request arrived twice (a double tap, a retry, two
 * servers). The caller treats it as done; the transaction that carried it wrote nothing.
 */
export class RepeatedConsentRequestError extends Error {
	constructor(readonly requestKey: string) {
		super('This consent request was already saved');
		this.name = 'RepeatedConsentRequestError';
	}
}

/**
 * A second record for one person lost the race for its unique key (customer or guest email). The caller reads the
 * record that won and applies its action to that one.
 */
export class ConsentRecordTakenError extends Error {
	constructor() {
		super('A consent record for this person already exists');
		this.name = 'ConsentRecordTakenError';
	}
}

/**
 * Marketing consent (`marketingConsents` + `marketingConsentEvents`; consent brief, approved 23 Dec 2026). One record
 * per person, one shared add-only history. A record and the history row that changed it are written together: inside
 * the caller's transaction, so neither is ever saved without the other.
 */
export interface MarketingConsentRepository {
	findById(id: string): Promise<MarketingConsent | null>;
	findByCustomer(customerId: string): Promise<MarketingConsent | null>;
	findByGuestEmail(email: string): Promise<MarketingConsent | null>;
	/**
	 * Writes the record (a new one when `isNew`) and, when given, its history row. A repeated request key throws
	 * `RepeatedConsentRequestError`; a new record whose person already has one throws `ConsentRecordTakenError`.
	 */
	save(
		record: MarketingConsent,
		event: MarketingConsentEvent | null,
		isNew: boolean,
		context?: TransactionContext,
	): Promise<void>;
	/** Removes a guest's record once it has joined a customer's (the history rows stay: they are the proof). */
	remove(id: string, context?: TransactionContext): Promise<void>;
	findEvent(id: string): Promise<MarketingConsentEvent | null>;
	/** The record's history, newest first (the admin's Offers tab). */
	listEvents(consentId: string, page: PageQuery): Promise<Paginated<MarketingConsentEvent>>;
	/** Senders: records with offers on for a channel, in id order, `limit` after `afterId`. */
	listOn(channel: OfferChannel, afterId: string | null, limit: number): Promise<MarketingConsent[]>;
}

/** Terms ticks (`termsAcceptances`), add-only. A repeated request key writes nothing: `RepeatedConsentRequestError`. */
export interface TermsAcceptanceRepository {
	append(row: TermsAcceptance, context?: TransactionContext): Promise<TermsAcceptance>;
	listForCustomer(customerId: string): Promise<TermsAcceptance[]>;
}
