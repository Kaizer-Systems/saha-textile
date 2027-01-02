import { defineEventHandler, getRequestURL, send, setResponseHeaders } from 'h3';

import { DEFAULT_LOCALE, localeOfPath, refreshSupportedLocales, supportedLocales } from '../../app/core/i18n/locale';
import { serverApiUrl } from '../api-url';
import { hiddenFromSearch } from '../search-visibility';

/**
 * Pages the storefront itself owns, listed in every language beside the API's products,
 * categories and posts. About Us and Offer still hold the theme's demo content and stay out
 * (they are `noindex`); FAQ is added only once it has questions.
 */
const STATIC_PAGES = [
	'/blogs',
	'/collections',
	'/contact-us',
	'/privacy-policy',
	'/refund-returns',
	'/shipping-policy',
	'/terms-conditions',
	'/videos',
];

/** One part of a list too long for one file, as `/sitemap.xml` names it then. */
const SITEMAP_PART = /^\/sitemap-part-([1-9]\d{0,3})\.xml$/;

/** Whether the shop FAQ has any questions; an empty FAQ page is `noindex`. */
const faqHasRows = async () => {
	try {
		const response = await fetch(`${serverApiUrl()}/catalog/faq`, { signal: AbortSignal.timeout(5000) });
		if (!response.ok) return false;
		const rows = await response.json();
		return Array.isArray(rows) && rows.length > 0;
	} catch {
		return false;
	}
};

/**
 * `/sitemap.xml` and `/robots.txt`. The API gives the addresses in parts, each short enough for one file: while there
 * is one part `/sitemap.xml` is the list itself, and from the second it is an index that names a file for each part.
 * Middleware rather than a server route, because Analog puts every route under `/api`. Keep this file free of
 * TypeScript-only syntax and answer with `true`, for the same reasons as the locale middleware.
 */
export default defineEventHandler(async (event) => {
	if (event.method !== 'GET' && event.method !== 'HEAD') return;
	const req = event.node.req;
	const url = 'originalUrl' in req && typeof req.originalUrl === 'string' ? req.originalUrl : event.path;
	const path = url.split('?')[0];

	const originOf = () => {
		const { headers } = req;
		// HTTP/2 carries the host in `:authority`, which the plain URL helper does not read.
		const host = headers['x-forwarded-host'] ?? headers[':authority'] ?? headers.host;
		const requestUrl = getRequestURL(event, { xForwardedProto: true });
		return host ? `${requestUrl.protocol}//${host}` : requestUrl.origin;
	};

	const part = path === '/sitemap.xml' ? '1' : SITEMAP_PART.exec(path)?.[1];
	if (part) {
		const [response, withFaq] = await Promise.all([
			fetch(`${serverApiUrl()}/catalog/sitemap?part=${part}`, { signal: AbortSignal.timeout(5000) }).catch(
				() => null,
			),
			faqHasRows(),
		]);
		// The list became shorter since the index was read.
		if (path !== '/sitemap.xml' && response?.status === 404) {
			event.node.res.statusCode = 404;
			setResponseHeaders(event, { 'Cache-Control': 'no-store' });
			await send(event, 'There is no such part of the sitemap.', 'text/plain; charset=utf-8');
			return true;
		}
		if (!response?.ok) {
			event.node.res.statusCode = 503;
			setResponseHeaders(event, { 'Cache-Control': 'no-store', 'Retry-After': '60' });
			await send(event, 'The sitemap is unavailable.', 'text/plain; charset=utf-8');
			return true;
		}
		const answer = await response.json();
		if (path === '/sitemap.xml' && answer.parts > 1) {
			const origin = originOf();
			let files = '';
			for (let n = 1; n <= answer.parts; n += 1) {
				files += `<sitemap><loc>${origin}/sitemap-part-${n}.xml</loc></sitemap>`;
			}
			setResponseHeaders(event, { 'Cache-Control': 'public, max-age=3600' });
			await send(
				event,
				`<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${files}</sitemapindex>`,
				'application/xml; charset=utf-8',
			);
			return true;
		}
		await refreshSupportedLocales(serverApiUrl());
		const locales = supportedLocales();
		const own = withFaq ? [...STATIC_PAGES, '/faq'] : STATIC_PAGES;
		const paths = [
			...new Set([
				...answer.paths,
				// The shop's own pages are in the first part, and so in the one file of a short list.
				...(part === '1' ? locales.flatMap((locale) => own.map((page) => `/${locale}${page}`)) : []),
			]),
		].sort();
		const origin = originOf();
		// Each address names its other-language versions, the same pairs as the page heads.
		const listed = new Set(paths);
		let urls = '';
		for (const entry of paths) {
			const prefix = localeOfPath(entry);
			const rest = prefix ? entry.slice(prefix.length + 1) : entry;
			let alternates = '';
			for (const locale of locales) {
				const sibling = `/${locale}${rest}`;
				if (listed.has(sibling)) {
					alternates += `<xhtml:link rel="alternate" hreflang="${locale}" href="${origin}${sibling}"/>`;
				}
			}
			const fallback = `/${DEFAULT_LOCALE}${rest}`;
			if (alternates && listed.has(fallback)) {
				alternates += `<xhtml:link rel="alternate" hreflang="x-default" href="${origin}${fallback}"/>`;
			}
			urls += `<url><loc>${origin}${entry}</loc>${alternates}</url>`;
		}
		setResponseHeaders(event, { 'Cache-Control': 'public, max-age=3600' });
		await send(
			event,
			`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls}</urlset>`,
			'application/xml; charset=utf-8',
		);
		return true;
	}

	if (path === '/robots.txt') {
		setResponseHeaders(event, { 'Cache-Control': 'public, max-age=3600' });
		await send(
			event,
			// Staging and a development server ask every crawler to stay out (search-visibility.ts).
			hiddenFromSearch()
				? 'User-agent: *\nDisallow: /\n'
				: `User-agent: *\nAllow: /\n\nSitemap: ${originOf()}/sitemap.xml\n`,
			'text/plain; charset=utf-8',
		);
		return true;
	}
});
