import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { lostCodeOf } from '@saha-textile/http-transport';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { dateWords } from '@core/i18n/date-language';
import { onceFor } from '@core/interceptors/once-saves';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';
import { saidRefusalKey } from '@shared/util/said-refusals';

import type {
	AdminProductList,
	AdminShippingOverview,
	AdminShippingRuleSetDetail,
	AdminShippingRuleSetRow,
	ShippingException,
	ShippingExceptionUpdate,
	ShippingExceptionWrite,
	ShippingRuleSetActivate,
	ShippingRuleSetActivateResult,
	ShippingRuleSetCreate,
	ShippingRuleSetSave,
	ShippingSettingsWrite,
	ShippingCartTryRequest,
	ShippingCartTryResult,
	ShippingTryRequest,
	ShippingTryResult,
} from '@saha-textile/contracts';

/** Every shipping screen reads under this key, so a save refreshes them all. */
/**
 * Settings change only through these pages, and every save refreshes them, so a read stays fresh
 * for half a minute: coming back to the tab doesn't cover the page with the loader again.
 */
export const SHIPPING_STALE_MS = 30_000;
export const SHIPPING_KEY = ['shipping'] as const;

/**
 * For a save whose failure the page explains in its own words (`shippingProblemKey`,
 * `fxProblemKey`): without it the global error toast showed a second, English notice beside the
 * page's own. The same marker the Purchases and Media gateways use.
 */
export const PAGE_EXPLAINS_ERRORS = { context: new HttpContext().set(QUIET_ERRORS, true) };

/** Admin › Shipping (brief approved 2026-11-19): overview, rule sets, Try it, exceptions. */
@Injectable({ providedIn: 'root' })
export class ShippingGateway {
	private readonly http = inject(HttpClient);
	private readonly base = (path = '') => `${runtimeConfig.apiUrl}/admin/shipping${path}`;
	private readonly id = (value: string) => encodeURIComponent(value);

	overview(): Observable<AdminShippingOverview> {
		return this.http.get<AdminShippingOverview>(this.base('/overview'));
	}

	saveSettings(body: ShippingSettingsWrite): Observable<AdminShippingOverview> {
		return this.http.post<AdminShippingOverview>(this.base('/settings'), body, PAGE_EXPLAINS_ERRORS);
	}

	ruleSets(): Observable<AdminShippingRuleSetRow[]> {
		return this.http.get<AdminShippingRuleSetRow[]>(this.base('/rule-sets'));
	}

	ruleSet(id: string): Observable<AdminShippingRuleSetDetail> {
		return this.http.get<AdminShippingRuleSetDetail>(this.base(`/rule-sets/${this.id(id)}`));
	}

	/** `copyOf` names the rule set a page copies when it lists several: each copy is a save of its own. */
	create(body: ShippingRuleSetCreate, copyOf?: string): Observable<AdminShippingRuleSetDetail> {
		const quiet = new HttpContext().set(QUIET_ERRORS, true);
		return this.http.post<AdminShippingRuleSetDetail>(this.base('/rule-sets'), body, {
			context: copyOf ? onceFor(copyOf, quiet) : quiet,
		});
	}

