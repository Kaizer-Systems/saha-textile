/** A sign-in code, a shopper's password-reset link or a staff member's. */
export type PendingAccountMessageKind = 'signin_code' | 'password_reset' | 'admin_password_reset';

/**
 * A code or a reset link somebody asked for and that has not been sent yet. It is written for every address alike,
 * before the request is answered; the account is looked up after the answer.
 *
 * The row is an ask, not a copy: it holds no code, no link and no account. The address is read once, by the send.
 */
export interface PendingAccountMessage {
	readonly id: string;
	readonly kind: PendingAccountMessageKind;
	/** The address, number or sign-in name as typed, sealed with a key only the server holds. */
	readonly sealedIdentifier: string;
	/** When it was asked for (database clock). */
	readonly askedAt: string;
	/** Never sent after this moment: the person has asked again by then, or given up. */
	readonly sendBy: string;
	/** Set once the sign-in checks the code this message carries, just before it is sent. */
	readonly preparedAt: string | null;
}

/**
 * The codes and reset links still to send, so an API copy that stops after answering loses none of them. Every time is
 * the database's own, and one copy at a time holds a message.
 */
export interface PendingAccountMessageRepository {
	/** Keeps a message, held for `holdMs` by the copy that is about to send it. */
	add(
		message: Pick<PendingAccountMessage, 'id' | 'kind' | 'sealedIdentifier'>,
		times: { sendWithinMs: number; holdMs: number },
	): Promise<PendingAccountMessage>;
	/** The oldest message no copy holds and that may still be sent, held for `holdMs` from now; null when none waits. */
	claimNext(holdMs: number): Promise<PendingAccountMessage | null>;
	markPrepared(id: string): Promise<void>;
	/** Sent, or nothing to send. */
	remove(id: string): Promise<void>;
}
