import { resolveLegacyAddress, setLocalePrefixTest } from '@saha-textile/core-domain/legacy-resolve';

import {
	DEFAULT_LOCALE,
	FIRST_LOAD_WAIT_MS,
	isLocale,
	localeRedirectFor,
	type LocaleRedirect,
	retiredLocaleRedirect,
	waitAtMost,
} from './locale';

// Old addresses lose their language prefix before they are compared: the shop's own languages.
setLocalePrefixTest(isLocale);

/**
 * Storefront adapter for the core address rules. The rules themselves live in
 * core-domain. This file only keeps the in-process copies the middleware reads,
 * because the published core-domain build is CommonJS and Vite SSR cannot load it.
 */

interface SeoRedirectRow {
	sourcePath: string;
	statusCode: 301 | 302 | 410;
	targetPath?: string;
}

/**
 * The shop's own pages at a fixed address, without their language. Typed without a language, each goes to its
 * English page (301); an address that is neither here nor a live product, collection, post, account or sign-in page
 * is an old WordPress address and answers 410, a product's 404. Every page file under `pages/` with a fixed address belongs here.
 */
const LIVE_EXACT = new Set([
	'/about-us',
	'/contact-us',
	'/faq',
	'/blogs',
	'/offer',
	'/offers',
	'/gift-cards',
	'/privacy-policy',
	'/terms-conditions',
	'/refund-returns',
	'/shipping-policy',
	'/search',
	'/cart',
	'/checkout',
	'/checkout/payment-return',
	'/wishlist',
	'/compare',
	'/account',
	'/collections',
	'/videos',
]);

let rows: SeoRedirectRow[] = [];
let productSlugs = new Set<string>();
let collectionPaths = new Set<string>();
let loadedAt = 0;
let retryAt = 0;
let backoffMs = 0;
let catalogReady = false;
let refreshing: Promise<void> | null = null;

const CATALOG_TTL_MS = 15_000;
const MAX_BACKOFF_MS = 60_000;

export function setLegacyRedirectRows(next: readonly SeoRedirectRow[]): void {
	rows = [...next];
}

/** Slugs and collection paths that are real pages. A prefix alone is not enough. */
export function setLiveCatalog(next: { products?: readonly string[]; collections?: readonly string[] }): void {
	if (next.products) productSlugs = new Set(next.products);
	if (next.collections) collectionPaths = new Set(next.collections);
}

/** False until the live catalogue has loaded once, so a 410 cannot yet be trusted. */
export function legacyCatalogReady(): boolean {
	return catalogReady;
}

export function isLiveStorefrontPath(pathname: string): boolean {
	if (LIVE_EXACT.has(pathname)) return true;
	if (pathname.startsWith('/blog/')) return true;
	if (pathname.startsWith('/account/')) return true;
	if (pathname.startsWith('/auth/')) return true;
	if (pathname.startsWith('/product/')) {
		const slug = pathname.slice('/product/'.length).split('/')[0] as string;
		return slug.length > 0 && productSlugs.has(slug);
	}
	if (pathname.startsWith('/collections/')) {
		const rest = pathname.slice('/collections/'.length);
		return rest.length > 0 && collectionPaths.has(rest);
	}
	return false;
}

/** A Media share link's short form, `/s/<code>`, as admins send it. */
const SHARE_LINK = /^\/s\/[A-Za-z0-9]{16,64}\/?$/;
/**
 * Our payment link (orders brief K1): sahatextile.com/pay/<token>, as the payment-link email and SMS carry it. Like a
 * share link it opens in the visitor's language, and it is never an old WordPress address (those rules answer 410).
 */
const PAY_LINK = /^\/pay\/[A-Za-z0-9_-]{16,128}\/?$/;

export function storefrontAddress(
	pathAndQuery: string,
	rememberedLocale: string | undefined,
): LocaleRedirect | { status: 404 | 410 } | null {
	// A switched-off language's pages go to English before any saved redirect is consulted.
	const retired = retiredLocaleRedirect(pathAndQuery);
	if (retired) return retired;
	// A share link or our payment link opens in the visitor's own language. 302: it depends on who
	// asks, and it is never an old WordPress address, so it must not reach the legacy rules (410).
	const queryAt = pathAndQuery.indexOf('?');
	const pathname = queryAt === -1 ? pathAndQuery : pathAndQuery.slice(0, queryAt);
	if (SHARE_LINK.test(pathname) || PAY_LINK.test(pathname)) {
		const locale = isLocale(rememberedLocale) ? rememberedLocale : DEFAULT_LOCALE;
		const query = queryAt === -1 ? '' : pathAndQuery.slice(queryAt);
		return { status: 302, location: `/${locale}${pathname.replace(/\/$/, '')}${query}` };
	}
	const legacy = resolveLegacyAddress(pathAndQuery, rows, isLiveStorefrontPath);
	if (legacy?.status === 404 || legacy?.status === 410) return { status: legacy.status };
	if (legacy && legacy.location) return { status: legacy.status, location: legacy.location };
	return localeRedirectFor(pathAndQuery, rememberedLocale);
}

