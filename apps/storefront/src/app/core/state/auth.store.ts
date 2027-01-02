import { computed, inject } from '@angular/core';
import { Router } from '@angular/router';

import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import { lostCodeOf } from '@saha-textile/http-transport';
import { firstValueFrom } from 'rxjs';

import { type AuthUser, StorefrontAuthGateway } from '@core/auth/auth-gateway';
import { refusalCode } from '@core/auth/refusal-code';

import { AccountStore } from './account.store';

import type { ActivateCustomerRequest, FinaliseSignupRequest } from '@saha-textile/contracts';

/**
 * Storefront session facade.
 *
 * ## What changed and why
 *
 * This store previously seeded a hard-coded `FAKE_ACCESS_TOKEN` in `onInit` so the app
 * rendered as signed-in with no backend involved. That is removed. Two separate problems
 * it caused:
 *
 * 1. **It lied.** `isAuthenticated` was true before anyone authenticated, so guards,
 *    account pages and the header all displayed a session that did not exist. Any bug in
 *    real authorization would have been invisible behind it.
 * 2. **It trained the wrong shape.** A token held in client state implies the client
 *    forwards a credential. The locked model is the opposite: the API sets `httpOnly`
 *    cookies the browser cannot read, and the client holds no credential at all.
 *
 * So this store now holds only **sanitized identity plus a resolution status**, and every
 * transition comes from a real API response through {@link StorefrontAuthGateway}. The
 * status is three-valued on purpose: `unknown` (bootstrap has not answered yet) must not
 * be confused with `anonymous` (the API said no), or a guard would bounce a signed-in
 * customer to the login page during hydration.
 *
 * Nothing here is persisted to `localStorage`, `sessionStorage` or IndexedDB. The session
 * survives a reload because the cookie does, and `bootstrap()` re-reads it from `/me`.
 */
export type SessionStatus = 'unknown' | 'anonymous' | 'authenticated';

interface AuthStateModel {
	status: SessionStatus;
	user: AuthUser | null;
	/** Transloco key for the last failure, cleared on the next attempt. Never a raw sentence. */
	error: string | null;
	pending: boolean;
	/**
	 * Known, not only assumed: the person signed out here, or the API answered that nobody is signed in. An API that gave
	 * no answer leaves it as it was, although nobody is shown as signed in then. What this browser holds of a customer
	 * (the copy of their bag) goes only on this.
	 */
	sessionGone: boolean;
}

const INITIAL: AuthStateModel = { status: 'unknown', user: null, error: null, pending: false, sessionGone: false };

/**
 * Failure states are Transloco KEYS, not sentences.
 *
 * Two reasons. Developer-owned UI chrome is Machine-1 content and must be translated
 * reactively rather than carried as literal English through TypeScript. And the API
 * answers login, registration and recovery generically so responses cannot be used to
 * discover which addresses are registered — surfacing a server-supplied message would risk
 * handing that signal back, so each action resolves to one fixed key instead.
 */
const ERROR_KEYS = {
	credentials: 'sign_in_failed',
	registration: 'registration_failed',
	generic: 'something_went_wrong_please_try_again',
	otpCode: 'invalid_or_expired_code',
	resetToken: 'invalid_or_expired_reset_link',
	/** An account link (activation, "verify your email") that did nothing and gave no reason. */
	link: 'link_invalid',
} as const;

/** That no answer came, which says nothing about what was typed or about the link; else the screen's own words. */
const failedKey = (error: unknown, own: string): string => lostCodeOf(error) ?? own;

/** The words for a code or an email that cannot go now, when that is the reason the API gave; else the general ones. */
const notSentKey = (error: unknown, reason: 'otp_not_sent' | 'email_not_sent'): string =>
	failedKey(error, refusalCode(error) === reason ? reason : ERROR_KEYS.generic);

/** What a "verify your email" link did: signed in or not, or the reason it did nothing (`link_used`, …). */
export type EmailLinkOutcome = { signedIn: boolean } | { refusal: string };

