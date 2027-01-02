import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { Observable, catchError, map, of, switchMap, tap } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { lostAnswerOnPage } from '@core/interceptors/background-request';

import {
	type AuthSessionResult,
	type AuthUser,
	type EmailLinkResult,
	type LoginOtpVerifyInput,
	type PasswordLoginInput,
	type PasswordResetInput,
	type LoginMethodsView,
	type OAuthStartResult,
	type OAuthVerifyResult,
	type PendingSignupView,
	type SignupOtpVerifyResult,
	type SocialProvider,
	type StartSignupInput,
	type StepUpProof,
	StorefrontAuthGateway,
} from './auth-gateway';
import { CsrfTokens } from './csrf-tokens';

import type {
	ActivateCustomerRequest,
	ActivationReadResponse,
	FinaliseSignupRequest,
	SessionNoticeResponse,
} from '@saha-textile/contracts';

/**
 * The single place storefront authentication route paths exist in this application.
 *
 * Kept together deliberately: when `packages/contracts` and the OpenAPI document change, a
 * path or DTO edit happens here once. A path literal appearing in a component or guard is
 * the defect this constant prevents.
 */
const ROUTES = {
	csrf: '/auth/csrf',
	me: '/auth/storefront/me',
	signup: '/auth/storefront/signup',
	signupStart: '/auth/storefront/signup/start',
	signupField: '/auth/storefront/signup/field',
	signupOtpRequest: '/auth/storefront/signup/otp/request',
	signupOtpVerify: '/auth/storefront/signup/otp/verify',
	signupFinalise: '/auth/storefront/signup/finalise',
	signupSignInExisting: '/auth/storefront/signup/sign-in-existing',
	oauthState: '/auth/storefront/oauth/state',
	oauthGoogle: '/auth/storefront/oauth/google',
	oauthFacebook: '/auth/storefront/oauth/facebook',
	oauthConnect: '/auth/storefront/oauth/connect',
	oauthDisconnect: '/auth/storefront/oauth/disconnect',
	loginMethods: '/auth/storefront/login-methods',
	sessionNotice: '/auth/storefront/session-notice',
	stepUpRequest: '/auth/storefront/step-up/request',
	passwordLogin: '/auth/storefront/login/password',
	otpRequest: '/auth/storefront/login/email-otp/request',
	otpVerify: '/auth/storefront/login/email-otp/verify',
	passwordForgot: '/auth/storefront/password/forgot',
	passwordReset: '/auth/storefront/password/reset',
	passwordSet: '/auth/storefront/password/set',
	activate: '/auth/storefront/activate',
	activateRead: '/auth/storefront/activate/read',
	emailVerify: '/auth/storefront/email/verify',
	logout: '/auth/storefront/logout',
	refresh: '/auth/storefront/refresh',
} as const;

/**
 * Routes where a `401` means the submitted credential was refused, not that the session
 * lapsed — so the transport must not try to rotate and retry.
 *
 * `me` is absent on purpose: a 401 there is precisely the recoverable case. `csrf` is absent
 * because it is shared, public and cannot 401. `refresh` is present because retrying a
 * failed rotation with another rotation is the loop this list prevents.
 */
const CREDENTIAL_ROUTES: readonly string[] = [
	/**
	 * The whole signup and social surface.
	 *
	 * A 401 on ANY of these means the submitted credential — a code, a password, a provider
	 * token — was refused, never that a session lapsed. Omitting one would let the transport
	 * answer a refused code by rotating a session that does not exist yet and retrying, which
	 * is a loop rather than a recovery.
	 */
	// `signup` — the GET and its DELETE — is deliberately absent. Neither presents a credential,
	// so a 401 from either would be a session question, which is the case rotation exists for.
	ROUTES.signupStart,
	ROUTES.signupField,
	ROUTES.signupOtpRequest,
	ROUTES.signupOtpVerify,
	ROUTES.signupFinalise,
	ROUTES.signupSignInExisting,
	ROUTES.oauthState,
	ROUTES.oauthGoogle,
	ROUTES.oauthFacebook,
	ROUTES.passwordLogin,
	ROUTES.otpRequest,
	ROUTES.otpVerify,
	ROUTES.passwordForgot,
	ROUTES.passwordReset,
	ROUTES.activate,
	// The account links: a refusal there is a used, expired or broken link, never a lapsed session.
	ROUTES.activateRead,
	ROUTES.emailVerify,
	ROUTES.logout,
	ROUTES.refresh,
];

/**
 * Routes whose SUCCESS proves a session now exists — a strict subset of the above.
 *
 * Logout succeeds by destroying one. `passwordForgot` only sends an email. `passwordReset`
 * revokes every session by design. `otpRequest` merely issues a challenge; it is `otpVerify`
 * that mints the session. Treating any of those as proof would un-latch the transport and
 * buy one pointless rotation per later 401.
 */
