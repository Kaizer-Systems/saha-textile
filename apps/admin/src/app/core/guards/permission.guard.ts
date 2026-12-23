import { Injectable, inject } from '@angular/core';
import {
	ActivatedRouteSnapshot,
	CanActivate,
	CanActivateChild,
	Router,
	RouterStateSnapshot,
	UrlTree,
} from '@angular/router';

import { AuthStore } from '@core/state/auth.store';

import type { PermissionCode } from '@saha-textile/contracts';

/**
 * A page every signed-in person uses, whatever their role: the dashboard (each tile asks its own permission), their own
 * account, the Worklist (each row shows only to those who may act on it) and their own notifications.
 */
export const SIGNED_IN = 'signed_in';

/** Every one of these permissions, as a server route that names several asks (`@RequirePermissions('a', 'b')`). */
export interface EveryPermission {
	readonly every: readonly PermissionCode[];
}

/**
 * What a route asks of the person opening it: one permission, a list of which ANY ONE is enough (as the menu's
 * `acl_permission`), `{ every: [...] }` when ALL are needed (as the menu's `permission` list), or `SIGNED_IN`.
 */
export type RoutePermission = PermissionCode | readonly PermissionCode[] | EveryPermission | typeof SIGNED_IN;

/**
 * A route's `data` entry for its permission. Written through this helper so a mistyped code fails the typecheck:
 * `data: asks('order.index')`, or `data: { kind: 'eInvoice', ...asks('order.index') }` beside other data.
 */
export const asks = (permission: RoutePermission): { permission: RoutePermission } => ({ permission });

/**
 * The same for a page whose own save asks the server for every one of several permissions: without all of them
 * the page could only be filled in and refused, so it does not open. `data: asksEvery('product.edit', 'product.price')`.
 */
export const asksEvery = (...every: PermissionCode[]): { permission: RoutePermission } => asks({ every });

/**
 * Opening a page by its address without its permission shows the admin's No access page (Users and Roles brief, "Fixed
 * in the same build"; Review A: every admin route asks its permission, a list means any one of them).
 *
 * It sits once on the back-office shell as `canActivateChild` (`app.routes.ts`), after `AuthGuard`, so it is asked for
 * every route under the shell. A lazy section's `data` in `routes/content.routes.ts` is its pages' default (the router
 * hands a parent with no page of its own down to its children); a child with its own `data` asks for that instead. A
 * page under the shell with no permission at all is refused, so a route added later without one is noticed at once.
 *
 * **Presentation only**, as `AuthGuard` is: the API checks every request again and is what actually refuses.
 */
@Injectable({
	providedIn: 'root',
})
export class PermissionGuard implements CanActivate, CanActivateChild {
	private authStore = inject(AuthStore);
	private router = inject(Router);

	/** On a route of its own: that route's permission, always. */
	canActivate(route: ActivatedRouteSnapshot, _state?: RouterStateSnapshot): boolean | UrlTree {
		return this.decide(route);
	}

	/**
	 * On the shell: every route below it that shows a page. A route that only groups others (a lazy section, a parent
	 * with children and no page) shows nothing itself and is passed; its pages are asked one by one.
	 */
	canActivateChild(childRoute: ActivatedRouteSnapshot): boolean | UrlTree {
		const showsPage = !!childRoute.component || !!childRoute.routeConfig?.loadComponent;
		return showsPage ? this.decide(childRoute) : true;
	}

	private decide(route: ActivatedRouteSnapshot): boolean | UrlTree {
		return this.holds(route.data?.['permission']) ? true : this.router.createUrlTree(['/error/403']);
	}

	/**
	 * Nothing asked (or anything that is not a code, a list, an `every` list or `SIGNED_IN`) is refused: the guard
	 * fails closed, and an empty list of either kind opens nothing.
	 */
	private holds(asked: unknown): boolean {
		if (asked === SIGNED_IN) return this.authStore.isAuthenticated();
		const held = this.authStore.permissions();
		const has = (code: unknown) => typeof code === 'string' && held.includes(code);
		if (typeof asked === 'string') return has(asked);
		if (Array.isArray(asked)) return asked.some(has);
		const every = (asked as { every?: unknown } | null | undefined)?.every;
		return Array.isArray(every) && every.length > 0 && every.every(has);
	}
}
