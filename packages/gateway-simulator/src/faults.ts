/**
 * Faults a test can ask for: a slow answer, an error status, or the work done and its answer lost (a gateway that
 * refunded but timed out on the way back). Each rule fires `times` times (0: until cleared), first match first.
 */
export interface Fault {
	gateway: 'ccavenue' | 'paypal' | 'gmail';
	/** The call: a CCAvenue command (orderStatusTracker, refundOrder…), `paymentPage`, or a PayPal or Gmail operation. */
	operation: string;
	delayMs: number;
	/** Answer this HTTP status instead of doing the work. */
	status: number | null;
	/** Do the work, then answer 502 as if the answer was lost on the way back. */
	loseAnswer: boolean;
	times: number;
	/**
	 * Only calls from this client, or any (null). `sdk`: PayPal's server SDK (`@paypal/paypal-server-sdk`, known by its
	 * user agent), which the adapter's Orders v2 and refund calls go through and which signs in on its own; `rest`:
	 * every other caller (the adapter's own REST calls, CCAvenue's merchant API).
	 */
	client: Client | null;
}

export type Client = 'sdk' | 'rest';

/** Who made a gateway call: PayPal's server SDK names itself in its user agent. */
export const clientOf = (userAgent: string | undefined): Client =>
	/^PayPal REST API .*SDK/.test(String(userAgent)) ? 'sdk' : 'rest';

export const PAYPAL_OPERATIONS = [
	'token',
	'createOrder',
	'getOrder',
	'captureOrder',
	'refund',
	'verifyWebhook',
	'invoices',
	'disputes',
] as const;

export const CCAVENUE_OPERATIONS = [
	'paymentPage',
	'orderStatusTracker',
	'refundOrder',
	'getRefundDetails',
	'generateQuickInvoice',
	'invoiceList',
] as const;

export const GMAIL_OPERATIONS = ['token', 'revoke', 'profile', 'sendAs', 'importMessage', 'findMessage'] as const;
export type GmailOperation = (typeof GMAIL_OPERATIONS)[number];

const KNOWN: Readonly<Record<Fault['gateway'], readonly string[]>> = {
	ccavenue: CCAVENUE_OPERATIONS,
	paypal: PAYPAL_OPERATIONS,
	gmail: GMAIL_OPERATIONS,
};

export function readFault(input: unknown): Fault | string {
	if (typeof input !== 'object' || input === null) return 'a fault is an object';
	const value = input as Record<string, unknown>;
	const gateway = value['gateway'];
	if (gateway !== 'ccavenue' && gateway !== 'paypal' && gateway !== 'gmail')
		return 'gateway must be ccavenue, paypal or gmail';
	const known = KNOWN[gateway];
	const operation = value['operation'];
	if (typeof operation !== 'string' || (operation !== '*' && !known.includes(operation)))
		return `operation must be * or one of ${known.join(', ')}`;
	const number = (name: string, fallback: number): number | string => {
		const given = value[name];
		if (given === undefined) return fallback;
		return typeof given === 'number' && Number.isInteger(given) && given >= 0
			? given
			: `${name} must be a whole number`;
	};
	const delayMs = number('delayMs', 0);
	const times = number('times', 1);
	const status = value['status'] === undefined ? null : number('status', 0);
	if (typeof delayMs === 'string') return delayMs;
	if (typeof times === 'string') return times;
	if (typeof status === 'string') return status;
	if (status !== null && (status < 400 || status > 599)) return 'status must be 400 to 599';
	const client = value['client'] ?? null;
	if (client !== null && client !== 'sdk' && client !== 'rest') return 'client must be sdk or rest';
	return { gateway, operation, delayMs, status, loseAnswer: value['loseAnswer'] === true, times, client };
}

/** The rules a call meets, each counted once; spent rules are dropped. */
export class Faults {
	#rules: Fault[] = [];

	add(fault: Fault): void {
		this.#rules.push(fault);
	}

	clear(): void {
		this.#rules = [];
	}

	list(): readonly Fault[] {
		return this.#rules;
	}

	/** The first rule for this call, or null; a rule with times left is counted down. */
	take(gateway: Fault['gateway'], operation: string, client: Client = 'rest'): Fault | null {
		const at = this.#rules.findIndex(
			(rule) =>
				rule.gateway === gateway &&
				(rule.operation === '*' || rule.operation === operation) &&
				(rule.client === null || rule.client === client),
		);
		if (at < 0) return null;
		const rule = this.#rules[at] as Fault;
		if (rule.times === 1) this.#rules.splice(at, 1);
		else if (rule.times > 1) rule.times -= 1;
		return rule;
	}
}

export const wait = (ms: number): Promise<void> =>
	ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