const SESSION_ESTABLISHING_ROUTES: readonly string[] = [
	ROUTES.passwordLogin,
	ROUTES.otpVerify,
	// Only FINALISE mints a session. Starting a signup, editing a field, requesting a code and
	// verifying one all leave the customer signed out — treating any of them as proof would
	// un-latch the transport and buy one pointless rotation per later 401.
	ROUTES.signupFinalise,
	// So does signing in to the account a signup code just proved.
	ROUTES.signupSignInExisting,
	// A provider token may sign an existing customer in, so this one CAN establish a session.
	ROUTES.oauthGoogle,
	ROUTES.oauthFacebook,
	// Activating an account staff created, and a "verify your email" link, sign the customer in.
	ROUTES.activate,
	ROUTES.emailVerify,
];

/** Wire shape of the API's `/me`. Declared here so no other file depends on it. */
interface MeResponse {
	user: AuthUser | null;
}

@Injectable({ providedIn: 'root' })
export class HttpStorefrontAuthGateway extends StorefrontAuthGateway {
	private readonly http = inject(HttpClient);
	private readonly csrfTokens = inject(CsrfTokens);

	/** Read at call time, not construction: runtime config is filled by an app initializer. */
	private url(path: string): string {
		return `${runtimeConfig.apiUrl}${path}`;
	}

	/**
	 * Each page that signs in, signs up or changes a sign-in method says in its own alert that no answer came, so those
	 * calls raise no notice for it. The CSRF token is read beside them, and the page then speaks for both.
	 */
	private onPage() {
		return { context: lostAnswerOnPage() };
	}

	override currentUser(): Observable<AuthUser | null> {
		// A true guest is 200 with `user: null`. A 401 is a presented session the API refused and the
		// interceptor could not renew; it stays an error, like an API that does not answer.
		return this.http.get<MeResponse>(this.url(ROUTES.me)).pipe(map((response) => response.user ?? null));
	}

	override ensureCsrfToken(): Observable<void> {
		return this.http.get<{ csrfToken: string }>(this.url(ROUTES.csrf), this.onPage()).pipe(
			tap((response) => this.csrfTokens.remember(response.csrfToken)),
			map(() => undefined),
		);
	}

	override startSignup(input: StartSignupInput): Observable<PendingSignupView> {
		return this.http.post<PendingSignupView>(this.url(ROUTES.signupStart), input, this.onPage());
	}

	override currentSignup(): Observable<PendingSignupView | null> {
		return this.http.get<{ pending: PendingSignupView | null }>(this.url(ROUTES.signup)).pipe(
			map((response) => response.pending ?? null),
			// Nothing in flight and no way to ask are the same thing to the form: it renders an
			// empty registration. Failing loudly here would put an error banner over a page the
			// visitor has done nothing wrong on.
			catchError(() => of(null)),
		);
	}

	override discardSignup(): Observable<void> {
		return this.http.delete<void>(this.url(ROUTES.signup)).pipe(
			map(() => undefined),
			// Best effort by design. This fires as the screen is being torn down, so there is
			// nobody left to tell, and the record TTLs out regardless — the DELETE only makes
			// the ending prompt.
			catchError(() => of(undefined)),
		);
	}

	override updateSignupField(field: 'email' | 'phone', value: string): Observable<PendingSignupView> {
		return this.http.post<PendingSignupView>(this.url(ROUTES.signupField), { field, value }, this.onPage());
	}

	override requestSignupOtp(field: 'email' | 'phone'): Observable<PendingSignupView> {
		return this.http.post<PendingSignupView>(this.url(ROUTES.signupOtpRequest), { field }, this.onPage());
	}

	override verifySignupOtp(field: 'email' | 'phone', code: string): Observable<SignupOtpVerifyResult> {
		return this.http.post<SignupOtpVerifyResult>(this.url(ROUTES.signupOtpVerify), { field, code }, this.onPage());
	}

	override finaliseSignup(input: FinaliseSignupRequest): Observable<AuthSessionResult> {
		// No identifiers. The server finalises from what it verified, so there is nothing here
		// for a tampered form to substitute.
		return this.http.post<AuthSessionResult>(this.url(ROUTES.signupFinalise), input, this.onPage());
	}

	override signInFromSignup(field: 'email' | 'phone'): Observable<AuthSessionResult> {
		return this.http.post<AuthSessionResult>(this.url(ROUTES.signupSignInExisting), { field }, this.onPage());
	}

	override startOAuth(provider: SocialProvider): Observable<OAuthStartResult> {
		return this.http.post<OAuthStartResult>(this.url(ROUTES.oauthState), { provider }, this.onPage());
	}

	override verifyGoogle(input: {
		stateId: string;
		credential: string;
		nonce: string | null;
	}): Observable<OAuthVerifyResult> {
		return this.http.post<OAuthVerifyResult>(this.url(ROUTES.oauthGoogle), input, this.onPage());
	}

