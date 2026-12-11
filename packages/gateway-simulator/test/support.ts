import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { CcavenuePaymentGateway, parsePayPalConfig, PayPalPaymentGateway } from '@saha-textile/adapters-payments';

import { startGatewaySimulator, type RunningSimulator } from '../src/index.ts';
import type { SimulatorSettings } from '../src/settings.ts';

export const RETURN_URL = 'http://localhost:4815/payments/ccavenue/return';

/** A simulator on a free port, with the real adapters pointed at it by settings alone. */
export async function simulatorWithAdapters(settings: Partial<SimulatorSettings> = {}, timeoutMs = 2_000) {
	const simulator = await startGatewaySimulator({ port: 0, ...settings });
	const api = simulator.apiSettings(RETURN_URL);
	const ccavenue = new CcavenuePaymentGateway({
		merchantId: api['CCAVENUE_MERCHANT_ID'] as string,
		accessCode: api['CCAVENUE_ACCESS_CODE'] as string,
		workingKey: api['CCAVENUE_WORKING_KEY'] as string,
		returnUrl: api['CCAVENUE_RETURN_URL'] as string,
		baseUrl: api['CCAVENUE_BASE_URL'] as string,
		apiUrl: api['CCAVENUE_API_URL'] as string,
		loopbackHosts: true,
		timeoutMs,
	});
	const config = parsePayPalConfig({
		clientId: api['PAYPAL_CLIENT_ID'],
		clientSecret: api['PAYPAL_CLIENT_SECRET'],
		env: api['PAYPAL_ENV'],
		webhookId: api['PAYPAL_WEBHOOK_ID'],
		apiBase: api['PAYPAL_API_BASE'],
		loopbackHosts: true,
	});
	if (!config.configured) throw new Error(`PayPal did not take the simulator: ${config.reason}`);
	const paypal = new PayPalPaymentGateway({ config, timeoutMs });
	return { simulator, ccavenue, paypal };
}

/** The hidden fields of the first form on a page (CCAvenue's post back). */
export function formFields(html: string): { action: string; fields: Record<string, string> } {
	const action = /<form[^>]*action="([^"]*)"/.exec(html)?.[1] ?? '';
	const fields: Record<string, string> = {};
	for (const match of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g))
		fields[match[1] as string] = (match[2] as string).replace(/&amp;/g, '&');
	return { action: action.replace(/&amp;/g, '&'), fields };
}

/** Posts a browser form and answers the page (or the redirect it gives). */
export async function postForm(url: string, fields: Record<string, string>): Promise<Response> {
	return fetch(url, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams(fields).toString(),
		redirect: 'manual',
	});
}

export async function control(simulator: RunningSimulator, path: string, body?: unknown, method = 'POST') {
	const response = await fetch(`${simulator.address}${path}`, {
		method,
		headers: { 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

export interface Received {
	headers: Record<string, string | undefined>;
	body: string;
	path: string;
}

/** A small receiver standing in for the API's notice and webhook routes; answers with `status`. */
export async function receiver(
	status = 200,
): Promise<{ url: string; received: Received[]; close: () => Promise<void> }> {
	const received: Received[] = [];
	const server: Server = createServer((request: IncomingMessage, response) => {
		const chunks: Buffer[] = [];
		request.on('data', (chunk: Buffer) => chunks.push(chunk));
		request.on('end', () => {
			received.push({
				path: request.url ?? '',
				headers: Object.fromEntries(
					Object.entries(request.headers).map(([name, value]) => [
						name,
						Array.isArray(value) ? value[0] : value,
					]),
				),
				body: Buffer.concat(chunks).toString('utf8'),
			});
			response.writeHead(status).end();
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`,
		received,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}
