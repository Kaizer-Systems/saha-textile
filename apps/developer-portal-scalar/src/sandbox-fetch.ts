/**
 * NEXT-GEN-UI · Scalar request path (portal brief A5, sandbox brief S1–S7)
 * What: the one fetch every Test Request goes through, for the sandbox and for your own computer.
 * Why: the API's sessions are httpOnly cookies with a double-submit CSRF token; nobody should copy
 * tokens by hand, and no check is relaxed for the reference.
 * How: send the browser's cookies (`credentials: 'include'`); for a write, echo the CSRF token of
 * the route's audience (admin or shop), fetched from the API's own CSRF route when none is held;
 * on a `csrf_rejected` refusal fetch a fresh token and retry once, as the docs tell any client to.
 * Tuning knobs: none; the audience of each route comes from the document's x-saha-textile-access.
 */

export type Audience = 'admin' | 'storefront';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'patch'];

interface RouteRule {
	method: string;
	pattern: RegExp;
	audience: Audience;
}

/** Which audience's session each operation reads, from the published document. */
export function routeRules(document: { paths?: Record<string, Record<string, unknown>> }): RouteRule[] {
	const rules: RouteRule[] = [];
	for (const [path, item] of Object.entries(document.paths ?? {})) {
		for (const method of HTTP_METHODS) {
			const operation = item[method] as { 'x-saha-textile-access'?: { audience?: Audience } } | undefined;
			if (!operation) continue;
			const source = path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^}]+\}/g, '[^/]+');
			rules.push({
				method: method.toUpperCase(),
				pattern: new RegExp(`^${source}$`),
				audience: operation['x-saha-textile-access']?.audience ?? 'storefront',
			});
		}
	}
	return rules;
}

/** The audience of a request to `server`: the document's rule, else what the path says. */
export function audienceOf(rules: RouteRule[], server: string, url: URL, method: string): Audience {
	const base = new URL(server, url).pathname.replace(/\/$/, '');
	const path = url.pathname.startsWith(base) ? url.pathname.slice(base.length) || '/' : url.pathname;
	const rule = rules.find((candidate) => candidate.method === method && candidate.pattern.test(path));
	if (rule) return rule.audience;
	return /^\/(admin|auth\/admin)(\/|$)/.test(path) ? 'admin' : 'storefront';
}

/** CSRF tokens held for one server, per audience; cleared when the person signed in changes. */
export class CsrfTokens {
	private readonly held = new Map<string, string>();

	constructor(private readonly fetcher: typeof fetch = (...args) => fetch(...args)) {}

	set(server: string, audience: Audience, token: string | null): void {
		if (token) this.held.set(`${server}|${audience}`, token);
		else this.held.delete(`${server}|${audience}`);
	}

	clear(): void {
		this.held.clear();
	}

	/** The held token, or a fresh one from the API's own CSRF route (works with or without a session). */
	async get(server: string, audience: Audience, fresh = false): Promise<string | null> {
		const key = `${server}|${audience}`;
		if (!fresh && this.held.has(key)) return this.held.get(key) ?? null;
		const route = audience === 'admin' ? '/auth/admin/csrf' : '/auth/csrf';
		try {
			const response = await this.fetcher(`${server.replace(/\/$/, '')}${route}`, { credentials: 'include' });
			const body = (await response.json()) as { csrfToken?: string };
			this.set(server, audience, body.csrfToken ?? null);
			return body.csrfToken ?? null;
		} catch {
			return null;
		}
	}
}

/** Whether an answer is the CSRF refusal (`403` with `reason: csrf_rejected`), worth one retry. */
async function isCsrfRefusal(response: Response): Promise<boolean> {
	if (response.status !== 403) return false;
	try {
		const body = (await response.clone().json()) as { reason?: string; error?: { reason?: string; code?: string } };
		return [body.reason, body.error?.reason, body.error?.code].includes('csrf_rejected');
	} catch {
		return false;
	}
}

/**
 * Scalar's `customFetch`: every Test Request, with the browser's cookies and, for a write, the
 * CSRF header. Scalar's own cookie header for the session scheme is dropped: the browser sends the
 * real httpOnly cookie, which no script can read.
 */
export function createSandboxFetch(options: {
	tokens: CsrfTokens;
	rules: () => RouteRule[];
	servers: () => string[];
	onSent?: () => void;
	fetcher?: typeof fetch;
}): typeof fetch {
	const send = options.fetcher ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
	return async (input, init) => {
		const original = new Request(input, init);
		const url = new URL(original.url);
		const server = options.servers().find((candidate) => original.url.startsWith(new URL(candidate, url).href));
		const headers = new Headers(original.headers);
		headers.delete('cookie');
		headers.delete('x-scalar-cookie');
		const build = (token: string | null) => {
			const next = new Headers(headers);
			if (token) next.set('x-csrf-token', token);
			return new Request(original, { headers: next, credentials: 'include' });
		};
		const method = original.method.toUpperCase();
		if (!server || SAFE_METHODS.has(method)) {
			const response = await send(build(null));
			options.onSent?.();
			return response;
		}
		const audience = audienceOf(options.rules(), server, url, method);
		const retry = original.clone();
		let response = await send(build(await options.tokens.get(server, audience)));
		if (await isCsrfRefusal(response)) {
			const token = await options.tokens.get(server, audience, true);
			response = await send(new Request(retry, { headers: build(token).headers, credentials: 'include' }));
		}
		options.onSent?.();
		return response;
	};
}
