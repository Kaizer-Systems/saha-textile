import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

import { isGatewayHost } from './gateway-hosts.ts';
import { DEFAULT_SETTINGS, isLoopbackHost } from './settings.ts';

/**
 * The test-only redirect: inside one Node process (a local or test API), every connection to a PayPal, CCAvenue or
 * Gmail host goes to the gateway simulator on this computer instead. The API keeps its real gateway settings and runs the code a
 * server runs, PayPal's server SDK included; only where the bytes go changes.
 *
 * - Node's `http`/`https` agents (PayPal's server SDK talks through axios on them): a gateway host's connection is a
 *   plain TCP connection to the simulator. The request is unchanged (its path, headers, `Host` and time-outs); the
 *   TLS layer is the one thing left out, and only here.
 * - `fetch` (the adapters' own REST calls, CCAvenue's merchant API, Gmail): a gateway URL is fetched from the simulator at the
 *   same path, with the same method, headers, body, time-out signal and redirect rule, and the gateway's host in
 *   `x-forwarded-host`.
 *
 * Loaded by `preload.ts` (`node --import …/preload.ts dist/main.js`) from local and test start scripts only; no app
 * imports it and no image holds it (`test/never-ships.test.ts`).
 */

export interface GatewayRedirect {
	/** The simulator's address the gateway hosts now reach, for example `http://127.0.0.1:4734`. */
	readonly target: string;
	/** Puts `fetch` and the agents back as they were. */
	uninstall(): void;
}

type CreateConnection = http.Agent['createConnection'];

let active: GatewayRedirect | null = null;

/** The simulator's address, refused unless it is plain http on this computer. */
export function simulatorTarget(address: string): URL {
	const url = URL.canParse(address) ? new URL(address) : null;
	const host = url?.hostname.replace(/^\[(.*)\]$/, '$1') ?? '';
	if (!url || url.protocol !== 'http:' || !isLoopbackHost(host) || url.origin !== address.replace(/\/$/, ''))
		throw new Error(
			`The gateway redirect goes only to the simulator on this computer (http://127.0.0.1:<port>), not ${address}`,
		);
	return url;
}

/** The URL a call to a gateway URL is sent to instead: the same path and query at the simulator. */
const atSimulator = (url: URL, target: URL): URL => new URL(`${url.pathname}${url.search}`, target);

export function installGatewayRedirect(address: string): GatewayRedirect {
	if (active) throw new Error(`The gateway redirect is already on (to ${active.target})`);
	const target = simulatorTarget(address);
	const port = Number(target.port || 80);
	const host = target.hostname.replace(/^\[(.*)\]$/, '$1');
	const original = {
		fetch: globalThis.fetch,
		http: http.Agent.prototype.createConnection,
		https: https.Agent.prototype.createConnection,
	};

	// The connections made to the simulator: closed with the redirect, so an agent never keeps one to a simulator that
	// has gone (a keep-alive socket a later request would pick up and find dead).
	const opened = new Set<net.Socket>();

	// Node names the host in `host` (ClientRequest fills it from `hostname`); a direct caller may give either.
	const redirected = (connect: CreateConnection): CreateConnection =>
		function (this: http.Agent, options, callback) {
			const names = [options.host, options.hostname].filter((name) => typeof name === 'string');
			if (!names.some(isGatewayHost)) return connect.call(this, options, callback);
			const socket = net.connect({ host, port });
			opened.add(socket);
			socket.once('close', () => opened.delete(socket));
			return socket;
		};

	const redirectedFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const url = new URL(input instanceof Request ? input.url : input);
		if (!isGatewayHost(url.host)) return original.fetch(input, init);
		if (input instanceof Request) {
			const body = input.method === 'GET' || input.method === 'HEAD' ? undefined : await input.arrayBuffer();
			const { method, headers, signal, redirect } = input;
			return redirectedFetch(url.href, { method, headers, body, signal, redirect, ...init });
		}
		const headers = new Headers(init?.headers);
		headers.set('x-forwarded-host', url.host);
		return original.fetch(atSimulator(url, target), { ...init, headers });
	};

	http.Agent.prototype.createConnection = redirected(original.http);
	https.Agent.prototype.createConnection = redirected(original.https);
	globalThis.fetch = redirectedFetch;

	const redirect: GatewayRedirect = {
		target: target.origin,
		uninstall: () => {
			globalThis.fetch = original.fetch;
			http.Agent.prototype.createConnection = original.http;
			https.Agent.prototype.createConnection = original.https;
			for (const socket of opened) socket.destroy();
			active = null;
		},
	};
	active = redirect;
	return redirect;
}

/**
 * The redirect a preload installs: to the simulator named by its import URL's `to` (`…/preload.ts?to=http://…`), or
 * the simulator's default address. Refused on a deployment (`DEPLOY_ENV` other than `local`), as a second guard
 * behind the image never holding this package.
 */
export function redirectFromImport(
	importUrl: string,
	environment: Readonly<Record<string, string | undefined>>,
	print: (line: string) => void,
): GatewayRedirect {
	const deployment = environment['DEPLOY_ENV']?.trim().toLowerCase();
	if (deployment && deployment !== 'local')
		throw new Error(`The gateway redirect runs only on a local or test stack, not DEPLOY_ENV=${deployment}`);
	const to = new URL(importUrl).searchParams.get('to') ?? `http://${DEFAULT_SETTINGS.host}:${DEFAULT_SETTINGS.port}`;
	const redirect = installGatewayRedirect(to);
	print(`Gateway redirect (test only): PayPal, CCAvenue and Gmail hosts go to the simulator at ${redirect.target}`);
	return redirect;
}
