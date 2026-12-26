import { browserOrigin, isGatewayHost } from './gateway-hosts.ts';

/** A request as the handlers see it, and the answer they give. */
export interface Incoming {
	method: string;
	path: string;
	query: URLSearchParams;
	headers: Readonly<Record<string, string | undefined>>;
	body: string;
}

export interface Answer {
	status: number;
	type: string;
	body: string;
	headers?: Record<string, string>;
}

/**
 * Where an answer's links point. A call that came through the test-only redirect (its gateway host in
 * `x-forwarded-host`, or in `Host` on the agents' path) gets the gateway's own hosts, as the gateway would give them:
 * the API host it asked, and the payer pages' host (`www.sandbox.paypal.com`, `test.ccavenue.com`). A call made to the
 * simulator's own address gets that address.
 */
export function linkBases(request: Pick<Incoming, 'headers'>, own: string): { api: string; browser: string } {
	const asked = String(request.headers['x-forwarded-host'] ?? request.headers['host']);
	return isGatewayHost(asked)
		? { api: `https://${asked}`, browser: browserOrigin(asked) }
		: { api: own, browser: own };
}

export const json = (status: number, body: unknown): Answer => ({
	status,
	type: 'application/json',
	body: JSON.stringify(body),
});

export const text = (status: number, body: string, type = 'text/plain; charset=utf-8'): Answer => ({
	status,
	type,
	body,
});

export const page = (body: string): Answer => text(200, body, 'text/html; charset=utf-8');

export const seeOther = (location: string): Answer => ({
	status: 303,
	type: 'text/plain',
	body: '',
	headers: { location },
});

/** A form body (`a=1&b=2`) as plain fields. */
export function formOf(body: string): Record<string, string> {
	return Object.fromEntries(new URLSearchParams(body));
}

/** A JSON body, or null when it is not JSON. */
export function jsonOf(body: string): unknown {
	try {
		return body ? (JSON.parse(body) as unknown) : {};
	} catch {
		return null;
	}
}

/** A JSON object body's fields, or null when the body is not a JSON object. */
export function objectOf(body: string): Record<string, unknown> | null {
	const value = jsonOf(body);
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Only the five characters the pattern finds, each of which has its entity. */
export const escapeHtml = (value: string): string =>
	value.replace(/[&<>"']/g, (match) => HTML_ESCAPES[match] as string);

/** `url` with more query fields, whether or not it has a query already. */
export function withQuery(url: string, fields: Record<string, string>): string {
	const extra = new URLSearchParams(fields).toString();
	return `${url}${url.includes('?') ? '&' : '?'}${extra}`;
}

/** Paise to `1499.10`. */
export const rupeesText = (minor: number): string =>
	`${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;

/** `1499.1` or `1499.10` to paise; null when it is not an amount. */
export function minorOf(value: string): number | null {
	const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(value.trim());
	if (!match) return null;
	return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

/**
 * A moment on India's clock, `yyyy-mm-dd hh:mm:ss.SSS`: the day and time CCAvenue writes, and a payout's day. The
 * simulator starts from its sources with nothing built, so it does not import `@saha-textile/core-domain/days`; its test
 * holds the two together.
 */
export function indiaTime(at: Date): string {
	return new Date(at.getTime() + 330 * 60_000).toISOString().replace('T', ' ').replace('Z', '');
}
