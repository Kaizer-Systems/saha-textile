import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import {
	isAccountEnterable,
	resendDelaySeconds,
	resolveSignupTarget,
	type CustomerAuthRepository,
	type CustomerRepository,
	type PendingSignup,
	type PendingSignupFieldName,
	type PendingSignupRepository,
	type ProvenSignupValues,
	type SignupResolution,
} from '@saha-textile/core-domain';
import type { PendingSignupState, SignupFieldState } from '@saha-textile/contracts';

import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { CountryOffer } from '../countries/country-offer';
import { CUSTOMER_AUTH_REPOSITORY, CUSTOMER_REPOSITORY, PENDING_SIGNUP_REPOSITORY } from '../infra/tokens';
import { AuthService } from './auth.service';

/**
 * The signup lifecycle (`DEC-SIGNUP-VERIFICATION`).
 *
 * Owns the pending record and nothing else: no HTTP, no cookies, no provider calls. The
 * controller decides what to answer; this decides what is TRUE.
 *
 * A proof belongs to a VALUE, never to the record (`PendingSignupRepository`). Two requests of one
 * browser run at the same moment, so the record read at the start of a request may hold another
 * address by the time the request writes. Every write that rests on a proof therefore names the
 * value it is about, and a write that matched nothing is a refusal, never a success with the record
 * read before.
 */

/** Sliding window, and the ceiling it may never slide past. */
const SLIDING_TTL_MS = 15 * 60_000;
const ABSOLUTE_TTL_MS = 30 * 60_000;

/** Sends per destination, per pending signup — the owner's 5 + 5. */
const MAX_SENDS_PER_FIELD = 5;

export type SignupRefusal =
	| 'signup_expired'
	| 'signup_incomplete'
	| 'signup_name_needed'
	| 'otp_send_limit_reached'
	| 'otp_just_sent'
	| 'otp_not_sent'
	| 'otp_invalid'
	| 'signup_identifier_taken'
	| 'account_not_accessible'
	| 'signup_identifier_conflict'
	| 'signup_no_existing_account';

export class SignupError extends Error {
	constructor(readonly code: SignupRefusal) {
		super(code);
		this.name = 'SignupError';
	}
}

@Injectable()
export class SignupService {
	constructor(
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Inject(PENDING_SIGNUP_REPOSITORY) private readonly pending: PendingSignupRepository,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		@Inject(CUSTOMER_AUTH_REPOSITORY) private readonly customerAuth: CustomerAuthRepository,
		private readonly auth: AuthService,
		@Inject(CountryOffer) private readonly countries: Pick<CountryOffer, 'refuseMobile'>,
	) {}

	/** A fresh opaque key for the `st_signup` cookie. Never derived from anything guessable. */
	newSessionKey(): string {
		return `psk_${randomUUID()}`;
	}

	/**
	 * Begins a sign-up, or goes on with the one this browser has open.
	 *
	 * The form begins with its first Verify, in whichever tab that is pressed. With one open, only what differs is
	 * written: another email or phone is a new proof to give, for that field alone, while the same one keeps its proof, the
	 * codes counted against it and the wait for the next.
	 *
	 * A provider's round trip brings its own identity and address, so it always begins anew; and a form that names
	 * another email than the open Google or Facebook sign-up is another sign-up too, never that identity with a
	 * different address.
	 *
	 * The phone is kept as the number read from what was typed. One that can't be read is refused, and a mobile of a
	 * country we don't offer by the country's name, before anything is written.
	 */
	async start(input: {
		sessionKey: string;
		origin: PendingSignup['origin'];
		email?: string;
		phone?: string;
		displayName?: string;
		marketingOptIn: boolean;
		guestCartId?: string | null;
		/** Google asserts its own address, so the form may not overwrite it. */
		emailPreVerified?: boolean;
		emailLocked?: boolean;
		/**
		 * The provider identity just verified. Written with the address it asserted, in one write, and never re-posted
		 * at finalisation: a client that could name its own provider subject could name somebody else's.
		 */
		identity?: { provider: 'google' | 'facebook'; subject: string };
	}): Promise<PendingSignup> {
		const now = Date.now();
		const asked: PendingSignup = {
			id: `psu_${randomUUID()}`,
			sessionKey: input.sessionKey,
			origin: input.origin,
			email: {
				value: input.email ? this.auth.normalizeEmail(input.email) : null,
				verified: input.emailPreVerified === true,
				locked: input.emailLocked === true,
				sends: 0,
				lastSentAt: null,
			},
			phone: {
				value: input.phone === undefined ? null : this.auth.phoneToSave(input.phone, 'phone'),
				verified: false,
				locked: false,
				sends: 0,
				lastSentAt: null,
			},
			displayName: input.displayName ?? null,
			marketingOptIn: input.marketingOptIn,
			guestCartId: input.guestCartId ?? null,
			provider: input.identity?.provider ?? null,
			providerSubject: input.identity?.subject ?? null,
			createdAt: new Date(now).toISOString(),
			expiresAt: new Date(now + SLIDING_TTL_MS).toISOString(),
			absoluteExpiresAt: new Date(now + ABSOLUTE_TTL_MS).toISOString(),
		};
		await this.refuseMobileNotOffered(asked.phone.value);
		if (asked.origin !== 'password') return this.pending.start(asked);

		let record = await this.pending.open(asked);
		const { email, phone } = asked;
		if (record.origin !== 'password' && email.value && email.value !== record.email.value)
			return this.pending.start(asked);
		for (const [field, value] of [
			['email', email.value],
			['phone', phone.value],
		] as const)
			if (value && value !== record[field].value) record = await this.setField(record, field, value);
		return record;
	}

