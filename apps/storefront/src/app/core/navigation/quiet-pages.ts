import { Location } from '@angular/common';
import { inject } from '@angular/core';
import { Router } from '@angular/router';

/**
 * The pages no popup opens on, one list for the newsletter and event popups (owner, 23 Dec 2026: "Keep it off those
 * pages"; for the event popup, "Yes, keep it off"). Never interrupt someone mid-purchase (the cart, checkout and its
 * payment return, a payment link's page), signing in or up, activating an account or confirming an email (all of
 * `/auth`), managing their account, or on the page their stop or newsletter-confirm link opened (`/offers`). Matched
 * without the language, so `/en/…` and `/bn/…` both count.
 */
export const QUIET_PATHS: readonly string[] = ['/cart', '/checkout', '/pay', '/account', '/auth', '/offers'];

/** Whether `path`, the address without its language as `Location.path()` gives it, is a quiet page or one under it. */
export function isQuietPath(path: string): boolean {
	const bare = path.split(/[?#]/)[0] as string;
	return QUIET_PATHS.some((prefix) => bare === prefix || bare.startsWith(`${prefix}/`));
}

/**
 * For a popup's moment (half the page scrolled, the 30 seconds, the pointer leaving): whether it must wait for the next
 * ordinary page. It must before the router's first navigation ends (a first load with the 30 seconds already spent)
 * and on a quiet page. The page is read from the address shown (`Location.path()`: `/bn/auth/login` is `/auth/login`),
 * never from `Router.url`, which says `/` until the first navigation ends. Call it in an injection context.
 */
export function injectPopupMustWait(): () => boolean {
	const router = inject(Router);
	const location = inject(Location);
	return () => !router.navigated || isQuietPath(location.path());
}
