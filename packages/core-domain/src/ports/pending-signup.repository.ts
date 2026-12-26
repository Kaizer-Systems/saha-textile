/**
 * Storage for a signup that has been started but has not yet earned an account
 * (`DEC-SIGNUP-VERIFICATION`).
 *
 * The port exists so the SERVER owns what has been proven. Every method here reads or advances
 * state that the browser may ask about but never assert — which is the property that stops an
 * attacker verifying an address they control, then finalising on one they do not.
 *
 * ## A proof belongs to a VALUE, never to a record
 *
 * A record keeps its id while its values change, and two requests of one browser run at the same
 * moment. So whoever proved something names the value that was proved, and the write happens only
 * while the record still holds it, in ONE conditional write: `markVerified` for a code, `consume`
 * for the record as a whole. A method answering null means nothing was written and nothing was
 * proved, and the caller refuses; it never carries on with the record it read before. An adapter
 * that matches by id alone does not implement this port.
 *
 * ## A code is counted before it is sent
 *
 * Several presses arrive together, each having read the same count. `claimSend` counts one and only
 * one of them, in one conditional write, and only the caller that got the claim sends a message.
 */

export type PendingSignupOrigin = 'password' | 'google' | 'facebook';
export type PendingSignupFieldName = 'email' | 'phone';

export interface PendingSignupField {
	value: string | null;
	verified: boolean;
	/** Google's email only: asserted by the provider, so a form may not overwrite it. */
	locked: boolean;
	sends: number;
	lastSentAt: string | null;
}

export interface PendingSignup {
	id: string;
	sessionKey: string;
	origin: PendingSignupOrigin;
	email: PendingSignupField;
	phone: PendingSignupField;
	displayName: string | null;
	marketingOptIn: boolean;
	guestCartId: string | null;
	provider: 'google' | 'facebook' | null;
	providerSubject: string | null;
	createdAt: string;
	expiresAt: string;
	absoluteExpiresAt: string;
}

/** The values a sign-up has proved, named by whoever spends the record: at least one. */
export type ProvenSignupValues = { email: string; phone?: string } | { phone: string; email?: string };

export interface PendingSignupRepository {
	/**
	 * The sign-up this browser has open, or `pending` begun when it has none.
	 *
	 * What a second tab, or a page that was closed and opened again, begins with: the record comes
	 * back as it stands, so an address proved in one tab stays proved and a wait for the next code
	 * goes on. Of `pending`, only the name and the guest bag are written to an open record, and only
	 * when they are given. Its addresses are not: the caller compares them with what came back and
	 * sets the ones that differ (`setFieldValue`), which ends the proof of those alone.
	 *
	 * Two tabs that begin at the same moment get the same record. One past its `expiresAt` is not
	 * open, whether or not the store has swept it yet.
	 */
	open(pending: PendingSignup): Promise<PendingSignup>;

	/**
	 * Creates the pending signup for a browser session, REPLACING what it had open.
	 *
	 * For a sign-up that is another one altogether: a provider's round trip, which brings its own
	 * identity and address. One write carries everything it begins with, the verified identity and the
	 * address the provider asserts included, so no provider is ever tied to an address it did not name.
	 */
	start(pending: PendingSignup): Promise<PendingSignup>;

	findBySessionKey(sessionKey: string): Promise<PendingSignup | null>;

	/**
	 * Sets a field to ANOTHER value, clearing its verified flag.
	 *
	 * Clearing is what makes editing safe. Verification is bound to a VALUE, so a changed value
	 * is unverified by construction — the flag merely records what the server already knows. For the
	 * same reason the value it already holds changes nothing: the proof is about that very value.
	 *
	 * Null, with nothing written, when the field holds that value already, the record is gone or the
	 * field is locked: a provider's address is never overwritten, also not by a request that read the
	 * record before it was locked. The caller reads what is there now.
	 */
	setFieldValue(id: string, field: PendingSignupFieldName, value: string): Promise<PendingSignup | null>;

	/**
	 * Counts one send BEFORE it leaves, and slides the expiry: only while the field still holds `value`
	 * and has been sent to exactly `sendsBefore` times. Null when another press claimed this send, or the
	 * field or the record changed: the caller sends nothing.
	 */
	claimSend(
		id: string,
		field: PendingSignupFieldName,
		claim: { value: string; sendsBefore: number; sentAt: string; expiresAt: string },
	): Promise<PendingSignup | null>;

	/**
	 * Gives a claimed send back when nothing was sent (a limit refused it, or the channel is stopped):
	 * only while it is still the last one counted for that value.
	 */
	returnSend(
		id: string,
		field: PendingSignupFieldName,
		claim: { value: string; sendsBefore: number; lastSentBefore: string | null },
	): Promise<void>;

	/**
	 * Marks a field proven, only while it still holds `provenValue`, and slides the expiry.
	 *
	 * `provenValue` is the value the verified code was sent to. Null when the field holds another
	 * value by now (or the record is gone): the code proved nothing about what is there, and the
	 * caller refuses it.
	 */
	markVerified(
		id: string,
		field: PendingSignupFieldName,
		provenValue: string,
		expiresAt: string,
	): Promise<PendingSignup | null>;

	/**
	 * Single-use consumption: a finalised sign-up, or a sign-in to the account a code just proved.
	 *
	 * Returns the record and removes it atomically, so two submits cannot both mint an account
	 * from one proof. It is removed only while every field named in `proven` is verified AND still
	 * holds that value; otherwise null, and the record stays. Whatever the caller goes on to write
	 * or open comes from the record returned here, never from one read before.
	 */
	consume(id: string, proven: ProvenSignupValues): Promise<PendingSignup | null>;

	deleteBySessionKey(sessionKey: string): Promise<boolean>;
}