	/**
	 * Loads the record and refuses once it has expired.
	 *
	 * Checked here rather than relying on the TTL index: Mongo's expiry sweep runs on its own
	 * schedule, so a record can outlive its `expiresAt` by up to a minute. Trusting deletion
	 * would make the window in which a stale proof still works a matter of background timing.
	 */
	async require(sessionKey: string | null): Promise<PendingSignup> {
		const record = await this.find(sessionKey);
		if (!record) throw new SignupError('signup_expired');
		return record;
	}

	/**
	 * The same lookup, for the caller who is ASKING rather than acting.
	 *
	 * `GET /auth/storefront/signup` renders whatever this returns, and having no signup in
	 * flight is its ordinary first answer — for anyone opening the registration page cold. A
	 * refusal there would make the screen treat its own happy path as an error, so absence is
	 * reported as absence and only the mutating routes go through `require`.
	 *
	 * Expiry is applied here for the reason given above: Mongo's TTL sweep runs on its own
	 * schedule, so a record can outlive its `expiresAt`, and a form must not be prefilled from
	 * proof the next write is going to refuse.
	 */
	async find(sessionKey: string | null): Promise<PendingSignup | null> {
		if (!sessionKey) return null;
		const record = await this.pending.findBySessionKey(sessionKey);
		if (!record) return null;
		if (Date.parse(record.expiresAt) <= Date.now()) return null;
		return record;
	}

	/**
	 * Throws away the signup in flight for this browser.
	 *
	 * Abandonment, not failure. Someone who opens the registration page, starts a social round
	 * trip and then navigates away has left; keeping their half-finished record alive means the
	 * next visit resumes a signup they no longer remember beginning — showing a stranger's
	 * address on a shared machine, and, for a social origin, a form with no password field and
	 * no explanation of why.
	 *
	 * The record already TTLs out, so this only makes the ending prompt. Silent when there is
	 * nothing to drop: the caller is saying "I am done", not asserting that a record exists.
	 */
	async discard(sessionKey: string | null): Promise<void> {
		if (!sessionKey) return;
		await this.pending.deleteBySessionKey(sessionKey);
	}

	/**
	 * Refuses a mobile of a country we don't offer ("We don't offer …"). A code already sent still proves its number, and a
	 * proved number still finishes its sign-up: the last page has no country to name.
	 */
	private async refuseMobileNotOffered(mobile: string | null): Promise<void> {
		if (mobile) await this.countries.refuseMobile(mobile, 'phone');
	}

	/** The sliding extension, clamped so activity can never push past the absolute ceiling. */
	private slide(record: PendingSignup): string {
		const wanted = Date.now() + SLIDING_TTL_MS;
		const ceiling = Date.parse(record.absoluteExpiresAt);
		return new Date(Math.min(wanted, ceiling)).toISOString();
	}

	async setField(record: PendingSignup, field: PendingSignupFieldName, rawValue: string): Promise<PendingSignup> {
		// A locked field is Google's asserted address. Refusing the edit protects a claim we did
		// not make and cannot re-verify.
		if (record[field].locked) return record;
		const value = field === 'email' ? this.auth.normalizeEmail(rawValue) : this.auth.phoneToSave(rawValue, 'phone');
		if (field === 'phone') await this.refuseMobileNotOffered(value);
		// Nothing written: it holds this value already, a provider locked the field meanwhile, or the record is gone. Read
		// again, the answer is what the server holds now, or that the sign-up has ended.
		return (await this.pending.setFieldValue(record.id, field, value)) ?? this.require(record.sessionKey);
	}