	save(id: string, body: ShippingRuleSetSave): Observable<AdminShippingRuleSetDetail> {
		return this.http.post<AdminShippingRuleSetDetail>(
			this.base(`/rule-sets/${this.id(id)}`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	activate(id: string, body: ShippingRuleSetActivate): Observable<ShippingRuleSetActivateResult> {
		return this.http.post<ShippingRuleSetActivateResult>(
			this.base(`/rule-sets/${this.id(id)}/activate`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	remove(id: string, revision: number): Observable<{ ok: boolean }> {
		return this.http.delete<{ ok: boolean }>(this.base(`/rule-sets/${this.id(id)}`), {
			params: { revision },
			...PAGE_EXPLAINS_ERRORS,
		});
	}

	tryIt(body: ShippingTryRequest): Observable<ShippingTryResult> {
		return this.http.post<ShippingTryResult>(this.base('/try'), body, PAGE_EXPLAINS_ERRORS);
	}

	/** Overview › Try any cart: priced with the live settings, the way checkout prices it. */
	tryCart(body: ShippingCartTryRequest): Observable<ShippingCartTryResult> {
		return this.http.post<ShippingCartTryResult>(this.base('/try-cart'), body, PAGE_EXPLAINS_ERRORS);
	}

	/** Category form: how many products read this category's charges, and how many set their own. */
	categoryUsage(categoryId: string): Observable<{ products: number; ownCharges: number }> {
		return this.http.get<{ products: number; ownCharges: number }>(
			this.base(`/category-usage/${this.id(categoryId)}`),
		);
	}

	exceptions(): Observable<ShippingException[]> {
		return this.http.get<ShippingException[]>(this.base('/exceptions'));
	}

	/** `updatedAt`: of the exception the pop-up was filled from, which the change is saved over. */
	saveException(
		id: string | null,
		body: ShippingExceptionWrite,
		updatedAt: string | null,
	): Observable<ShippingException> {
		const changed: ShippingExceptionUpdate = { ...body, expectedUpdatedAt: updatedAt };
		return this.http.post<ShippingException>(
			this.base(id ? `/exceptions/${this.id(id)}` : '/exceptions'),
			id ? changed : body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	removeException(id: string): Observable<{ ok: boolean }> {
		return this.http.delete<{ ok: boolean }>(this.base(`/exceptions/${this.id(id)}`), PAGE_EXPLAINS_ERRORS);
	}

	/** One product's title, for a product exception's row. */
	productTitle(id: string): Observable<{ id: string; title: string }> {
		return this.http.get<{ id: string; title: string }>(
			`${runtimeConfig.apiUrl}/admin/catalog/products/${this.id(id)}`,
		);
	}

	/** Live products by name or SKU, for building a cart to try a rule set on. */
	searchProducts(search: string): Observable<AdminProductList> {
		return this.http.get<AdminProductList>(`${runtimeConfig.apiUrl}/admin/catalog/products`, {
			params: { search, status: 'live', pageSize: 10 },
		});
	}
}

/**
 * `enabled` is for a page outside Shipping that only shows what the read gives (the product form's inherited
 * charges): it reads only for someone who holds See shipping, which the route asks. Shipping's own pages leave it out.
 */
export function injectShippingOverviewQuery(enabled: () => boolean = () => true) {
	const gateway = inject(ShippingGateway);
	return injectQuery(() => ({
		queryKey: [...SHIPPING_KEY, 'overview'],
		queryFn: () => firstValueFrom(gateway.overview()),
		staleTime: SHIPPING_STALE_MS,
		enabled: enabled(),
	}));
}

export function injectShippingRuleSetsQuery() {
	const gateway = inject(ShippingGateway);
	return injectQuery(() => ({
		queryKey: [...SHIPPING_KEY, 'rule-sets'],
		queryFn: () => firstValueFrom(gateway.ruleSets()),
		staleTime: SHIPPING_STALE_MS,
	}));
}

export function injectShippingExceptionsQuery(enabled: () => boolean = () => true) {
	const gateway = inject(ShippingGateway);
	return injectQuery(() => ({
		queryKey: [...SHIPPING_KEY, 'exceptions'],
		queryFn: () => firstValueFrom(gateway.exceptions()),
		staleTime: SHIPPING_STALE_MS,
		enabled: enabled(),
	}));
}

/**
 * The server's own refusal codes in a failed call, most specific first.
 *
 * The API's envelope `code` is always the transport outcome (`validation_failed`, `conflict`,
 * `forbidden`); the stable domain code (`stale_revision`, `super_admin_only`, …) travels in
 * `issues[].code` (API `common/coded-refusal.ts`). So the issues are read first, then the envelope.
 */
export function refusalCodes(error: unknown): string[] {
	const body = refusalBody(error);
	const issues = Array.isArray(body?.issues) ? body.issues.map((issue) => issue?.code) : [];
	return [...issues, body?.code].filter((code): code is string => typeof code === 'string');
}

interface RefusalIssue {
	code?: unknown;
	params?: Record<string, unknown>;
}

/** The API's error body, sometimes wrapped once more under `error` by the exception filter. */
function refusalBody(error: unknown): { code?: unknown; issues?: RefusalIssue[] } | undefined {
	const outer = (error as { error?: unknown } | null)?.error;
	const inner = outer && typeof outer === 'object' ? (outer as { error?: unknown }).error : undefined;
	return (inner && typeof inner === 'object' ? inner : outer) as
		{ code?: unknown; issues?: RefusalIssue[] } | undefined;
}

/** Who saved first and when, as a `stale_revision` refusal says (API `staleSaveRefusal`). */
export interface StaleSave {
	changedAt: string | null;
	changedBy: string | null;
	/** The same admin, from another tab or window. */
	byYou: boolean;
}

/** The stale-save details in a failed call, or null when it was refused for another reason. */
export function staleSave(error: unknown): StaleSave | null {
	const body = refusalBody(error);
	const issue = Array.isArray(body?.issues)
		? body.issues.find((candidate) => candidate?.code === 'stale_revision')
		: undefined;
	if (!issue) return null;
	const params = issue.params ?? {};
	return {
		changedAt: typeof params['changedAt'] === 'string' ? params['changedAt'] : null,
		changedBy: typeof params['changedBy'] === 'string' ? params['changedBy'] : null,
		byYou: params['changedByYou'] === 1,
	};
}

/** "00:58" for today, "19 Nov, 18:00" for another day: India time, English digits in both languages. */
export function savedAtWords(iso: string, now = new Date()): string {
	const at = new Date(iso);
	const zone = { timeZone: 'Asia/Kolkata' } as const;
	const sameDay =
		at.toLocaleDateString('en-IN', { ...zone, dateStyle: 'short' }) ===
		now.toLocaleDateString('en-IN', { ...zone, dateStyle: 'short' });
	const time = at.toLocaleTimeString('en-IN', { ...zone, hour: '2-digit', minute: '2-digit', hour12: false });
	if (sameDay) return time;
	return `${dateWords(at.toLocaleDateString('en-IN', { ...zone, day: 'numeric', month: 'short' }))}, ${time}`;
}

type Translate = (key: string, params?: Record<string, string>) => string;

/**
 * A save refused over someone else's newer work, in words: who saved first and when (shipping rules
 * brief, edge cases), "You … in another tab" for the same admin, and the plain line when the server
 * did not say. `prefix` picks the page's wording: `ship_err` (shipping pages) or `fx_err` (Currencies,
 * Payment method).
 */
export function staleSaveText(stale: StaleSave, prefix: 'ship_err' | 'fx_err', translate: Translate): string {
	if (!stale.changedAt) return translate(`${prefix}_stale_revision`);
	const when = savedAtWords(stale.changedAt);
	if (stale.byYou) return translate(`${prefix}_stale_revision_you`, { when });
	const name = stale.changedBy?.trim().split(/\s+/)[0] || translate('ship_someone_else');
	return translate(`${prefix}_stale_revision_by`, { name, when });
}

/**
 * The words for a failed shipping call: who and when on a stale save (the person's own may have got no answer, which
 * `shippingProblemKey` says), else `shippingProblemKey`.
 */
export function shippingProblemText(error: unknown, transloco: { translate: Translate }): string {
	const stale = lostCodeOf(error) ? null : staleSave(error);
	const translate: Translate = (key, params) => transloco.translate(key, params);
	return stale ? staleSaveText(stale, 'ship_err', translate) : translate(shippingProblemKey(error));
}

/**
 * The translation key for a failed shipping call: that no answer came, the server's code (`stale_revision`,
 * `rule_set_in_use`, `courier_not_connected`, …) as `ship_err_<code>`, or a general line.
 */
export function shippingProblemKey(error: unknown): string {
	const lost = lostCodeOf(error);
	if (lost) return lost;
	const code = refusalCodes(error).find((candidate) => KNOWN_PROBLEMS.has(candidate));
	return code ? `ship_err_${code}` : (saidRefusalKey(error) ?? 'ship_err_general');
}

const KNOWN_PROBLEMS = new Set([
	'stale_revision',
	'rule_set_in_use',
	'premade_locked',
	'courier_not_connected',
	'abroad_policy_not_built',
	'home_country_fixed',
	'rule_set_not_active',
	'rule_set_wrong_zone',
	'unknown_product',
	'unknown_category',
	'measurements_required',
	'unknown_variant',
	'bundle_not_on_sale',
]);
