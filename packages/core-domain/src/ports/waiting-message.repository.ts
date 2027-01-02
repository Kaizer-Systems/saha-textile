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
}

/**
 * The messages still to send. Every time is the database's own clock, and one server copy at a time holds a message.
 */
export interface WaitingMessageRepository {
	/** Written in the step of the change (`context`), held for `holdMs` by the copy that sends it right after. */
	add(
		message: WaitingMessage,
		times: { sendWithinMs: number; holdMs: number },
		context: TransactionContext,
	): Promise<void>;
	/** The message of these kinds that waited longest, that no copy holds and that may still go; held for `holdMs`. */
	claimNext(kinds: readonly WaitingMessageKind[], holdMs: number): Promise<WaitingMessage | null>;
	/** Not now: looked at again after `ms`. */
	putOff(id: string, ms: number): Promise<void>;
	/** This copy could not finish it. Answers how often that happened, this time included. */
	couldNot(id: string): Promise<number>;
	/** Sent, or nothing left to send. */
	remove(id: string): Promise<void>;
	/** Which of these still wait to be sent. */
	stillWaiting(ids: readonly string[]): Promise<string[]>;
}