	/**
	 * Sends a code, or declines to. A field that is proved already gets none: there is nothing left to prove, and the
	 * answer shows it as verified.
	 *
	 * Signup ALWAYS dispatches when it dispatches at all: ownership is exactly what is in
	 * question, so there is no account to check against and nothing to save by skipping.
	 *
	 * The record's own budget and backoff pace one honest person. They are not the control on cost:
	 * whoever starts another sign-up gets another record. That control is `reserveCodeSend`, which
	 * counts the address, the caller and the shop, none of them kept in the browser.
	 *
	 * Everything is counted BEFORE the message leaves. Presses sent together all read the same record;
	 * one of them claims the send and the others are told a code was just sent. What was counted against
	 * the address, the caller and the shop is given back only when nothing left. The refusals never say whether the address has an account:
	 * a code goes to every address alike.
	 *
	 * A mobile whose country was put on Settings › Countries we don't offer after it was typed is refused before anything is
	 * counted: no SMS goes there, so none is asked for or paid for.
	 */
	async requestOtp(record: PendingSignup, field: PendingSignupFieldName, ip: string): Promise<PendingSignup> {
		const { value, verified, sends, lastSentAt } = record[field];
		if (!value) throw new SignupError('otp_invalid');
		if (verified) return record;
		if (field === 'phone') await this.refuseMobileNotOffered(value);
		if (sends >= MAX_SENDS_PER_FIELD) throw new SignupError('otp_send_limit_reached');
		if (lastSentAt && Date.now() - Date.parse(lastSentAt) < resendDelaySeconds(sends) * 1000)
			throw new SignupError('otp_just_sent');

		const channel = field === 'email' ? 'email' : 'sms';
		const claimed = await this.pending.claimSend(record.id, field, {
			value,
			sendsBefore: sends,
			sentAt: new Date().toISOString(),
			expiresAt: this.slide(record),
		});
		if (!claimed) {
			await this.require(record.sessionKey);
			throw new SignupError('otp_just_sent');
		}
		const nothingSent = () =>
			this.pending.returnSend(record.id, field, { value, sendsBefore: sends, lastSentBefore: lastSentAt });

		const budget = await this.auth.reserveCodeSend({ destination: value, ip, signUpChannel: channel });
		if (!budget.decision.allowed) {
			await nothingSent();
			throw new SignupError('otp_send_limit_reached');
		}
		const outcome = await this.auth.issueOtp({ identifier: value, purpose: 'register', channel });
		if (outcome !== 'sent') {
			// A send the provider was asked for stays counted: it may have cost, and may even arrive. The page still says
			// that the code did not go, and offers to send it again.
			if (outcome === 'notTried') await budget.giveBack();
			await nothingSent();
			throw new SignupError('otp_not_sent');
		}
		return claimed;
	}

	/**
	 * Verifies a code and reports what proving control revealed.
	 *
	 * The disclosure rule lives here. Before this point nothing is said about whether an address
	 * is registered; after it the caller has PROVEN control, so telling them is safe — and it is
	 * the only way the flow can offer "sign in instead" rather than failing at the end.
	 *
	 * The code proves the value it was sent to and nothing else. When the field was changed while the
	 * code was being checked, nothing is marked and the code is refused like a wrong one.
	 */
	async verifyOtp(
		record: PendingSignup,
		field: PendingSignupFieldName,
		code: string,
		ip: string,
	): Promise<{ record: PendingSignup; existingCustomerId: string | null; accountUsable: boolean }> {
		const state = record[field];
		if (!state.value) throw new SignupError('otp_invalid');

		const result = await this.auth.tryOtp({ identifier: state.value, purpose: 'register', code, ip });
		if (!result) throw new SignupError('otp_invalid');

		const updated = await this.pending.markVerified(record.id, field, state.value, this.slide(record));
		if (!updated) throw new SignupError('otp_invalid');
		const owner = await this.ownerOf(field, state.value);

		if (!owner) return { record: updated, existingCustomerId: null, accountUsable: true };

		const customer = await this.customers.findById(owner);
		const usable = customer ? isAccountEnterable(customer.status) : false;
		return { record: updated, existingCustomerId: owner, accountUsable: usable };
	}