export const AuthStore = signalStore(
	{ providedIn: 'root' },
	withState<AuthStateModel>(INITIAL),
	withComputed((store) => ({
		isAuthenticated: computed(() => store.status() === 'authenticated'),
		/** True only while the session is genuinely undetermined — never after a real answer. */
		isResolving: computed(() => store.status() === 'unknown'),
		email: computed(() => store.user()?.email ?? ''),
	})),
	withMethods(
		(
			store,
			gateway = inject(StorefrontAuthGateway),
			accountStore = inject(AccountStore),
			router = inject(Router),
		) => {
			function applySession(user: AuthUser): void {
				patchState(store, { status: 'authenticated', user, error: null, pending: false, sessionGone: false });
			}

			function applyAnonymous(error: string | null = null): void {
				patchState(store, { status: 'anonymous', user: null, error, pending: false });
			}

			function applyGone(): void {
				applyAnonymous();
				patchState(store, { sessionGone: true });
			}

			return {
				/**
				 * Resolves the session from cookies once per app load. Also fetches the CSRF
				 * token, because every later state-changing request has to echo it.
				 */
				async bootstrap(): Promise<void> {
					try {
						const user = await firstValueFrom(gateway.currentUser());
						if (user) {
							applySession(user);
							accountStore.loadUser();
						} else {
							applyGone();
						}
					} catch {
						// Refused, and then the interceptor has said what became of the session, or not answered:
						// one that cannot be confirmed is never shown as signed in.
						applyAnonymous();
					}
					try {
						await firstValueFrom(gateway.ensureCsrfToken());
					} catch {
						// A missing CSRF token must not block rendering; the first unsafe
						// request will fail closed and surface it, which is the safe order.
					}
				},

				async loginWithPassword(input: {
					identifier: string;
					password: string;
					rememberMe?: boolean;
				}): Promise<boolean> {
					patchState(store, { pending: true, error: null });
					try {
						const result = await firstValueFrom(gateway.loginWithPassword(input));
						applySession(result.user);
						accountStore.loadUser();
						await firstValueFrom(gateway.ensureCsrfToken());
						return true;
					} catch (error) {
						applyAnonymous(failedKey(error, ERROR_KEYS.credentials));
						return false;
					}
				},

				/**
				 * Completes a signup that the SERVER already verified.
				 *
				 * Takes a password only when the signup began with one — the social paths set one
				 * later from the account page — plus the name, the terms box and the offers box. There are no
				 * identifiers here because there are none in the request: the API finalises from the
				 * values it proved, so nothing the form holds can be substituted at the moment an
				 * account is minted.
				 */
				async finaliseSignup(input: FinaliseSignupRequest): Promise<boolean> {
					patchState(store, { pending: true, error: null });
					try {
						const result = await firstValueFrom(gateway.finaliseSignup(input));
						applySession(result.user);
						accountStore.loadUser();
						await firstValueFrom(gateway.ensureCsrfToken());
						return true;
					} catch (error) {
						// Covers every refusal the flow can end on — an expired pending record, an
						// identifier that turned out to be taken, a conflict between two proven
						// identifiers. The STABLE code is kept as the error, not a generic key: the
						// registration screen renders it inline, and it is the only place the reason
						// reaches the person now that domain refusals are no longer also toasted.
						applyAnonymous(refusalCode(error, ERROR_KEYS.registration));
						return false;
					}
				},

				/**
				 * Signs in to the existing account a signup code just proved — the same proof a
				 * one-time-code login accepts, so no second code is asked for. Keeps the stable
				 * refusal code as the error, as `finaliseSignup` does, for the screen to render.
				 */
				async signInFromSignup(field: 'email' | 'phone'): Promise<boolean> {
					patchState(store, { pending: true, error: null });
					try {
						const result = await firstValueFrom(gateway.signInFromSignup(field));
						applySession(result.user);
						accountStore.loadUser();
						await firstValueFrom(gateway.ensureCsrfToken());
						return true;
					} catch (error) {
						applyAnonymous(refusalCode(error, ERROR_KEYS.registration));
						return false;
					}
				},

				/**
				 * Adopts a session minted by a verified provider token.
				 *
				 * The social routes may sign an EXISTING customer in, so the store has to be
				 * told about a session it did not create through a credential form.
				 */
				async adoptSocialSession(user: AuthUser): Promise<void> {
					applySession(user);
					accountStore.loadUser();
					await firstValueFrom(gateway.ensureCsrfToken());
				},

				/**
				 * True when the API took the request, for a registered address and an unregistered one
				 * alike. False when no code can go to anybody, or the API could not be reached.
				 */
				async requestLoginOtp(identifier: string, purpose: 'login' = 'login'): Promise<boolean> {
					patchState(store, { pending: true, error: null });
					try {
						await firstValueFrom(gateway.requestLoginOtp(identifier, purpose));
						patchState(store, { pending: false });
						return true;
					} catch (error) {
						patchState(store, { pending: false, error: notSentKey(error, 'otp_not_sent') });
						return false;
					}
				},

				async verifyLoginOtp(input: {
					identifier: string;
					code: string;
					rememberMe?: boolean;
				}): Promise<boolean> {
					patchState(store, { pending: true, error: null });
					try {
						const result = await firstValueFrom(gateway.verifyLoginOtp(input));
						applySession(result.user);
						accountStore.loadUser();
						await firstValueFrom(gateway.ensureCsrfToken());
						return true;
					} catch (error) {
						applyAnonymous(failedKey(error, ERROR_KEYS.otpCode));
						return false;
					}
				},

				/** Generic by design: success never confirms the identifier is registered. */
				async requestPasswordReset(identifier: string): Promise<boolean> {
					patchState(store, { pending: true, error: null });
					try {
						await firstValueFrom(gateway.requestPasswordReset(identifier));
						patchState(store, { pending: false });
						return true;
					} catch (error) {
						patchState(store, { pending: false, error: notSentKey(error, 'email_not_sent') });
						return false;
					}
				},

				async resetPassword(input: { token: string; newPassword: string }): Promise<boolean> {
					patchState(store, { pending: true, error: null });
					try {
						await firstValueFrom(gateway.resetPassword(input));
						// The API revoked every session for this account, including any this
						// browser held, so the local state must follow rather than linger.
						applyGone();
						return true;
					} catch (error) {
						patchState(store, { pending: false, error: failedKey(error, ERROR_KEYS.resetToken) });
						return false;
					}
				},

				/**
				 * Activate Account, for a customer staff created: the API turns the account active and
				 * signs the customer in. A refusal keeps its stable code as the error (`link_used`,
				 * `link_expired`, `link_invalid`, or a password rule) for the screen to say.
				 */
				async activateAccount(input: ActivateCustomerRequest): Promise<boolean> {
					patchState(store, { pending: true, error: null });
					try {
						const result = await firstValueFrom(gateway.activateAccount(input));
						applySession(result.user);
						accountStore.loadUser();
						await firstValueFrom(gateway.ensureCsrfToken());
						return true;
					} catch (error) {
						patchState(store, { pending: false, error: refusalCode(error, ERROR_KEYS.link) });
						return false;
					}
				},

				/**
				 * A "verify your email" link: the address is proven, and an account that may sign in
				 * is signed in. Says which, or why the link did nothing.
				 */
				async verifyEmail(token: string): Promise<EmailLinkOutcome> {
					try {
						const result = await firstValueFrom(gateway.verifyEmail(token));
						if (!result.user) return { signedIn: false };
						applySession(result.user);
						accountStore.loadUser();
						await firstValueFrom(gateway.ensureCsrfToken());
						return { signedIn: true };
					} catch (error) {
						return { refusal: refusalCode(error, ERROR_KEYS.link) };
					}
				},

				async logout(): Promise<void> {
					try {
						await firstValueFrom(gateway.logout());
					} catch {
						// Swallowed deliberately. `finally` alone would still reject, and every
						// caller is a click handler that has nothing useful to do with the
						// error — the local clear below is the part that matters to the user.
					} finally {
						// Clear locally even if the call failed: leaving the UI signed-in after
						// the user asked to leave is the worse outcome on a shared device.
						applyGone();
						accountStore.clear();
						void router.navigate(['/auth/login']);
					}
				},

				/**
				 * Drops local session state after a 401 that could not be recovered. `gone` says that the API
				 * refused the session itself; a renewal it did not answer leaves that open.
				 */
				authClear(gone: boolean): void {
					if (gone) applyGone();
					else applyAnonymous();
					accountStore.clear();
				},

				clearError(): void {
					patchState(store, { error: null });
				},
			};
		},
	),
);
