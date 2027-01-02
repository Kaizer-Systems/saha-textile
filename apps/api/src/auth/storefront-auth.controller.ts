import { randomUUID } from 'node:crypto';

import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	HttpStatus,
	Inject,
	Logger,
	Optional,
	Param,
	Post,
	Req,
	Res,
	UnauthorizedException,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	ActivateCustomerRequest,
	ActivationReadRequest,
	type ActivationReadResponse,
	type AuthSession,
	type AuthSessionResponse,
	type CustomerAuthState,
	type EmailVerificationResult,
	EmailOtpRequest,
	EmailOtpVerifyRequest,
	EmailVerificationRequest,
	type GenericAcceptedResponse,
	PasswordForgotRequest,
	PasswordLoginRequest,
	PasswordResetRequest,
	SetPasswordRequest,
	FinaliseSignupRequest,
	type SignupField,
	SignupOtpRequestBody,
	SignupOtpVerifyRequest,
	SignupSignInExistingRequest,
	type PendingSignupResponse,
	type PendingSignupState,
	type SignupOtpVerifyResponse,
	StartSignupRequest,
	FacebookVerifyRequest,
	GoogleVerifyRequest,
	OAuthStartRequest,
	ConnectIdentityRequest,
	DisconnectIdentityRequest,
	type LoginMethodsResponse,
	StepUpRequestBody,
	type OAuthStartResponse,
	type OAuthVerifyResponse,
	UpdateSignupFieldRequest,
	type SessionListResponse,
	type SessionNoticeResponse,
	type SessionRevokeResponse,
} from '@saha-textile/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { CartService } from '../cart/cart.service';
import { cookieNames, sessionCookieOptions } from '../common/cookies';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { requestedLocale } from '../catalog/catalog-locale';
import { englishNameOrNothing } from './english-name';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { LanguageStore } from '../languages/language-store';
import { TRANSACTION_MANAGER } from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';
import { AuthService, codeChannelOf } from './auth.service';
import { Principal } from './ownership';
import { domainRefusal } from './domain-refusal';
import { assertPasswordAcceptable } from './password-policy';
import {
	DuplicateIdentifierError,
	mayRemoveCredential,
	stepUpMethodFor,
	type PendingSignup,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { MarketingConsentService } from '../consent/marketing-consent.service';
import { consentMeta } from '../consent/request-meta';
import { ActivationService } from './activation.service';
import { OAuthIdentityConflictError, OAuthService, OAuthStateInvalidError } from './oauth.service';
import { SignupError, SignupService } from './signup.service';
import { tooManyRequests } from './rate-limit-response';
import { RotatesSession } from './refresh-reuse.guard';
import { type AuthenticatedPrincipal, Audience, IdentityProbe, Public } from './session.guard';
import { SessionService, sessionCookieSeconds } from './session.service';

/**
 * The one response every enumeration-sensitive endpoint returns.
 *
 * Owner lock: OTP requests and forgotten-password requests answer identically whether or
 * not the account exists. Anything that varies — status code, body, or which field is
 * named — turns the endpoint into a directory of registered customers.
 */
const ACCEPTED: GenericAcceptedResponse = {
	message: 'If the details are correct, we have sent you an email.',
};

@ApiTags(API_TAGS.auth)
@Controller('auth/storefront')
@Audience('storefront')
export class StorefrontAuthController {
	private readonly logger = new Logger(StorefrontAuthController.name);

	constructor(
		private readonly auth: AuthService,
		private readonly sessions: SessionService,
		private readonly carts: CartService,
		private readonly signup: SignupService,
		private readonly oauth: OAuthService,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		private readonly languages: LanguageStore,
		/** The terms row and the offers box at sign-up (consent brief, 23 Dec 2026). */
		@Optional() @Inject(MarketingConsentService) private readonly consents: MarketingConsentService | null = null,
		/** Activation and the "verify your email" link, under the owner's link rules. */
		@Optional() @Inject(ActivationService) private readonly activation: ActivationService | null = null,
	) {}

	/**
	 * What the person typed to say who they are.
	 *
	 * Email and phone are both login credentials now, and both are verified before an account
	 * exists — so either identifies its owner as well as the other. Emails are lowercased. A
	 * phone goes on as it was typed: `AuthService` reads the number from it wherever it counts,
	 * sends or looks for one, and needs the text as well, for an account saved with it.
	 *
	 * `email` is still accepted so an older client keeps working, and `identifier` wins when
	 * both arrive — a caller must not be able to steer the lookup by claiming a value is one
	 * kind rather than the other.
	 */
	private identifierOf(body: { identifier?: string; email?: string }): string {
		const raw = (body.identifier ?? body.email ?? '').trim();
		return raw.includes('@') ? this.auth.normalizeEmail(raw) : raw;
	}

	/** Reads the `st_signup` cookie that ties an in-progress signup to this browser. */
	private signupKey(request: FastifyRequest): string | null {
		return request.cookies?.[cookieNames(this.config).signup] ?? null;
	}

	/**
	 * Every signup refusal becomes a 400 carrying a STABLE code.
	 *
	 * Deliberately not varied by HTTP status. `signup_identifier_taken` is only ever reached
	 * after proof of control, but a status code is the easiest thing for a caller to probe, so
	 * every refusal on this surface looks alike from the outside and differs only in a code the
	 * screen reads.
	 */
	private refuse(error: unknown): never {
		if (error instanceof OAuthStateInvalidError) {
			throw domainRefusal('oauth_state_invalid', 'Sign-in could not be completed');
		}
		if (error instanceof OAuthIdentityConflictError) {
			throw domainRefusal('oauth_identity_conflict', 'That account is already connected to a different customer');
		}
		if (error instanceof Error && error.name === 'OAuthProviderUnavailableError') {
			throw domainRefusal('oauth_provider_unavailable', 'Sign-in is unavailable');
		}
		// Verification failures name their reason for the LOG and never for the caller: somebody
		// who learns why a token was rejected learns how to build a better one.
		if (error instanceof Error && error.name === 'OAuthTokenInvalidError') {
			throw domainRefusal('oauth_token_invalid', 'Sign-in could not be completed');
		}
		if (error instanceof SignupError) {
			throw domainRefusal(error.code, 'Signup could not be completed');
		}
		/**
		 * The unique index refused, so somebody else took the address between the pre-check and
		 * the write. That is the same fact `signup_identifier_taken` already describes, and the
		 * caller cannot act on the difference — so it is reported identically rather than as the
		 * 500 a raw driver error would have produced.
		 */
		if (error instanceof DuplicateIdentifierError) {
			throw domainRefusal('signup_identifier_taken', 'Signup could not be completed');
		}
		throw error;
	}

	/**
	 * Merge a proven guest cart into the account's, then drop `st_guest`.
	 *
	 * The cookie is the only way to the guest's cart, so it goes only once the store has answered: after a merge that
	 * failed the browser keeps it, and the next read of the bag or renewal of the session tries again. It lives no longer
	 * than the session's own cookies then, so a bag that waits for this person never outlives their session in this
	 * browser. A token that opens no cart any more (unknown, or merged before) is an answer too, and loses its cookie.
	 *
	 * Never fatal. Every call site reaches this AFTER the session has been established and its
	 * cookies written, so a failing merge would answer 500 to somebody who is, in fact, signed
	 * in — and at signup, to somebody whose account was just created. Losing a basket merge is a
	 * bad afternoon; being told your brand-new account failed to exist is worse, and untrue.
	 *
	 * Handled here rather than at each call site so a future one inherits it, and logged rather
	 * than swallowed so a systematic failure is still visible.
	 */
	private async adoptGuestCart(session: AuthSession, request: FastifyRequest, reply: FastifyReply): Promise<void> {
		const name = cookieNames(this.config).guest;
		const guestToken = request.cookies?.[name] ?? null;
		try {
			await this.carts.mergeGuestCartForUser(session.userId, guestToken);
		} catch (error) {
			this.logger.warn(`Guest cart merge failed for ${session.userId}: ${(error as Error).message}`);
			if (guestToken)
				void reply.setCookie(
					name,
					guestToken,
					sessionCookieOptions(this.config, sessionCookieSeconds(session)),
				);
			return;
		}
		if (guestToken) this.dropGuestCart(reply);
	}

	/**
	 * The same at a sign-in, where the browser may still hold the cookies of an earlier session that ended without its
	 * renewal: a bag left beside them belongs to that session's person. It joins when the same person signs in again, and
	 * goes out of reach for anybody else.
	 */
	private async adoptGuestCartAtSignIn(
		session: AuthSession,
		request: FastifyRequest,
		reply: FastifyReply,
	): Promise<void> {
		const names = cookieNames(this.config);
		if (request.cookies?.[names.guest] && request.cookies[names.refresh]) {
			const before = await this.sessions.findByRefreshCookie(request).catch(() => null);
			if (before?.userId !== session.userId) return this.dropGuestCart(reply);
		}
		return this.adoptGuestCart(session, request, reply);
	}

	private dropGuestCart(reply: FastifyReply): void {
		void reply.setCookie(cookieNames(this.config).guest, '', sessionCookieOptions(this.config, 0));
	}

	/** The guest cart of a browser that is signed in. A guest who was never signed in keeps theirs, so it answers none. */
	private leftGuestCart(request: FastifyRequest): string | undefined {
		const names = cookieNames(this.config);
		const signedIn = request.cookies?.[names.refresh] ?? request.cookies?.[names.access];
		return signedIn ? request.cookies?.[names.guest] : undefined;
	}

	/**
	 * The signup in flight for this browser, or nothing.
	 *
	 * The keystone the social flow was missing. A Google or Facebook round trip leaves a fully
	 * populated pending record here — a verified, locked email, a display name, the provider
	 * subject — and then hands the browser back to the registration page. Without this route
	 * that page had no way to ask what the server was already holding, so it rendered an empty
	 * form: no prefill, a password field a social origin does not need, and an invitation to
	 * re-type an address Google had just asserted. Nothing was lost. Nothing could be read.
	 *
	 * Public, and safe to be: it answers only for the browser presenting the `st_signup` cookie,
	 * which is httpOnly and opaque, and it discloses nothing about whether any of those values
	 * belong to an existing account. That question still has to be earned with an OTP.
	 *
	 * Answers 200 with `pending: null` rather than 404 when there is nothing in flight, because
	 * for anybody opening the page cold that is the ordinary case, not a failure.
	 */
	/** The sign-in page's "we signed everyone out on …" line (Release Path brief, 2026-11-23). */
	@Get('session-notice')
	@Public()
	@ApiOperation({
		operationId: 'getCustomerSessionNotice',
		summary: 'Whether this browser was signed out when everyone was, after a key leak',
	})
	async sessionNotice(@Req() request: FastifyRequest): Promise<SessionNoticeResponse> {
		return { signedOutAt: await this.sessions.signedOutNotice(request) };
	}

	@Get('signup')
	@Public()
	@ApiOperation({
		operationId: 'getCustomerSignup',
		summary: 'The signup in flight for this browser, or null',
	})
	async currentSignup(@Req() request: FastifyRequest): Promise<PendingSignupResponse> {
		const record = await this.signup.find(this.signupKey(request));
		return { pending: record ? this.signup.toState(record) : null };
	}

	/**
	 * Abandons the signup in flight, and clears the cookie that pointed at it.
	 *
	 * Called when the registration screen is LEFT without finishing. A reload is not leaving —
	 * the browser keeps the cookie and the record is still there to be read back — so this is
	 * driven by an in-app navigation away, never by page teardown.
	 *
	 * Answers 204 whether or not anything was there to drop. The caller is stating that it is
	 * done, not asserting that a record exists, and a refusal would tell an unauthenticated
	 * caller whether a given `st_signup` value is live.
	 */
	@Delete('signup')
	@Public()
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({
		operationId: 'discardCustomerSignup',
		summary: 'Abandon the signup in flight for this browser',
	})
	async discardSignup(
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<void> {
		await this.signup.discard(this.signupKey(request));
		this.signupIsOver(reply);
	}

	@Post('signup/start')
	@Public()
	@ApiOperation({
		operationId: 'startCustomerSignup',
		summary: 'Begin a signup; no account exists until email and phone are verified',
	})
	async startSignup(
		@Body(new ZodValidationPipe(StartSignupRequest)) body: StartSignupRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<PendingSignupState> {
		/**
		 * This route REPLACED `POST /auth/storefront/register`, which created an account from an
		 * email and a password with no verification at all. Shipping the verified flow beside it
		 * would have left the unverified door open next to the locked one, and an attacker uses
		 * whichever door opens.
		 *
		 * Limited per caller only, so nobody fills the collection. Not on the address, because nothing
		 * here reveals anything about one, and a limit on it would let a stranger use up somebody
		 * else's. The cost controls live on the SEND.
		 */
		const limit = await this.auth.consumeRateLimit('storefront_register', { ip: request.ip });
		if (!limit.allowed) throw tooManyRequests(limit, reply);

		const sessionKey = this.signupKey(request) ?? this.signup.newSessionKey();
		try {
			// A second tab's first Verify goes on with the sign-up the first tab has open.
			const record = await this.signup.start({
				sessionKey,
				origin: 'password',
				email: body.email,
				phone: body.phone,
				displayName: body.displayName,
				marketingOptIn: body.marketingOptIn,
				guestCartId: body.guestCartId ?? null,
			});

			// httpOnly: a script that could read this could resume somebody else's half-finished signup.
			void reply.setCookie(cookieNames(this.config).signup, sessionKey, sessionCookieOptions(this.config, 1800));
			return this.signup.toState(record);
		} catch (error) {
			return this.refuse(error);
		}
	}

	@Post('signup/field')
	@Public()
	@ApiOperation({ operationId: 'updateCustomerSignupField', summary: 'Set an email or phone, clearing its proof' })
	async updateSignupField(
		@Body(new ZodValidationPipe(UpdateSignupFieldRequest)) body: UpdateSignupFieldRequest,
		@Req() request: FastifyRequest,
	): Promise<PendingSignupState> {
		try {
			const record = await this.signup.require(this.signupKey(request));
			return this.signup.toState(await this.signup.setField(record, body.field, body.value));
		} catch (error) {
			return this.refuse(error);
		}
	}

	@Post('signup/otp/request')
	@Public()
	@ApiOperation({ operationId: 'requestCustomerSignupOtp', summary: 'Send a code to a pending email or phone' })
	async requestSignupOtp(
		@Body(new ZodValidationPipe(SignupOtpRequestBody)) body: SignupOtpRequestBody,
		@Req() request: FastifyRequest,
	): Promise<PendingSignupState> {
		try {
			const record = await this.signup.require(this.signupKey(request));
			return this.signup.toState(await this.signup.requestOtp(record, body.field, request.ip));
		} catch (error) {
			return this.refuse(error);
		}
	}

	@Post('signup/otp/verify')
	@Public()
	@ApiOperation({
		operationId: 'verifyCustomerSignupOtp',
		summary: 'Verify a code; discloses an existing account only once control is proven',
	})
	async verifySignupOtp(
		@Body(new ZodValidationPipe(SignupOtpVerifyRequest)) body: SignupOtpVerifyRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<SignupOtpVerifyResponse> {
		// The same two limits as every other code: the caller's here, the address's in `tryOtp`.
		const limit = await this.auth.checkRateLimit('otp_verify', { ip: request.ip });
		if (!limit.allowed) throw tooManyRequests(limit, reply);
		try {
			const record = await this.signup.require(this.signupKey(request));
			const result = await this.signup.verifyOtp(record, body.field, body.code, request.ip);
			return {
				state: this.signup.toState(result.record),
				// Safe to answer now, and ONLY now: the caller just proved they control this address.
				existingAccount: result.existingCustomerId !== null,
				accountUsable: result.accountUsable,
			};
		} catch (error) {
			return this.refuse(error);
		}
	}

	/**
	 * Signs in to the account a signup code has just shown to be the caller's.
	 *
	 * `DEC-SIGNUP-VERIFICATION`: once a code proves control of an address that already has an
	 * account, "sign-in is granted directly, because the OTP already served as the proof". The proof
	 * is the very one `login/email-otp/verify` would accept, so this grants nothing that path would
	 * not — it only spares the person a second code (an SMS, for a phone) to say it again.
	 *
	 * Everything comes from the pending record: the value, its verified flag, and therefore its
	 * owner. The request names only which field. The record is consumed, so the proof opens one
	 * session once, and NOTHING else from the abandoned signup reaches the account — not the other
	 * field's value, not a provider identity. Connecting a provider stays behind step-up.
	 *
	 * The proof is spent in the step that saves the session: after a stop the person is signed in, or
	 * presses again with the same proof. The account opened is the one that holds the value of the
	 * record that was SPENT, looked up after spending it; should the address have moved to another
	 * account since the first lookup, neither is opened and the proof stays.
	 */
	@Post('signup/sign-in-existing')
	@Public()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({
		operationId: 'signInFromCustomerSignup',
		summary: 'Sign in to the existing account a signup code just proved',
	})
	async signInFromSignup(
		@Body(new ZodValidationPipe(SignupSignInExistingRequest)) body: SignupSignInExistingRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<AuthSessionResponse> {
		try {
			const record = await this.signup.require(this.signupKey(request));
			const user = await this.accountOpenedBy(record, body.field);

			const { session } = await this.sessions.establish({
				user: { id: user.id, role: null, tokenVersion: user.tokenVersion, permissionsVersion: 0 },
				audience: 'storefront',
				request,
				reply,
				// Signup carries no "remember me", and finalisation keeps the long session; a person
				// who just proved an address on this browser plainly intends to keep using it.
				persistent: true,
				alongside: async () => {
					const spent = await this.signup.consumeField(record, body.field);
					const owner = await this.accountOpenedBy(spent, body.field);
					if (owner.id !== user.id) throw new SignupError('account_not_accessible');
				},
			});
			this.signupIsOver(reply);
			await this.adoptGuestCartAtSignIn(session, request, reply);

			return {
				user: await this.auth.publicCustomer(user.id),
				session: {
					audience: session.audience,
					expiresAt: session.expiresAt,
					refreshExpiresAt: session.absoluteExpiresAt,
				},
			};
		} catch (error) {
			return this.refuse(error);
		}
	}

	/** The sign-up's cookie goes once its record has gone. */
	private signupIsOver(reply: FastifyReply): void {
		void reply.setCookie(cookieNames(this.config).signup, '', sessionCookieOptions(this.config, 0));
	}

	/** The account a proven sign-up value opens. The same rule as a one-time-code login: only an active one. */
	private async accountOpenedBy(record: PendingSignup, field: SignupField): Promise<CustomerAuthState> {
		const ownerId = await this.signup.provenOwner(record, field);
		if (!ownerId) throw new SignupError('signup_no_existing_account');
		const user = await this.auth.customerAuthRepository.findAuthStateById(ownerId);
		if (!user || user.status !== 'active') throw new SignupError('account_not_accessible');
		return user;
	}

	@Post('signup/finalise')
	@Public()
	@ApiOperation({ operationId: 'finaliseCustomerSignup', summary: 'Create the account from the proven values' })
	async finaliseSignup(
		@Body(new ZodValidationPipe(FinaliseSignupRequest)) body: FinaliseSignupRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<AuthSessionResponse> {
		try {
			const record = await this.signup.require(this.signupKey(request));

			// Policy before consumption: a weak password must not burn the one-shot proof.
			if (record.origin === 'password') {
				if (!body.password) throw new SignupError('signup_incomplete');
				assertPasswordAcceptable(body.password);
			}

			/**
			 * Ownership first, while the proof can still be spent.
			 *
			 * Both refusals below were always knowable at this point and used to be raised after
			 * consumption, so being told "that address is taken" cost the person both verified
			 * identifiers and sent them back to an empty form. Refusing here leaves the record and
			 * its cookie alone: they can change the one field that clashed and re-verify it.
			 */
			const resolution = await this.signup.resolve(record);
			if (resolution.kind === 'conflict') throw new SignupError('signup_identifier_conflict');
			if (resolution.kind === 'existing') throw new SignupError('signup_identifier_taken');

			// The name as the form shows it now; one given with the first Verify stands in when the request names none.
			const displayName = body.displayName ?? record.displayName;
			if (!displayName) throw new SignupError('signup_name_needed');

			/**
			 * The terms versions and the offers box's words are checked here too, before the proof is spent (consent
			 * brief, 23 Dec 2026). The box is read now, when Sign Up is pressed: it used to go only with the first Verify,
			 * so a tick after that was lost, and nothing saved it.
			 */
			const consent = this.consents
				? {
						service: this.consents,
						terms: await this.consents.termsShown(body.termsVersions),
						meta: consentMeta(request, body),
					}
				: null;
			if (consent && body.offers) {
				consent.service.wording('offers_box', consent.meta.locale, body.offersWording?.date);
			}

			// Worked out before the step: it takes a third of a second, and a step that runs again keeps it.
			const passwordHash = body.password ? await this.auth.hashPassword(body.password) : null;

			/**
			 * The one-shot proof, the account it makes and every way into it, in ONE commit.
			 *
			 * These were sequential writes, and each gap was a way to end up with a proof spent for
			 * nothing, or an account that half existed: a row with no credential, or a password with no
			 * provider link. The address was taken by then, so signing up again was refused, and the
			 * person was left with a one-time code as their only route in — recoverable, but not
			 * something anybody would guess. After a stop now, Sign Up is pressed again.
			 *
			 * Every identifier comes from the CONSUMED record. The request carried none, which is why
			 * a caller cannot name an address at the moment an account is minted. Both are written as
			 * verified because the record is spent only while both are.
			 */
			const customer = await this.transactions.withTransaction(async () => {
				const consumed = await this.signup.consume(record);
				const created = await this.auth.customerRepository.save({
					id: `cus_${randomUUID()}`,
					email: consumed.email.value,
					emailVerified: consumed.email.verified,
					phone: consumed.phone.value,
					phoneVerified: consumed.phone.verified,
					displayName,
					status: 'active',
					// With a password, Google or Facebook, on its own page or from checkout: everyone who registers ends here.
					activatedAt: new Date().toISOString(),
					// Ignored by `save` — identity links are written below, through the repository
					// that owns them.
					identities: [],
					addresses: [],
					contacts: [],
					savedSizes: [],
					measurementProfiles: [],
					guestCartId: consumed.guestCartId,
					// The language of the page they signed up on (BN-13).
					preferredLocale: requestedLocale(request.query, this.languages.shop()),
				});

				/**
				 * The provider link, written through `AuthIdentityRepository`, which is what sign-in
				 * reads. The start of the sign-up parked the provider and subject on the pending record
				 * precisely so that finalisation could not be TOLD which provider to trust. Nothing
				 * read them back, so a social signup created no `authIdentities` row at all: the next
				 * Google or Facebook click did not recognise the account it had just made, and signup
				 * refused the address as taken. Not a lockout — a one-time code still opens a verified
				 * account — but a provider integration that silently stopped working for that
				 * customer, leaving them at a dead end with no way to tell why.
				 */
				if (consumed.provider && consumed.providerSubject) {
					await this.oauth.link(created.id, {
						provider: consumed.provider,
						subject: consumed.providerSubject,
						email: consumed.email.value,
					});
				}

				if (passwordHash) await this.auth.customerAuthRepository.setPasswordHash(created.id, passwordHash);

				// The terms row, a confirmed newsletter guest with this email joining the account, and the offers box: in
				// the same commit as the account, so neither exists without the other.
				if (consent) {
					await consent.service.afterAccountCreated({
						customer: created,
						source: 'signup',
						terms: consent.terms,
						offers: body.offers === true,
						offersWording: body.offersWording,
						meta: consent.meta,
					});
				}

				return created;
			});
			this.signupIsOver(reply);

			const state = await this.auth.customerAuthRepository.findAuthStateById(customer.id);
			const { session } = await this.sessions.establish({
				user: { id: customer.id, role: null, tokenVersion: state?.tokenVersion ?? 0, permissionsVersion: 0 },
				audience: 'storefront',
				request,
				reply,
				// The signup form carries no "remember me", and somebody who just proved two
				// identifiers on this browser plainly intends to keep using it. Stated rather
				// than defaulted, so adding the control later is a deliberate edit here.
				persistent: true,
			});
			await this.adoptGuestCartAtSignIn(session, request, reply);

			return {
				user: await this.auth.publicCustomer(customer.id),
				session: {
					audience: session.audience,
					expiresAt: session.expiresAt,
					refreshExpiresAt: session.absoluteExpiresAt,
				},
			};
		} catch (error) {
			return this.refuse(error);
		}
	}

	@Post('oauth/state')
	@Public()
	@ApiOperation({
		operationId: 'startCustomerOAuth',
		summary: 'Mint the single-use state a provider round-trip is bound to',
	})
	async startOAuth(
		@Body(new ZodValidationPipe(OAuthStartRequest)) body: OAuthStartRequest,
	): Promise<OAuthStartResponse> {
		try {
			return await this.oauth.start({ provider: body.provider, guestCartId: body.guestCartId ?? null });
		} catch (error) {
			return this.refuse(error);
		}
	}

	@Post('oauth/google')
	@Public()
	@ApiOperation({
		operationId: 'verifyCustomerGoogle',
		summary: 'Verify a Google ID token; sign in or begin a signup',
	})
	async verifyGoogle(
		@Body(new ZodValidationPipe(GoogleVerifyRequest)) body: GoogleVerifyRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<OAuthVerifyResponse> {
		return this.completeOAuth('google', body.stateId, body.credential, body.nonce ?? null, request, reply);
	}

	@Post('oauth/facebook')
	@Public()
	@ApiOperation({
		operationId: 'verifyCustomerFacebook',
		summary: 'Verify a Meta access token; sign in or begin a signup',
	})
	async verifyFacebook(
		@Body(new ZodValidationPipe(FacebookVerifyRequest)) body: FacebookVerifyRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<OAuthVerifyResponse> {
		// Meta has no nonce concept; its state binds the callback to this browser and nothing more.
		return this.completeOAuth('facebook', body.stateId, body.accessToken, null, request, reply);
	}

	/**
	 * One path for both providers, because the DECISION is identical once a token is verified.
	 *
	 * A known subject signs in. An unknown one begins a signup with whatever the provider
	 * supplied, still editable. A matching EMAIL does neither: accounts are never linked
	 * automatically on an address, because auto-linking there is account takeover by email. When
	 * the provider PROVED that address (Google), the person is told at once and offered a one-time
	 * code to it; when it did not (Meta), a signup begins and the email code is where they find out
	 * — and, from there, sign in (`signup/sign-in-existing`).
	 */
	private async completeOAuth(
		provider: 'google' | 'facebook',
		stateId: string,
		credential: string,
		nonce: string | null,
		request: FastifyRequest,
		reply: FastifyReply,
	): Promise<OAuthVerifyResponse> {
		try {
			const { identity, guestCartId } = await this.oauth.verify({ provider, stateId, credential, nonce });
			const customerId = await this.oauth.signInCustomerIdFor(identity);

			if (customerId) {
				const state = await this.auth.customerAuthRepository.findAuthStateById(customerId);
				// The provider proved who this is, so they may be told; an account that is off opens no session and shows
				// none of its details, as with every other way of signing in.
				if (state?.status !== 'active') {
					throw domainRefusal('account_not_accessible', 'That account cannot be used');
				}
				const { session } = await this.sessions.establish({
					user: { id: customerId, role: null, tokenVersion: state.tokenVersion, permissionsVersion: 0 },
					audience: 'storefront',
					request,
					reply,
					// A provider button has nowhere to put a "remember me". Keeping the long
					// session preserves the behaviour these sign-ins already had rather than
					// quietly shortening them as a side effect of adding the control elsewhere.
					persistent: true,
				});
				await this.adoptGuestCartAtSignIn(session, request, reply);
				return {
					outcome: 'signed_in',
					customer: await this.auth.publicCustomer(customerId),
					session: {
						audience: session.audience,
						expiresAt: session.expiresAt,
						refreshExpiresAt: session.absoluteExpiresAt,
					},
					pendingSignup: null,
					existingAccountEmail: null,
				};
			}

			/**
			 * An address the provider PROVED, that already has an account, ends here — not after a
			 * phone code at the end of a signup that could never finish.
			 *
			 * This is the disclosure rule every other path already follows: ownership is answered
			 * the moment control of the address is proven. A password or Facebook signup proves it
			 * with an email code and is told then; Google proves it with a verified token, which
			 * skipped the email code — and with it the check, so the person verified a phone (an
			 * SMS) before hearing that the signup was refused. Facebook never reaches this branch:
			 * Meta asserts nothing about its address (`emailVerified` is always false), so telling
			 * a Facebook caller would let anybody ask about an address they do not control.
			 *
			 * Still no linking, and no sign-in on the provider's word alone: the person is offered a
			 * one-time code to the address (below), signs in with it, and connects the provider from
			 * Sign-in methods behind step-up.
			 */
			if (identity.emailVerified && identity.email) {
				const owner = await this.auth.customerAuthRepository.findAuthStateByEmail(
					this.auth.normalizeEmail(identity.email),
				);
				if (owner) {
					if (owner.status !== 'active') {
						throw domainRefusal('account_not_accessible', 'That account cannot be used');
					}
					/**
					 * Offered, not granted. Google's `email_verified` is authoritative only for its
					 * own and Workspace domains; for any other address it says Google checked the
					 * mailbox ONCE, when that Google account was made — someone who has since lost the
					 * mailbox still carries the claim. So the person is offered a one-time code to the
					 * address, and that code is what signs them in, exactly as a code login would.
					 */
					return {
						outcome: 'account_exists',
						customer: null,
						session: null,
						pendingSignup: null,
						existingAccountEmail: owner.email ?? this.auth.normalizeEmail(identity.email),
					};
				}
			}

			const sessionKey = this.signupKey(request) ?? this.signup.newSessionKey();
			const record = await this.signup.start({
				sessionKey,
				origin: provider,
				// Prefill only. Google's address is locked because Google asserts it; Meta's is a
				// suggestion that still earns its own OTP, because Meta asserts nothing we can check.
				email: identity.email ?? undefined,
				// Every stored name is in English letters (BN-12). A Google or Facebook name in
				// another script is not kept; the customer gives their name in English letters.
				displayName: englishNameOrNothing(identity.displayName),
				marketingOptIn: false,
				guestCartId,
				emailPreVerified: identity.emailVerified,
				emailLocked: identity.emailVerified,
				identity,
			});

			void reply.setCookie(cookieNames(this.config).signup, sessionKey, sessionCookieOptions(this.config, 1800));
			return {
				outcome: 'signup_required',
				customer: null,
				session: null,
				pendingSignup: this.signup.toState(record),
				existingAccountEmail: null,
			};
		} catch (error) {
			return this.refuse(error);
		}
	}

	@Get('login-methods')
	@Audience('storefront')
	@ApiOperation({ operationId: 'getCustomerLoginMethods', summary: 'Every way this customer can sign in' })
	async loginMethods(@Principal() principal: AuthenticatedPrincipal | undefined): Promise<LoginMethodsResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');

		const [state, customer, identities] = await Promise.all([
			this.auth.customerAuthRepository.findAuthStateById(principal.userId),
			this.auth.publicCustomer(principal.userId),
			this.oauth.listIdentities(principal.userId),
		]);

		const passwordSet = Boolean(state?.passwordHash);
		return {
			passwordSet,
			emailVerified: customer.emailVerified,
			phoneVerified: customer.phoneVerified,
			identities: (['google', 'facebook'] as const).map((provider) => {
				const linked = identities.find((identity) => identity.provider === provider);
				return {
					provider,
					connected: Boolean(linked),
					email: linked?.email ?? null,
					linkedAt: linked?.linkedAt ?? null,
				};
			}),
			// A password is preferred wherever one exists: free to check, and stronger than a code
			// sent to a channel an attacker holding the session may also be able to read.
			stepUpMethod: stepUpMethodFor({ passwordSet }),
		};
	}

	@Post('step-up/request')
	@Audience('storefront')
	@ApiOperation({ operationId: 'requestCustomerStepUp', summary: 'Send a step-up code to a chosen channel' })
	async requestStepUp(
		@Body(new ZodValidationPipe(StepUpRequestBody)) body: StepUpRequestBody,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Res({ passthrough: true }) reply: FastifyReply,
		@Req() request: FastifyRequest,
	): Promise<GenericAcceptedResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');

		// The CALLER picks the channel, and that is a cost control as much as a courtesy: linking a
		// social account is not essential work, so credits are not spent on their behalf.
		const customer = await this.auth.publicCustomer(principal.userId);
		const destination = body.channel === 'email' ? customer.email : customer.phone;
		if (!destination) throw domainRefusal('step_up_required', 'That channel is unavailable');

		const { decision, giveBack } = await this.auth.reserveCodeSend({
			destination,
			ip: request.ip,
			accountId: principal.userId,
		});
		if (!decision.allowed) throw tooManyRequests(decision, reply);

		const outcome = await this.auth.issueOtp({
			identifier: destination,
			purpose: 'step_up',
			channel: body.channel,
			userId: principal.userId,
		});
		// The person's own address, so saying that nothing could be sent tells nobody anything.
		if (outcome !== 'sent') {
			// A send the provider was asked for stays counted: it may have cost.
			if (outcome === 'notTried') await giveBack();
			throw domainRefusal('otp_not_sent', 'The code could not be sent');
		}
		return ACCEPTED;
	}

	@Post('oauth/connect')
	@Audience('storefront')
	@ApiOperation({ operationId: 'connectCustomerIdentity', summary: 'Link a social account after fresh proof' })
	async connectIdentity(
		@Body(new ZodValidationPipe(ConnectIdentityRequest)) body: ConnectIdentityRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	): Promise<LoginMethodsResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		try {
			// Step-up FIRST. A stolen session must not be able to bolt a permanent new way in onto
			// somebody's account, so freshness is proven before a provider is ever contacted.
			await this.requireStepUp(principal.userId, body.password, body.otpCode);

			const { identity } = await this.oauth.verify({
				provider: body.provider,
				stateId: body.stateId,
				credential: body.credential,
				nonce: body.nonce ?? null,
			});
			await this.oauth.link(principal.userId, identity);
			return this.loginMethods(principal);
		} catch (error) {
			return this.refuse(error);
		}
	}

	@Post('oauth/disconnect')
	@Audience('storefront')
	@ApiOperation({
		operationId: 'disconnectCustomerIdentity',
		summary: 'Unlink a social account, never the last way in',
	})
	async disconnectIdentity(
		@Body(new ZodValidationPipe(DisconnectIdentityRequest)) body: DisconnectIdentityRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	): Promise<LoginMethodsResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		try {
			await this.requireStepUp(principal.userId, body.password, body.otpCode);

			const [state, customer, identities] = await Promise.all([
				this.auth.customerAuthRepository.findAuthStateById(principal.userId),
				this.auth.publicCustomer(principal.userId),
				this.oauth.listIdentities(principal.userId),
			]);

			/**
			 * Enforced, not assumed.
			 *
			 * Today every account carries a verified email and phone, so an OTP route always survives
			 * a disconnect and this can never refuse. That is exactly why it must exist: the day that
			 * assumption changes, this should start refusing loudly rather than quietly turning
			 * "disconnect" into "lock myself out permanently".
			 */
			const allowed = mayRemoveCredential({
				passwordSet: Boolean(state?.passwordHash),
				emailVerified: customer.emailVerified,
				phoneVerified: customer.phoneVerified,
				linkedProviders: identities.map((identity) => identity.provider as 'google' | 'facebook'),
				removing: { kind: 'provider', provider: body.provider },
			});
			if (!allowed) {
				throw domainRefusal('last_credential', 'That is the only way left to sign in');
			}

			await this.oauth.unlink(principal.userId, body.provider);
			return this.loginMethods(principal);
		} catch (error) {
			return this.refuse(error);
		}
	}

	/**
	 * Proves the person at the keyboard is still the account holder.
	 *
	 * The rule itself lives on `AuthService` — the contact-change routes in `storefront/` need
	 * the same check, and a second copy is how one surface ends up quietly weaker than another.
	 */
	private requireStepUp(customerId: string, password?: string, otpCode?: string): Promise<void> {
		return this.auth.assertStepUp(customerId, { password, otpCode });
	}

	@Post('login/password')
	@Public()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({
		operationId: 'loginCustomerWithPassword',
		summary: 'Password login (sets httpOnly session cookies)',
	})
	async login(
		@Body(new ZodValidationPipe(PasswordLoginRequest)) body: PasswordLoginRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<AuthSessionResponse> {
		const identifier = this.identifierOf(body);
		// An address-scoped refusal is about the network, so it may be stated plainly.
		const limit = await this.auth.checkRateLimit('storefront_login', { ip: request.ip });
		if (!limit.allowed) throw tooManyRequests(limit, reply);

		const user = await this.auth.findCustomerByIdentifier(identifier);
		// Counted per ACCOUNT, not per name typed: an account has one budget whether its email or its mobile number is
		// used. An address no account answers to is counted under its one name, a phone as the number read from it,
		// so writing it in another way gives no more tries. The attempt is reserved before the
		// password is looked at, in one atomic step, so guesses sent together get the limit between them on any number
		// of API copies; a correct password gives the whole budget back below. A spent budget answers as a wrong
		// password does, so the response never says when it resets.
		const counted = user?.id ?? this.auth.countedName(identifier);
		const reserved = await this.auth.reserveRateLimitAttempt('storefront_login', counted);
		// Spent or not, one password hash is computed, so the answer takes as long either way.
		const valid = (await this.auth.verifyPassword(user, body.password)) && reserved;

		// One message for every failure mode: unknown address, wrong password,
		// non-active account, and operator-only address (population-scoped lookup never
		// resolves adminUsers here — `DEC-ACCOUNT-SEPARATION` D1 / storefront rejection).
		if (!user || !valid || user.status !== 'active') {
			// Only failures are counted against the address, so a signed-in customer never spends budget they
			// share with thousands of others behind the same carrier-grade NAT address.
			await this.auth.recordRateLimitFailure('storefront_login', { ip: request.ip });
			throw new UnauthorizedException('Invalid credentials');
		}

		// Success clears this account's budget — never the shared address budget, which an
		// attacker could otherwise wipe by logging into an account they control.
		await this.auth.clearRateLimitIdentifier('storefront_login', counted);

		// A storefront password login must never mint an admin session.
		const { session } = await this.sessions.establish({
			user: {
				id: user.id,
				role: null,
				tokenVersion: user.tokenVersion,
				permissionsVersion: 0,
			},
			audience: 'storefront',
			request,
			reply,
			// The one place the person actually answered the question.
			persistent: body.rememberMe === true,
			alongside: () => this.auth.customerAuthRepository.recordSuccessfulLogin(user.id, new Date().toISOString()),
		});
		await this.adoptGuestCartAtSignIn(session, request, reply);

		return {
			user: await this.auth.publicCustomer(user.id),
			session: {
				audience: session.audience,
				expiresAt: session.expiresAt,
				refreshExpiresAt: session.absoluteExpiresAt,
			},
		};
	}

	@Post('login/email-otp/request')
	@Public()
	@HttpCode(HttpStatus.ACCEPTED)
	@ApiOperation({
		operationId: 'requestCustomerEmailOtp',
		summary: 'Request an email OTP (always answers generically)',
	})
	@ApiOkResponse({ description: 'Accepted — identical whether or not the account exists' })
	async requestOtp(
		@Body(new ZodValidationPipe(EmailOtpRequest)) body: EmailOtpRequest,
		@Req() request: FastifyRequest,
	): Promise<GenericAcceptedResponse> {
		const identifier = this.identifierOf(body);
		// A code that cannot go to anybody (switched off, or no template yet) is said before anything is counted or
		// looked up: the answer is the same for every address.
		if (!(await this.auth.canSend('otp_login', codeChannelOf(identifier))))
			throw domainRefusal('otp_not_sent', 'The code could not be sent');
		// Refusal answers exactly like a real send. A 429 here would tell a caller which
		// addresses have been asked for recently, which is the enumeration this endpoint
		// exists to avoid.
		const { decision } = await this.auth.reserveCodeSend({ destination: identifier, ip: request.ip });
		// The account is looked up, and the code made and sent, after this request is answered: the request does the
		// same work for an address with an account and one without, so its timing says nothing either.
		if (decision.allowed) await this.auth.queueSignInCode(identifier);
		return ACCEPTED;
	}

	@Post('login/email-otp/verify')
	@Public()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({ operationId: 'verifyCustomerEmailOtp', summary: 'Verify an email OTP and start a session' })
	async verifyOtp(
		@Body(new ZodValidationPipe(EmailOtpVerifyRequest)) body: EmailOtpVerifyRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<AuthSessionResponse> {
		const identifier = this.identifierOf(body);
		const limit = await this.auth.checkRateLimit('otp_verify', { ip: request.ip });
		if (!limit.allowed) throw tooManyRequests(limit, reply);

		const result = await this.auth.tryOtp({ identifier, purpose: 'login', code: body.code, ip: request.ip });
		if (!result) throw new UnauthorizedException('Invalid or expired code');

		// The code proved the address or number, so it opens the account that holds it now, and only when that is the
		// account the code was sent for: an address that moved to another account opens neither.
		const user = await this.auth.findCustomerByIdentifier(identifier);
		if (user?.id !== result.userId || user.status !== 'active') {
			throw new UnauthorizedException('Invalid or expired code');
		}

		const { session } = await this.sessions.establish({
			user: {
				id: user.id,
				role: null,
				tokenVersion: user.tokenVersion,
				permissionsVersion: 0,
			},
			audience: 'storefront',
			request,
			reply,
			// The login screen shows one checkbox for both proofs, so a code login honours it too.
			persistent: body.rememberMe === true,
		});
		await this.adoptGuestCartAtSignIn(session, request, reply);

		return {
			user: await this.auth.publicCustomer(user.id),
			session: {
				audience: session.audience,
				expiresAt: session.expiresAt,
				refreshExpiresAt: session.absoluteExpiresAt,
			},
		};
	}

	@Post('refresh')
	@Public()
	@RotatesSession()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({
		operationId: 'refreshCustomerSession',
		summary: 'Rotate the session (reuse of an old token revokes the family)',
	})
	async refresh(
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<AuthSessionResponse> {
		const { session } = await this.sessions.refresh({ request, reply, audience: 'storefront' });
		// A guest bag this browser still carries joins the account's bag as it does at sign-in: whatever was added
		// while the browser was not known as the person is never left in a bag they cannot see. The join is claimed
		// in the store, so two tabs or two API copies rotating together add its lines once.
		await this.adoptGuestCart(session, request, reply);
		return {
			user: await this.auth.publicCustomer(session.userId),
			session: {
				audience: session.audience,
				expiresAt: session.expiresAt,
				refreshExpiresAt: session.absoluteExpiresAt,
			},
		};
	}

	@Post('logout')
	@Public()
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({ operationId: 'logoutCustomer', summary: 'Revoke the current session and clear cookies' })
	async logout(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply): Promise<void> {
		const guestToken = this.leftGuestCart(request);
		if (guestToken) await this.joinBeforeLeaving(request, guestToken);
		await this.sessions.revoke(request, reply, 'logout');
		if (guestToken) this.dropGuestCart(reply);
	}

	/**
	 * A guest cart this browser still holds, because it could not join at the sign-in, joins the account before its
	 * session ends, so that the next person here never finds it, or a gift card's recipient in it. Leaving is never held
	 * up by that: a cart that cannot join now goes out of reach with its cookie. A session ended from elsewhere joins
	 * nothing: its renewal, or the next sign-in here, drops the cookie (`SessionService`, `adoptGuestCartAtSignIn`).
	 */
	private async joinBeforeLeaving(request: FastifyRequest, guestToken: string): Promise<void> {
		try {
			const session = await this.sessions.resolveLiveSessionFromRequest(request);
			if (session) await this.carts.mergeGuestCartForUser(session.userId, guestToken);
		} catch (error) {
			this.logger.warn(`Guest cart merge failed at the end of a session: ${(error as Error).message}`);
		}
	}

	@Post('password/forgot')
	@Public()
	@HttpCode(HttpStatus.ACCEPTED)
	@ApiOperation({
		operationId: 'requestCustomerPasswordReset',
		summary: 'Start a password reset (always answers generically)',
	})
	async forgotPassword(
		@Body(new ZodValidationPipe(PasswordForgotRequest)) body: PasswordForgotRequest,
		@Req() request: FastifyRequest,
	): Promise<GenericAcceptedResponse> {
		const identifier = this.identifierOf(body);
		// Reset links that cannot go to anybody are said before the address is looked up: the same answer for every one.
		if (!(await this.auth.canSend('password_reset', 'email')))
			throw domainRefusal('email_not_sent', 'The email could not be sent');
		// Refused or not, the answer is identical: this endpoint must never confirm that an
		// address is known, and a rate-limit response would do exactly that.
		const limit = await this.auth.consumeRateLimit('password_reset', {
			identifier: this.auth.countedName(identifier),
			ip: request.ip,
		});
		// The account is looked up, and the email sent, after this request is answered (audit N-1): the request does
		// the same work for a known address and an unknown one, so its timing says nothing either.
		if (limit.allowed) await this.auth.queuePasswordReset(identifier);
		return ACCEPTED;
	}

	@Post('password/reset')
	@Public()
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({
		operationId: 'resetCustomerPassword',
		summary: 'Complete a password reset; revokes every existing session',
	})
	async resetPassword(
		@Body(new ZodValidationPipe(PasswordResetRequest)) body: PasswordResetRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<void> {
		const guestToken = this.leftGuestCart(request);
		if (guestToken) await this.joinBeforeLeaving(request, guestToken);
		const result = await this.auth.completePasswordReset(body.token, body.newPassword, 'storefront');
		if (!result) throw new UnauthorizedException('Invalid or expired reset token');

		// Every signed-in device was signed out with it; this browser keeps no cookies of a session that is gone. A guest
		// who was not signed in here keeps their bag for the sign-in that follows.
		this.sessions.clearCookies(reply);
		if (guestToken) this.dropGuestCart(reply);
	}

	/**
	 * Sets the password of the signed-in account, whether or not one already exists.
	 *
	 * One route rather than separate "set" and "change" endpoints, because the difference is a
	 * fact the server already knows and the caller should not be trusted to assert. Which proof
	 * is required follows from that same fact, via `requireStepUp`.
	 *
	 * This is the route out of the social-only corner: an account with no password cannot
	 * disconnect its only provider, and this is how it earns a second way in first.
	 */
	@Post('password/set')
	@Audience('storefront')
	@ApiOperation({
		operationId: 'setCustomerPassword',
		summary: 'Set or change the password for the current account; signs other devices out',
	})
	async setPassword(
		@Body(new ZodValidationPipe(SetPasswordRequest)) body: SetPasswordRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	): Promise<LoginMethodsResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		try {
			await this.requireStepUp(principal.userId, body.password, body.otpCode);

			/**
			 * The shared helper, not an inline check. The contract's `Password` is a length bound;
			 * this is the whole policy, and routing every surface through one function is what
			 * stopped it being enforced on four of them and forgotten on the fifth.
			 */
			assertPasswordAcceptable(body.newPassword);

			const passwordHash = await this.auth.hashPassword(body.newPassword);

			/**
			 * Other devices are signed out in the step that sets the password; THIS one is deliberately kept.
			 *
			 * A full revoke would log the person out of the screen they just used, which reads as a
			 * failure. Unlike `password/reset` — which answers a suspected compromise and cannot
			 * trust any session including the caller's — this request arrived on a session that
			 * just proved itself.
			 */
			await this.transactions.withTransaction(async () => {
				await this.auth.customerAuthRepository.setPasswordHash(principal.userId, passwordHash);
				await this.sessions.revokeOtherSessions(principal);
			});
			return this.loginMethods(principal);
		} catch (error) {
			return this.refuse(error);
		}
	}

	/** Account links are long and random; this only stops one address trying many (shared count). */
	private async limitAccountLinks(request: FastifyRequest, reply: FastifyReply): Promise<void> {
		const limit = await this.auth.consumeRateLimit('account_link', { ip: request.ip });
		if (!limit.allowed) throw tooManyRequests(limit, reply);
	}

	/** Signs the customer in after a link proved them, and answers as a sign-in does. */
	private async signInFromLink(userId: string, request: FastifyRequest, reply: FastifyReply) {
		const state = await this.auth.customerAuthRepository.findAuthStateById(userId);
		const { session } = await this.sessions.establish({
			user: { id: userId, role: null, tokenVersion: state?.tokenVersion ?? 0, permissionsVersion: 0 },
			audience: 'storefront',
			request,
			reply,
			persistent: true,
		});
		await this.adoptGuestCartAtSignIn(session, request, reply);
		return {
			user: await this.auth.publicCustomer(userId),
			session: {
				audience: session.audience,
				expiresAt: session.expiresAt,
				refreshExpiresAt: session.absoluteExpiresAt,
			},
		};
	}

	/**
	 * What the activation page shows: the sign-up form filled in and disabled (consent brief, owner 23 Dec 2026). Opening
	 * a link changes nothing and does not use it up. A used, expired or unknown link is refused with its reason.
	 */
	@Post('activate/read')
	@Public()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({ operationId: 'readCustomerActivation', summary: 'What an activation link shows (changes nothing)' })
	async readActivation(
		@Body(new ZodValidationPipe(ActivationReadRequest)) body: ActivationReadRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<ActivationReadResponse> {
		await this.limitAccountLinks(request, reply);
		return (this.activation as ActivationService).read(body.token);
	}

	/**
	 * Activate Account: the terms box (needed), the offers box (optional) and an optional password. The account turns
	 * active and the customer is signed in. A used, expired or unknown link changes nothing.
	 */
	@Post('activate')
	@Public()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({
		operationId: 'activateCustomer',
		summary: 'Activate an account staff created: terms, offers, optional password; signs in',
	})
	async activate(
		@Body(new ZodValidationPipe(ActivateCustomerRequest)) body: ActivateCustomerRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<AuthSessionResponse> {
		await this.limitAccountLinks(request, reply);
		const { userId } = await (this.activation as ActivationService).activate(body, consentMeta(request, body));
		return this.signInFromLink(userId, request, reply);
	}

	@Get('me')
	@IdentityProbe()
	@ApiOperation({
		operationId: 'getCurrentCustomer',
		summary: 'Current storefront identity (200 with user null when the visitor is a guest)',
	})
	async me(@Principal() principal: AuthenticatedPrincipal | undefined) {
		if (!principal) return { user: null };
		return { user: await this.auth.publicCustomer(principal.userId) };
	}

	/**
	 * Redeems an email-verification token.
	 *
	 * Public because the whole point is that the recipient may not be signed in when they
	 * click the link. The token is single-use and consumed atomically, so a forwarded link
	 * cannot verify the address twice.
	 */
	/**
	 * The caller's own live sessions.
	 *
	 * "Where am I signed in?" is a security control, not a convenience: it is how somebody
	 * discovers a session they do not recognise. The rows are sanitized by
	 * `toSessionSummary` — no refresh fingerprint, no CSRF secret, no device hashes — because
	 * a device list that leaked the material reuse detection depends on would be worse than no
	 * device list at all.
	 */
	@Get('sessions')
	@ApiOperation({ operationId: 'listCustomerSessions', summary: 'List the caller’s own live sessions' })
	listSessions(@Principal() principal: AuthenticatedPrincipal | undefined): Promise<SessionListResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return this.sessions.listOwnSessions(principal);
	}

	/**
	 * Ends one named session belonging to the caller.
	 *
	 * A session that is not theirs answers **404**, never 403 — the locked ownership rule, so
	 * an id cannot be probed for existence. Revoking the CURRENT session is allowed and clears
	 * this browser's cookies in the same response, because leaving a browser holding
	 * credentials for a session that no longer exists is what wedged the password-change flow.
	 */
	@Delete('sessions/:id')
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({ operationId: 'revokeCustomerSession', summary: 'Revoke one of the caller’s own sessions' })
	async revokeSession(
		@Param('id') id: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<void> {
		if (!principal) throw new UnauthorizedException('Authentication required');

		const guestToken = id === principal.sessionId ? this.leftGuestCart(request) : undefined;
		if (guestToken) await this.joinBeforeLeaving(request, guestToken);
		const { wasCurrent } = await this.sessions.revokeOwnSession(principal, id);
		if (wasCurrent) this.sessions.clearCookies(reply);
		if (guestToken) this.dropGuestCart(reply);
	}

	/**
	 * Ends every OTHER session, keeping this one alive.
	 *
	 * The "somebody else is signed in as me" control. It deliberately does not end the calling
	 * session: signing the person out of the device they trust, while the suspected intruder
	 * is what prompted the action, is precisely backwards.
	 */
	@Post('sessions/revoke-others')
	@HttpCode(HttpStatus.OK)
	@ApiOperation({ operationId: 'revokeOtherCustomerSessions', summary: 'Revoke every session except this one' })
	async revokeOtherSessions(
		@Principal() principal: AuthenticatedPrincipal | undefined,
	): Promise<SessionRevokeResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return { revoked: await this.sessions.revokeOtherSessions(principal) };
	}

	/**
	 * The "verify your email" link (consent brief, under the owner's link rules): the shop's /auth/verify-email page
	 * posts the token after it opens. The email is marked proven and, for an account that may sign in, the customer is
	 * signed in (the link proved the address, as a one-time code would). A used, expired or unknown link changes nothing
	 * and is refused with its reason for the toast; the reasons say nothing about whose account it is.
	 */
	@Post('email/verify')
	@Public()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({ operationId: 'verifyCustomerEmail', summary: 'Complete email verification with a token' })
	async verifyEmail(
		@Body(new ZodValidationPipe(EmailVerificationRequest)) body: EmailVerificationRequest,
		@Req() request: FastifyRequest,
		@Res({ passthrough: true }) reply: FastifyReply,
	): Promise<EmailVerificationResult> {
		await this.limitAccountLinks(request, reply);
		const { userId } = await (this.activation as ActivationService).verifyEmail(body.token);
		const state = await this.auth.customerAuthRepository.findAuthStateById(userId);
		if (state?.status !== 'active') return { user: null, session: null };
		return this.signInFromLink(userId, request, reply);
	}

	/**
	 * Re-sends the verification email for the signed-in account.
	 *
	 * Requires a session rather than taking an address: an unauthenticated resend endpoint
	 * that accepts any email is both an enumeration oracle and a way to have us mail
	 * strangers on demand.
	 */
	@Post('email/verify/resend')
	@HttpCode(HttpStatus.ACCEPTED)
	@ApiOperation({
		operationId: 'resendCustomerEmailVerification',
		summary: 'Re-send the verification email for the current account',
	})
	async resendVerification(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<GenericAcceptedResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');

		const user = await this.auth.customerAuthRepository.findAuthStateById(principal.userId);
		// Already-verified and rate-limited callers get the same answer as a real send.
		if (user?.email && !user.emailVerified) {
			const { decision } = await this.auth.reserveCodeSend({
				destination: user.email,
				ip: request.ip,
				accountId: user.id,
			});
			if (decision.allowed) {
				await this.auth.issueEmailVerification(user.id, user.email);
			}
		}
		return ACCEPTED;
	}
}
