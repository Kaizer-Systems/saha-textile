/**
 * The gateways' own hosts, and the browser routing a Playwright test uses to send them to the simulator.
 *
 * Every PayPal and CCAvenue address is a gateway host: the API hosts the adapters call (`api-m.sandbox.paypal.com`,
 * `apitest.ccavenue.com`…) and the pages a payer's browser opens (`www.sandbox.paypal.com`, `test.ccavenue.com`…). The
 * API keeps its real gateway settings; only a test reaches the simulator instead, through the server-side redirect
 * (`preload.ts`) and this browser routing. Nothing here is imported by an app. Google's token and Gmail API hosts count
 * too, so a test API's mailboxes are the simulator's (`gmail.ts`); Google's own sign-in page does not.
 *
 * This file imports nothing of its own, so a Playwright spec can import it as it is.
 */

const GATEWAY_DOMAINS = ['paypal.com', 'ccavenue.com', 'gmail.googleapis.com', 'oauth2.googleapis.com'] as const;

/** A PayPal, CCAvenue, Gmail or Google token host (`host` may carry a port). */
export function isGatewayHost(host: string): boolean {
	const name = host.toLowerCase().replace(/:\d+$/, '');
	return GATEWAY_DOMAINS.some((domain) => name === domain || name.endsWith(`.${domain}`));
}

/**
 * Where a payer's browser goes for a link handed out on a gateway API host, as the gateway itself does: PayPal's payer
 * pages on `www.sandbox.paypal.com` or `www.paypal.com`, CCAvenue's pages on `test.ccavenue.com` or
 * `secure.ccavenue.com`.
 */
export function browserOrigin(apiHost: string): string {
	const name = apiHost.toLowerCase().replace(/:\d+$/, '');
	if (name.endsWith('ccavenue.com'))
		return /^(api)?test\./.test(name) ? 'https://test.ccavenue.com' : 'https://secure.ccavenue.com';
	return name.includes('.sandbox.') ? 'https://www.sandbox.paypal.com' : 'https://www.paypal.com';
}

/** The request a routed browser call carries, as Playwright's `Route` gives it. */
export interface RoutedRequest {
	url(): string;
	headers(): Record<string, string>;
}

/** What the routing uses of Playwright's `Route`; `Answer` is its fetched response (Playwright's `APIResponse`). */
export interface GatewayRoute<Answer> {
	request(): RoutedRequest;
	fetch(options: { url: string; headers: Record<string, string>; maxRedirects: number }): Promise<Answer>;
	fulfill(options: { response?: Answer }): Promise<void>;
}

type Handler<Answer> = (route: GatewayRoute<Answer>) => Promise<void>;

/** What the routing uses of a Playwright `BrowserContext` (or `Page`). */
export interface Routable<Answer> {
	route(url: string | ((url: URL) => boolean), handler: Handler<Answer>): Promise<unknown>;
	unroute(url: string | ((url: URL) => boolean), handler?: Handler<Answer>): Promise<unknown>;
}

export interface GatewayRouting {
	/** The simulator's own address, for example `http://127.0.0.1:4734`. */
	simulator: string;
	/**
	 * An https address a test API answers on plain http, each to its real origin: the CCAvenue return address the
	 * simulator's page posts the browser back to, for example `{ 'https://localhost:4815': 'http://localhost:4815' }`.
	 * Not needed when the API serves https itself (the e2e stack's https://localhost:4000).
	 */
	origins?: Readonly<Record<string, string>>;
}

/** Sends a routed call to the same path at `base`, and answers the browser with what comes back, redirects included. */
function forwardTo<Answer>(base: string, gateway: boolean): Handler<Answer> {
	return async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		const headers = gateway ? { ...request.headers(), 'x-forwarded-host': url.host } : request.headers();
		const response = await route.fetch({ url: `${base}${url.pathname}${url.search}`, headers, maxRedirects: 0 });
		await route.fulfill({ response });
	};
}

/**
 * Sends a browser's PayPal and CCAvenue pages (CCAvenue's billing page, PayPal's payer page, payment-request links) to
 * the simulator, at their real addresses as the shop and the API hand them out. Call it on the browser context before
 * the shop sends the browser to a gateway. Playwright routes only the first request of a redirect chain, so a redirect
 * from a routed page must land on a real server (the shop, as after PayPal's approval and the API's return page).
 * Answers a function that removes the routing.
 */
export async function routeGatewaysToSimulator<Answer>(
	target: Routable<Answer>,
	routing: GatewayRouting,
): Promise<() => Promise<void>> {
	const simulator = new URL(routing.simulator).origin;
	const routes: Array<[string | ((url: URL) => boolean), Handler<Answer>]> = [
		[(url: URL) => isGatewayHost(url.host), forwardTo(simulator, true)],
		...Object.entries(routing.origins ?? {}).map(([from, to]): [string, Handler<Answer>] => [
			`${new URL(from).origin}/**`,
			forwardTo(new URL(to).origin, false),
		]),
	];
	for (const [url, handler] of routes) await target.route(url, handler);
	return async () => {
		for (const [url, handler] of routes) await target.unroute(url, handler);
	};
}
