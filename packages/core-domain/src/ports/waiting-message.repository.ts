import type { TransactionContext } from './transaction-manager.port';

/** What a waiting message is about. The service that writes a kind down also sends it. */
export type WaitingMessageKind =
	| 'order'
	| 'business_receipt'
	| 'admin_invite'
	| 'customer_activation'
	| 'contact_change'
	| 'newsletter_confirm'
	| 'question_answer'
	| 'payment_request'
	| 'gift_card'
	| 'invoice'
	/** Work for the image worker, which Redis takes to it. */
	| 'media_job';

/**
 * The names of stored files and the public addresses that a save leaves behind. They are kept as they were in that step, on
 * purpose: the record that named them has gone by then, or names others, so nothing could be read again. A stored file is
 * never renamed, and the worker asks the records once more, just before it deletes one, whether any of them names it.
 */
export interface WaitingFiles {
	readonly keys: readonly string[];
	readonly urls: readonly string[];
}

/**
 * A message that follows a change, written down in the change's own step and taken off once it is sent. It names the
 * record it is about and nothing of what the message says: no address, no amount, no text. Those are read when it is
 * sent, so nothing here is a copy that could fall behind.
 */
export interface WaitingMessage {
	/** The message's own place, the same from every server copy: `order:<id>:order_confirmed:2`. */
	readonly id: string;
	readonly kind: WaitingMessageKind;
	/** The order, receipt, invitation, person or question it is about. */
	readonly recordId: string;
	/** What else finds the message again, by id or name: the template, the parcel, the payment. */
	readonly about: Readonly<Record<string, string>>;
	/** Stored files to delete, and addresses the CDN is to forget (`media_job` alone). */
	readonly files?: WaitingFiles;
	/**
	 * Which request the row stands for (`media_job` alone). The same work asked for again later takes the same row with a
	 * request of its own, and whoever did the earlier one leaves it alone.
	 */
	readonly request?: string;
}

/** The row of one request for work. The worker that does it is given this and takes the row off once the work is done. */
export interface JobRow {
	readonly id: string;
	readonly request: string;
}

/** Work of one sort that failed as often as it is tried, all of it together. */
export interface StuckWork {
	/** What its rows say in `about`: the type of the work, and for a run over a photo why it is asked for. */
	readonly type: string;
	readonly reason: string | null;
	/** How many records it is about, each counted once, and since when the first of them. */
	readonly records: number;
	readonly since: string;
	/** The ones that are stuck longest, the longest first. */
	readonly first: readonly { readonly recordId: string; readonly since: string }[];
}

/**
 * The messages still to send. Every time is the database's own clock, and one server copy at a time holds a message.
 * With a `request`, a row that stands for another one by now is left as it is.
 */
export interface WaitingMessageRepository {
	/**
	 * Written in the step of the change (`context`), held for `holdMs` by the copy that sends it right after. Without an
	 * end (`sendWithinMs` null) it stays until somebody takes it off.
	 */
	add(
		message: WaitingMessage,
		times: { sendWithinMs: number | null; holdMs: number },
		context: TransactionContext,
	): Promise<void>;
	/**
	 * The message of these kinds that waited longest, that no copy holds and that may still go; held for `holdMs`. One that
	 * is only looked at again (`lookAgain`, `stuck`) is not among them, unless these are asked for (`seen`).
	 */
	claimNext(
		kinds: readonly WaitingMessageKind[],
		holdMs: number,
		which?: { seen: boolean },
	): Promise<WaitingMessage | null>;
	/**
	 * Not now, as what it tells has no answer yet: looked at again after `ms`. With `sendWithinMs` the time it has for
	 * being sent begins anew, so it stays for as long as the answer takes.
	 */
	putOff(id: string, ms: number, more?: { sendWithinMs?: number; request?: string }): Promise<void>;
	/** This copy could not finish it. Answers how often that happened, this time included. */
	couldNot(id: string, request?: string): Promise<number>;
	/** Somebody else has the work and takes the row off when it is done: looked at again after `ms`, behind the new ones. */
	lookAgain(row: JobRow, ms: number): Promise<void>;
	/** It failed as often as it is tried. The row stays, says why, and is looked at again after `ms`. */
	stuck(row: { readonly id: string; readonly request?: string }, reason: string, ms: number): Promise<void>;
	/** What is stuck, each sort with its first `named` records; the sort that is stuck longest comes first. */
	stuckWork(kind: WaitingMessageKind, named: number): Promise<StuckWork[]>;
	/** The messages of this kind that are stuck, at most `limit`, the one stuck longest first. */
	stuckMessages(kind: WaitingMessageKind, limit: number): Promise<{ message: WaitingMessage; since: string }[]>;
	/** Sent, or nothing left to send. */
	remove(id: string, request?: string): Promise<void>;
	/** Which of these still wait to be sent. */
	stillWaiting(ids: readonly string[]): Promise<string[]>;
}