	override verifyFacebook(input: { stateId: string; accessToken: string }): Observable<OAuthVerifyResult> {
		return this.http.post<OAuthVerifyResult>(this.url(ROUTES.oauthFacebook), input, this.onPage());
	}

	override loginMethods(): Observable<LoginMethodsView> {
		return this.http.get<LoginMethodsView>(this.url(ROUTES.loginMethods), this.onPage());
	}

	override sessionNotice(): Observable<string | null> {
		return this.http.get<SessionNoticeResponse>(this.url(ROUTES.sessionNotice)).pipe(
			map((response) => response.signedOutAt),
			// A quiet question: any failure just leaves the line out.
			catchError(() => of(null)),
		);
	}

	override requestStepUp(channel: 'email' | 'sms'): Observable<void> {
		return this.http
			.post<unknown>(this.url(ROUTES.stepUpRequest), { channel }, this.onPage())
			.pipe(map(() => undefined));
	}

	override connectIdentity(
		input: { provider: SocialProvider; stateId: string; credential: string; nonce: string | null } & StepUpProof,
	): Observable<LoginMethodsView> {
		return this.http.post<LoginMethodsView>(this.url(ROUTES.oauthConnect), input, this.onPage());
	}

	override setPassword(input: { newPassword: string } & StepUpProof): Observable<LoginMethodsView> {
		return this.http.post<LoginMethodsView>(this.url(ROUTES.passwordSet), input, this.onPage());
	}

	override disconnectIdentity(input: { provider: SocialProvider } & StepUpProof): Observable<LoginMethodsView> {
		return this.http.post<LoginMethodsView>(this.url(ROUTES.oauthDisconnect), input, this.onPage());
	}

	override loginWithPassword(input: PasswordLoginInput): Observable<AuthSessionResult> {
		return this.http.post<AuthSessionResult>(this.url(ROUTES.passwordLogin), input, this.onPage());
	}

	override requestLoginOtp(identifier: string, purpose: 'login'): Observable<void> {
		return this.http
			.post<unknown>(this.url(ROUTES.otpRequest), { identifier, purpose }, this.onPage())
			.pipe(map(() => undefined));
	}

	override verifyLoginOtp(input: LoginOtpVerifyInput): Observable<AuthSessionResult> {
		return this.http.post<AuthSessionResult>(this.url(ROUTES.otpVerify), input, this.onPage());
	}

	override requestPasswordReset(identifier: string): Observable<void> {
		return this.http
			.post<unknown>(this.url(ROUTES.passwordForgot), { identifier }, this.onPage())
			.pipe(map(() => undefined));
	}

	override resetPassword(input: PasswordResetInput): Observable<void> {
		return this.http.post<void>(this.url(ROUTES.passwordReset), input, this.onPage());
	}

	override readActivation(token: string): Observable<ActivationReadResponse> {
		return this.http.post<ActivationReadResponse>(this.url(ROUTES.activateRead), { token }, this.onPage());
	}

	override activateAccount(input: ActivateCustomerRequest): Observable<AuthSessionResult> {
		return this.http.post<AuthSessionResult>(this.url(ROUTES.activate), input, this.onPage());
	}

	override verifyEmail(token: string): Observable<EmailLinkResult> {
		return this.http.post<EmailLinkResult>(this.url(ROUTES.emailVerify), { token }, this.onPage());
	}

	override logout(): Observable<void> {
		return this.http.post<void>(this.url(ROUTES.logout), {});
	}

	override refreshSession(): Observable<void> {
		// Rotation replaces the session's CSRF token and sets it only as an API-host cookie, so
		// the new value has to be fetched. A failed fetch must not read as a failed rotation:
		// the session is fine, and the next unsafe request recovers the token itself.
		return this.http
			.post<unknown>(this.url(ROUTES.refresh), {})
			.pipe(switchMap(() => this.ensureCsrfToken().pipe(catchError(() => of(undefined)))));
	}

	/**
	 * Compared against the path only, so a query string or the configured API origin cannot
	 * change the answer — and an unrelated URL that merely CONTAINS one of these strings
	 * cannot be mistaken for it, which a `includes()` check would allow.
	 */
	override isCredentialEndpoint(url: string): boolean {
		const path = pathOf(url);
		return CREDENTIAL_ROUTES.includes(path);
	}

	override isSessionEstablishingEndpoint(url: string): boolean {
		const path = pathOf(url);
		return SESSION_ESTABLISHING_ROUTES.includes(path);
	}
}

/**
 * Extracts the path from an absolute or relative URL without assuming either form.
 *
 * `URL` needs a base for a relative input; the base is a throwaway origin used only to make
 * parsing total. A malformed URL falls back to the raw string minus its query, so the caller
 * still gets a defined answer rather than an exception thrown out of an interceptor.
 */
function pathOf(url: string): string {
	try {
		return new URL(url, 'http://placeholder.invalid').pathname;
	} catch {
		return url.split('?')[0] as string;
	}
}
