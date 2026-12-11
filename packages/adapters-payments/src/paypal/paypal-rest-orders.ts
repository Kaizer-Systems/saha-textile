import type { Order as PayPalOrder } from '@paypal/paypal-server-sdk';

/**
 * Orders v2 and capture refunds over plain REST, for a PayPal that is not one of the SDK's two fixed hosts: the
 * gateway simulator on a local stack (`PAYPAL_API_BASE`). PayPal itself is always reached through
 * `@paypal/paypal-server-sdk`; this speaks the same wire format, so the adapter behaves the same either way.
 *
 * The SDK's shapes are PayPal's JSON with camelCase names, so requests are sent with snake_case names and answers
 * read back in camelCase. A refusal carries `statusCode` as the SDK's own errors do.
 */

/** One call to PayPal's REST API, already signed in; answers the status and the parsed body. */
export type PayPalSend = (
	method: 'GET' | 'POST',
	path: string,
	body: unknown,
	headers: Readonly<Record<string, string>>,
) => Promise<{ status: number; body: unknown }>;

const snakeName = (name: string): string => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const camelName = (name: string): string => name.replace(/_([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());

/** The same value with every object key renamed (arrays and plain values kept). */
export function renameKeys(value: unknown, rename: (name: string) => string): unknown {
	if (Array.isArray(value)) return value.map((item) => renameKeys(item, rename));
	if (value === null || typeof value !== 'object') return value;
	return Object.fromEntries(Object.entries(value).map(([name, item]) => [rename(name), renameKeys(item, rename)]));
}

/** What PayPal's refusal looks like to the adapter: the SDK's errors carry the HTTP status the same way. */
export class PayPalRefusal extends Error {
	readonly statusCode: number;

	constructor(statusCode: number) {
		super(`PayPal refused the call (${statusCode})`);
		this.name = 'PayPalRefusal';
		this.statusCode = statusCode;
	}
}

/** The optional PayPal headers the SDK sends: the request id (idempotency) and how much to answer. */
function headersOf(requestId: string | undefined, prefer: string | undefined): Record<string, string> {
	return {
		...(requestId ? { 'paypal-request-id': requestId } : {}),
		...(prefer ? { prefer } : {}),
	};
}

export class PayPalRestOrders {
	readonly #send: PayPalSend;

	constructor(send: PayPalSend) {
		this.#send = send;
	}

	async #call<T>(method: 'GET' | 'POST', path: string, body: unknown, headers: Record<string, string>) {
		const answer = await this.#send(method, path, renameKeys(body, snakeName), headers);
		if (answer.status >= 400) throw new PayPalRefusal(answer.status);
		return { result: renameKeys(answer.body, camelName) as T };
	}

	createOrder(args: { body: unknown; paypalRequestId?: string; prefer?: string }): Promise<{ result: PayPalOrder }> {
		return this.#call('POST', '/v2/checkout/orders', args.body, headersOf(args.paypalRequestId, args.prefer));
	}

	getOrder(args: { id: string }): Promise<{ result: PayPalOrder }> {
		return this.#call('GET', `/v2/checkout/orders/${encodeURIComponent(args.id)}`, undefined, {});
	}

	captureOrder(args: { id: string; paypalRequestId?: string; prefer?: string }): Promise<{ result: PayPalOrder }> {
		return this.#call(
			'POST',
			`/v2/checkout/orders/${encodeURIComponent(args.id)}/capture`,
			{},
			headersOf(args.paypalRequestId, args.prefer),
		);
	}

	refundCapturedPayment(args: {
		captureId: string;
		paypalRequestId?: string;
		body?: unknown;
	}): Promise<{ result: { id?: string; status?: string } }> {
		return this.#call(
			'POST',
			`/v2/payments/captures/${encodeURIComponent(args.captureId)}/refund`,
			args.body ?? {},
			headersOf(args.paypalRequestId, undefined),
		);
	}
}
