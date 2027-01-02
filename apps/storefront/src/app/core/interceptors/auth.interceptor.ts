import {
	HttpErrorResponse,
	HttpEvent,
	HttpEventType,
	HttpHandler,
	HttpInterceptor,
	HttpRequest,
} from '@angular/common/http';
import { effect, inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';

import {
	CSRF_HEADER_NAME,
	RefreshCoordinator,
	hasBrowserCookieJar,
	isForbidden,
	isUnauthorized,
	isUnrecoverableRefusal,
	isUnsafeMethod,
	readRefusalReason,
	withBrowserLock,
} from '@saha-textile/http-transport';
import { Observable, catchError, firstValueFrom, from, switchMap, tap, throwError } from 'rxjs';

import { StorefrontAuthGateway } from '@core/auth/auth-gateway';
import { CsrfTokens } from '@core/auth/csrf-tokens';
import { AuthStore } from '@core/state/auth.store';
import { SettingStore } from '@core/state/setting.store';
import { NotificationService } from '@data-access/services/notification.service';

/**
 * Web Locks are scoped per origin, and the name is audience-specific so that an origin ever
 * shared with the admin would not serialise two unrelated sessions against each other.
 */
const SESSION_REFRESH_LOCK = 'saha-textile-storefront-session-refresh';

/**
 * Session transport for storefront API calls.
 *
 * The `Authorization: Bearer` branch that used to live here is gone. It read a token out
 * of client state, and no such token exists any more: the locked model is API-set
 * `httpOnly` cookies the browser cannot read, so what this interceptor does for
 * authentication is send credentials, echo the double-submit CSRF value, and recover a
 * single expired-access `401`.
 *
 * `withCredentials` is unconditional because the API is a different origin in every
 * environment (`localhost:4000` locally), and cookies are not attached cross-origin
 * without it. The API pairs this with an exact CORS allowlist — credentials are never
 * combined with a wildcard origin.
 *
 * The CSRF header is attached only to unsafe methods, matching the API's guard: safe
 * methods pass without it, unsafe methods carrying a session cookie fail closed.
 *
 * The CSRF header name, the safe/unsafe method split and the refresh
 * single-flight coordinator come from `@saha-textile/http-transport`. They are one half of a
 * contract with the API, identical for both audiences. What stays here is storefront policy:
 * maintenance-mode routing and which store to clear.
 *
 * ## 401 recovery (auth pass 3c)
 *
 * A `401` on an ordinary request means the short-lived access cookie lapsed while the
 * refresh cookie is very likely still good. Rather than dropping the user, the request is
 * rotated once and replayed.
 *
 * Seven rules make that safe rather than a source of new failure modes:
 *
 * 1. **One rotation per tab, never one per request.** An expired access cookie fails EVERY
 *    in-flight request at once. `RefreshCoordinator` makes the first 401 perform the rotation
 *    and the rest join it, because the API's rotation is atomic and reuse-detecting — a
 *    losing concurrent rotation presents a token that was just rotated away, which is
 *    indistinguishable from theft and revokes the whole refresh family. Racing here would
 *    log the user out for the crime of loading two requests at once.
 * 2. **One rotation across tabs.** The coordinator cannot see the tab next to it, and two
 *    tabs share one cookie jar. `withBrowserLock` closes that window with the Web Locks API,
 *    falling through where it is unavailable. A follower that waits and then rotates again is
 *    fine: the leader has already set a new cookie, so no reuse is detected.
 * 3. **Never on a credential endpoint.** A 401 from login, registration, OTP or recovery
 *    means the credential was refused; rotating would be pointless, and rotating after a
 *    failed rotation would be infinite. The gateway classifies this, because the gateway is
 *    the file that owns route paths.
 * 4. **A missing CSRF token is acquired, not treated as defeat.** The token lives in memory,
 *    so a reload or a returning visitor starts without one while the session is still valid.
 *    Rotation would 403, so one is fetched — the API's CSRF policy exists for this.
 * 5. **The replay uses the new CSRF token.** Rotation replaces `csrfSecretHash` server-side,
 *    so `refreshSession` fetches the new token and `prepare` reads it for the replay.
 *    Replaying with the old header would fail closed with a 403 and read as an auth failure.
 * 6. **One verdict per session.** `latchOnFailure` stops a failed rotation from being retried
 *    on every subsequent 401; a visitor who is simply anonymous pays one recovery attempt,
 *    not one per protected request. It clears only on a response that PROVES a session
 *    exists — not on logout or a password reset, both of which succeed by ending one.
 * 7. **Believe the API when it says recovery is impossible.** A session-bound 401 may name a
 *    `reason` (auth pass 4b). `session_revoked` and `account_inactive` describe states the
 *    same act made unrotatable — the refresh token died with the session — so the round-trip
 *    is skipped. Everything else, INCLUDING a refusal that names no reason, still rotates:
 *    absence of a reason must never be read as a verdict.
 *
 * Replaying the original request is safe because a 401 is raised by the API's global session
 * guard BEFORE any handler runs, so the first attempt had no effect to duplicate. That is a
 * different question from the transport package's `isRetryable`, which governs retrying
 * TRANSIENT failures and refuses unsafe methods precisely because those may have landed.
 */
/**
 * A rotation refused for the CSRF token specifically, rather than for the session.
 *
 * The API answers 403 only when session cookies are present and the double-submit half is
 * missing or mismatched — which is precisely the recoverable case. A missing session answers
 * 401 and must not be retried.
 */
function isCsrfRefusal(error: unknown): boolean {
	return error instanceof HttpErrorResponse && isForbidden({ status: error.status });
}

@Injectable()
export class AuthInterceptor implements HttpInterceptor {
	private router = inject(Router);
	private notificationService = inject(NotificationService);
	private authStore = inject(AuthStore);
	private settingStore = inject(SettingStore);
	private gateway = inject(StorefrontAuthGateway);
	private csrfTokens = inject(CsrfTokens);

	/**
	 * Held on the interceptor because it is a singleton: one coordinator per application is
	 * what makes "one rotation" true. A per-request instance would coordinate nothing.
	 */
	private readonly refresh = new RefreshCoordinator({ latchOnFailure: true });

	public isMaintenanceModeOn: boolean = false;

	constructor() {
		// Only READ settings here (for maintenance mode). App-init data loads live
		// in App: firing an HTTP request from an interceptor constructor triggers a
		// circular HTTP_INTERCEPTORS dependency (the SignalStore rxMethod fires the
		// request synchronously, unlike the old async NGXS dispatch).
		effect(() => {
			this.isMaintenanceModeOn = this.settingStore.setting()?.maintenance?.maintenance_mode!;
		});
	}

	intercept<T>(req: HttpRequest<T>, next: HttpHandler): Observable<HttpEvent<T>> {
		// If Maintainance Mode On
		if (this.isMaintenanceModeOn) {
			void this.router.navigate(['/maintenance']);
		}

		return this.send(req, next, true);
	}

	/** `mayRecoverCsrf` is false on the replay, so a refused token is retried exactly once. */
	private send<T>(req: HttpRequest<T>, next: HttpHandler, mayRecoverCsrf: boolean): Observable<HttpEvent<T>> {
		const isCredentialCall = this.gateway.isCredentialEndpoint(req.url);

		return next.handle(this.prepare(req)).pipe(
			tap((event) => {
				// Proof that a session now exists makes any earlier "session is gone" verdict
				// obsolete. Deliberately narrower than `isCredentialEndpoint`: logout and
				// password reset succeed by ENDING a session, and un-latching on those would
				// buy one pointless rotation on every later 401.
				if (event.type !== HttpEventType.Response) return;
				if (this.gateway.isSessionEstablishingEndpoint(req.url)) this.refresh.reset();
			}),
			catchError((error: HttpErrorResponse) => {
				if (mayRecoverCsrf && readRefusalReason(error.error) === 'csrf_rejected') {
					return this.reacquireCsrfAndReplay(req, next, error);
				}
				if (error.status !== 401) return throwError(() => error);

				const refused = isUnrecoverableRefusal(readRefusalReason(error.error));
				if (isCredentialCall || !this.canAttemptRefresh()) {
					this.onSessionLost(refused);
					return throwError(() => error);
				}

				// Rule 7. A revoked session or a deactivated account cannot be rotated back
				// into existence, so skip the round-trip. A refusal carrying no reason still
				// rotates, which keeps every pre-4b behaviour exactly as it was.
				if (refused) {
					this.onSessionLost(true);
					return throwError(() => error);
				}

				return this.rotateAndReplay(req, next, error);
			}),
		);
	}

	/** Applies the transport contract. Called again for the replay so the CSRF value is fresh. */
	private prepare<T>(req: HttpRequest<T>): HttpRequest<T> {
		const prepared = req.clone({ withCredentials: true });

		const csrfToken = this.csrfTokens.current();
		if (csrfToken && isUnsafeMethod(prepared.method)) {
			return prepared.clone({ setHeaders: { [CSRF_HEADER_NAME]: csrfToken } });
		}
		return prepared;
	}

	/**
	 * Recovers a refused CSRF token: this tab's copy is missing, or another tab rotated it.
	 *
	 * Replaying is safe because the guard refuses before any handler runs. If the token cannot
	 * be fetched, the caller gets the original refusal: it asked about its request, not this.
	 */
	private reacquireCsrfAndReplay<T>(
		req: HttpRequest<T>,
		next: HttpHandler,
		original: HttpErrorResponse,
	): Observable<HttpEvent<T>> {
		return from(this.csrfTokens.acquire(() => firstValueFrom(this.gateway.ensureCsrfToken()))).pipe(
			catchError(() => throwError(() => original)),
			switchMap(() => this.send(req, next, false)),
		);
	}

	private rotateAndReplay<T>(
		req: HttpRequest<T>,
		next: HttpHandler,
		original: HttpErrorResponse,
	): Observable<HttpEvent<T>> {
		const rotated = this.refresh
			.run(() => withBrowserLock(SESSION_REFRESH_LOCK, () => this.rotate()))
			.then(
				() => 'back' as const,
				// Refused, the session is over. A renewal the API did not answer says nothing about it.
				(error: unknown) =>
					error instanceof HttpErrorResponse && isUnauthorized({ status: error.status })
						? ('gone' as const)
						: ('unanswered' as const),
			);
		return from(rotated).pipe(
			switchMap((session) => {
				if (session !== 'back') return this.replayAsGuest(req, next, original, session === 'gone');
				return next.handle(this.prepare(req)).pipe(
					catchError((retryError: HttpErrorResponse) => {
						// Only a second 401 means the rotation did not actually help. Any
						// other failure is the request's own problem and must not be
						// reported as a lost session.
						if (retryError.status === 401)
							this.onSessionLost(isUnrecoverableRefusal(readRefusalReason(retryError.error)));
						return throwError(() => retryError);
					}),
				);
			}),
		);
	}

	/**
	 * Rotation itself failed (or was already known to fail): the session really is gone.
	 *
	 * The API clears a dead session's cookies when it refuses the rotation, so this browser is a guest from here. A
	 * request the API refused only as "expired" is therefore asked once more as that guest: a page anyone may use (the
	 * bag, the cookie choices, "who am I") answers, so a shopper whose session ended still sees their guest bag
	 * instead of an empty one. A route that needs an account refuses again, and the caller is given the ORIGINAL 401:
	 * it asked about its request, not about our recovery attempt. Any other refusal is surfaced as it was.
	 */
	private replayAsGuest<T>(
		req: HttpRequest<T>,
		next: HttpHandler,
		original: HttpErrorResponse,
		gone: boolean,
	): Observable<HttpEvent<T>> {
		this.onSessionLost(gone);
		if (readRefusalReason(original.error) !== 'session_expired') return throwError(() => original);
		return next
			.handle(this.prepare(req))
			.pipe(
				catchError((retryError: HttpErrorResponse) =>
					throwError(() => (retryError.status === 401 ? original : retryError)),
				),
			);
	}

	/**
	 * Rotates the session, acquiring a CSRF token only if the API says that is what was
	 * missing.
	 *
	 * Rotation is an unsafe, cookie-authenticated POST, so it needs the CSRF token — and the
	 * token lives in memory while the access and refresh cookies persist. Closing the browser
	 * and returning therefore leaves a valid session with no token in hand, and refusing to
	 * rotate there used to log that user out.
	 *
	 * Acquiring the token FIRST fixed that, but charged the cost to the wrong people: every
	 * anonymous visitor paid an extra round-trip on first paint to fetch a token for a session
	 * they do not have. Asking first is better because the API's two refusals are
	 * distinguishable, which `apps/api/e2e/session-rotation.mjs` asserts rather than assumes:
	 *
	 * - **403** — session cookies present, CSRF half missing. Recoverable: fetch a token and
	 *   retry once. The retry picks up the token because the request is rebuilt by `prepare`.
	 * - **401** — no session at all. Nothing to recover; let it fail and latch.
	 *
	 * So an anonymous first load costs one request instead of two, and a returning visitor
	 * pays three and gets their session back. Both paths sit inside the coordinator, so the
	 * whole sequence is single-flighted.
	 *
	 * No recursion risk: the refresh route is a credential endpoint, so its own failures never
	 * re-enter recovery.
	 */
	private async rotate(): Promise<void> {
		try {
			await firstValueFrom(this.gateway.refreshSession());
		} catch (error) {
			if (!isCsrfRefusal(error)) throw error;

			await firstValueFrom(this.gateway.ensureCsrfToken());
			await firstValueFrom(this.gateway.refreshSession());
		}
	}

	/**
	 * Whether recovery is worth attempting at all.
	 *
	 * Only server rendering is excluded: there is no cookie jar to populate and no user agent
	 * to carry the result, so the requests could never help.
	 */
	private canAttemptRefresh(): boolean {
		return hasBrowserCookieJar();
	}

	/** `gone`: the API refused the session itself, rather than not answering whether it can be renewed. */
	private onSessionLost(gone: boolean): void {
		this.notificationService.notification = false;
		this.authStore.authClear(gone);
	}
}
