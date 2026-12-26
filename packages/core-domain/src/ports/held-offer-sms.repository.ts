import type { HeldOfferSms, HeldOfferSmsDrop, MessageOutboxStatus, SmsPlace } from '@saha-textile/contracts';

/**
 * An offer SMS to batch: it starts waiting (`held`) with no outcome, due when the person's window next opens; or, with
 * `dropped`, it is recorded as dropped at once with that reason (no window can be worked out for the number, or the
 * event is over before the window opens).
 */
export type NewHeldOfferSms = Pick<
	HeldOfferSms,
	'id' | 'idempotencyKey' | 'eventId' | 'consentRecordId' | 'dueAt' | 'country' | 'timeZones' | 'createdAt'
> & { dropped?: HeldOfferSmsDrop };

/** How a held offer SMS ended: handed to the sender with its answer, or dropped with the reason. */
export type HeldOfferSmsEnd =
	| { status: 'sent'; outcome: MessageOutboxStatus; outboxEntryId: string | null; doneAt: string }
	| { status: 'dropped'; outcome: HeldOfferSmsDrop; outboxEntryId: null; doneAt: string };

/**
 * Offer SMS batched for the opening of each person's own sending window (`heldOfferSms`; owner, 23 and 24 Dec 2026).
 * Rows are kept after they end, as the record of what was held, sent and dropped.
 */
export interface HeldOfferSmsRepository {
	/**
	 * Holds these SMS, each waiting. A row whose key is already held (a second Publish run, a second copy) is left as it
	 * is: the key is unique, so each SMS is held once. Returns how many rows are new.
	 */
	hold(rows: readonly NewHeldOfferSms[]): Promise<number>;
	/**
	 * Takes one row to send now, in one conditional write, so two copies never take the same row: a held row due by
	 * `now`, or a row a stopped copy left `sending` more than `staleMs` ago (database clock), which is then sent again
	 * under the same key, so the outbox answers instead of a second SMS. Null when none is due.
	 */
	claimDue(now: Date, staleMs: number): Promise<HeldOfferSms | null>;
	/** Ends a row this run took (still `sending`); a row another copy took over and ended is left as it is. */
	finish(id: string, end: HeldOfferSmsEnd): Promise<void>;
	/**
	 * Puts a row this run took (still `sending`) back to wait for its window's next opening, with the place that window
	 * was worked out for: the window was shut at the send. A row another copy took over is left as it is.
	 */
	defer(id: string, next: { dueAt: string } & SmsPlace): Promise<void>;
}