/** What changed since the copy held: a list left out came back unchanged (304) and keeps the copy's own. */
interface LiveCatalog {
	rows?: SeoRedirectRow[];
	products?: string[];
	collections?: string[];
}

/**
 * The tag each list came with. It goes back as `If-None-Match`, so a list that has not changed is answered 304 and
 * the copy keeps what it holds, instead of every copy downloading every list every 15 s (A-06).
 */
const tags = { redirects: '', live: '' };

/** A list, with its tag; null when the API says it has not changed since the tag this copy holds. */
async function readJson(url: string, signal: AbortSignal, tag: string): Promise<{ body: unknown; tag: string } | null> {
	const response = await fetch(url, { signal, headers: tag ? { 'if-none-match': tag } : {} });
	if (response.status === 304) return null;
	if (!response.ok) throw new Error(`${response.status} ${url}`);
	return { body: await response.json(), tag: response.headers.get('etag') ?? '' };
}

function toRows(body: unknown): SeoRedirectRow[] {
	if (!Array.isArray(body)) return [];
	return body.flatMap((row) => {
		if (!row || typeof row !== 'object') return [];
		const sourcePath = 'sourcePath' in row ? row.sourcePath : undefined;
		const statusCode = 'statusCode' in row ? row.statusCode : undefined;
		const targetPath = 'targetPath' in row ? row.targetPath : undefined;
		if (typeof sourcePath !== 'string') return [];
		if (statusCode !== 301 && statusCode !== 302 && statusCode !== 410) return [];
		return [{ sourcePath, statusCode, targetPath: typeof targetPath === 'string' ? targetPath : undefined }];
	});
}

const strings = (body: unknown, key: string): string[] => {
	const value = body && typeof body === 'object' && key in body ? (body as Record<string, unknown>)[key] : null;
	return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
};

async function loadCatalog(apiUrl: string): Promise<LiveCatalog> {
	const signal = AbortSignal.timeout(3000);
	const [redirects, live] = await Promise.all([
		readJson(`${apiUrl}/catalog/products/legacy-redirects`, signal, tags.redirects),
		readJson(`${apiUrl}/catalog/live-paths`, signal, tags.live),
	]);
	// Both read: only now do the tags move, so a failed half never leaves a tag for a list the copy does not hold.
	if (redirects) tags.redirects = redirects.tag;
	if (live) tags.live = live.tag;
	return {
		...(redirects ? { rows: toRows(redirects.body) } : {}),
		...(live ? { products: strings(live.body, 'products'), collections: strings(live.body, 'collections') } : {}),
	};
}

async function refresh(apiUrl: string): Promise<void> {
	try {
		const next = await loadCatalog(apiUrl);
		if (next.rows) setLegacyRedirectRows(next.rows);
		setLiveCatalog(next);
		catalogReady = true;
		loadedAt = Date.now();
		backoffMs = 0;
	} catch {
		// A failed read keeps the last good copy and waits longer each time (once there is a copy; see below).
		backoffMs = Math.min(Math.max(backoffMs * 2, 1000), MAX_BACKOFF_MS);
		retryAt = Date.now() + backoffMs;
	} finally {
		refreshing = null;
	}
}

/**
 * Reloads redirect rows and the live catalogue. A save shows up on the next refresh, and a stale copy keeps serving
 * while it refreshes.
 *
 * Until the catalogue has loaded once there is no copy to serve: every old address would answer 410 and a page could
 * be judged gone. So until then each request starts a load, or joins the one in flight, and waits for it for up to
 * `FIRST_LOAD_WAIT_MS` (the load carries on, up to `loadCatalog`'s 3 s, for the requests after). No backoff applies
 * before the first good load (5 Dec 2026: the shop started before the API, its early tries failed, and the growing
 * backoff kept the tables empty after the API was up, so old addresses answered 410 for up to a minute after a start).
 */
export async function refreshLegacyCatalog(apiUrl: string): Promise<void> {
	if (!catalogReady) {
		await waitAtMost((refreshing ??= refresh(apiUrl)), FIRST_LOAD_WAIT_MS);
		return;
	}
	const now = Date.now();
	if (now - loadedAt >= CATALOG_TTL_MS && now >= retryAt) refreshing ??= refresh(apiUrl);
}

/** Back to a server that has loaded nothing. */
export function resetLegacyCatalog(): void {
	rows = [];
	productSlugs = new Set();
	collectionPaths = new Set();
	loadedAt = 0;
	retryAt = 0;
	backoffMs = 0;
	catalogReady = false;
	refreshing = null;
	tags.redirects = '';
	tags.live = '';
}