	/**
	 * Who, if anybody, already owns these values — decided while the proof is still SPENDABLE.
	 *
	 * Separate from `consume` on purpose. Both refusals this can produce, `conflict` and
	 * `existing`, were knowable before anything was spent, yet used to be raised after: somebody
	 * proved an email and a phone, was told the address was taken, and had to begin again from
	 * an empty form because the one-shot record was already gone. Answering first costs one
	 * lookup and leaves the record — and its cookie — intact, so they can correct the field and
	 * re-verify just that one.
	 *
	 * This is a courtesy, NOT the decision. It cannot close the window between reading and
	 * writing, so the unique index remains the arbiter and its refusal arrives as
	 * `DuplicateIdentifierError`.
	 */
	async resolve(record: PendingSignup): Promise<SignupResolution> {
		if (!record.email.verified || !record.phone.verified) throw new SignupError('signup_incomplete');

		const [emailOwnerId, phoneOwnerId] = await Promise.all([
			this.ownerOf('email', record.email.value),
			this.ownerOf('phone', record.phone.value),
		]);

		return resolveSignupTarget({ emailOwnerId, phoneOwnerId });
	}

	/**
	 * Spends the proof of both fields, once: what creating an account takes.
	 *
	 * Atomic read-and-delete, so two submits racing one record cannot both mint an account: the
	 * loser is told the signup expired, which is true from where it is standing. The record goes
	 * only while both fields are verified and hold the values that were checked. Every identifier
	 * the caller goes on to write comes from the record RETURNED here — never from the request,
	 * which is why `FinaliseSignupRequest` carries none.
	 */
	async consume(record: PendingSignup): Promise<PendingSignup> {
		return this.spend(record, { email: provenValue(record, 'email'), phone: provenValue(record, 'phone') });
	}

	/** Spends the proof of ONE field, once: what opening the account that field belongs to takes. */
	async consumeField(record: PendingSignup, field: PendingSignupFieldName): Promise<PendingSignup> {
		const value = provenValue(record, field);
		return this.spend(record, field === 'email' ? { email: value } : { phone: value });
	}

	private async spend(record: PendingSignup, proven: ProvenSignupValues): Promise<PendingSignup> {
		const consumed = await this.pending.consume(record.id, proven);
		if (consumed) return consumed;
		// Another press spent it, or one of the values changed after it was checked: then the record is still there and
		// what it holds now has to be verified first.
		await this.require(record.sessionKey);
		throw new SignupError('signup_incomplete');
	}

	/**
	 * The customer that owns a value this signup has PROVEN, or null.
	 *
	 * Refuses an unproven field outright: this is what lets `sign-in-existing` open an account on
	 * the strength of a signup code, and without the verified flag it would be a way to sign in to
	 * somebody else's account just by typing their address.
	 */
	async provenOwner(record: PendingSignup, field: PendingSignupFieldName): Promise<string | null> {
		if (!record[field].verified) throw new SignupError('signup_incomplete');
		return this.ownerOf(field, record[field].value);
	}

	private async ownerOf(field: PendingSignupFieldName, value: string | null): Promise<string | null> {
		if (!value) return null;
		const found =
			field === 'email'
				? await this.customerAuth.findAuthStateByEmail(this.auth.normalizeEmail(value))
				: await this.customers.findByPhone(value);
		return found?.id ?? null;
	}

	/** The browser-facing projection: what to render, never what the server is holding it to. */
	toState(record: PendingSignup): PendingSignupState {
		const field = (name: PendingSignupFieldName): SignupFieldState => {
			const state = record[name];
			const remaining = Math.max(0, MAX_SENDS_PER_FIELD - state.sends);
			const waitSeconds = resendDelaySeconds(state.sends);
			const readyAt = state.lastSentAt ? Date.parse(state.lastSentAt) + waitSeconds * 1000 : 0;
			return {
				value: state.value,
				verified: state.verified,
				locked: state.locked,
				sendsRemaining: remaining,
				resendAvailableAt: readyAt > Date.now() ? new Date(readyAt).toISOString() : null,
				codeSent: state.sends > 0,
			};
		};

		return {
			origin: record.origin,
			email: field('email'),
			phone: field('phone'),
			displayName: record.displayName,
			complete: record.email.verified && record.phone.verified,
			expiresAt: record.expiresAt,
		};
	}
}

/** The value of a field a code (or a provider) has proved; refused while it is not. */
function provenValue(record: PendingSignup, field: PendingSignupFieldName): string {
	const { value, verified } = record[field];
	if (!value || !verified) throw new SignupError('signup_incomplete');
	return value;
}
