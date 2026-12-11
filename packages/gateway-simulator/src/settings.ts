/**
 * The simulator's settings. Every key here is a local test value that works only against this simulator on this
 * computer: it is printed, documented and committed on purpose, and is never a real gateway credential.
 */

export interface CcavenueKeys {
	merchantId: string;
	accessCode: string;
	/** 32 characters, as CCAvenue's working keys are. */
	workingKey: string;
}

export interface PayPalKeys {
	clientId: string;
	clientSecret: string;
	webhookId: string;
}

/** What each gateway takes from a payment, for the payout files. */
export interface Charges {
	/** CCAvenue's charge on each payment, in percent of the amount. */
	ccavenuePercent: number;
	/** GST on gateway and courier charges, in percent of the charge. */
	gstPercent: number;
	/** PayPal's fee in percent of the foreign amount, and its fixed part in that currency. */
	paypalPercent: number;
	paypalFixed: number;
}

export interface SimulatorSettings {
	/** Always this computer: 127.0.0.1, ::1 or localhost. */
	host: string;
	/** 0 picks a free port (tests). */
	port: number;
	ccavenue: CcavenueKeys;
	paypal: PayPalKeys;
	/** CCAvenue's server-to-server "Order status echo URL" (the API's /payments/ccavenue/notify), if wanted. */
	ccavenueNotifyUrl: string | null;
	/** PayPal's webhook address (the API's /payments/paypal/webhook), if wanted. */
	paypalWebhookUrl: string | null;
	/** Wait added to every gateway answer, in milliseconds (a slow line). */
	latencyMs: number;
	/** Rupees per unit of each foreign currency, as PayPal converts the money it receives. */
	rates: Record<string, number>;
	charges: Charges;
	/** A JSON file the state is kept in between starts; null keeps it in memory only. */
	stateFile: string | null;
}

export const LOCAL_TEST_KEYS: { ccavenue: CcavenueKeys; paypal: PayPalKeys } = {
	ccavenue: {
		merchantId: '100001',
		accessCode: 'LOCALGATEWAYSIMULATOR',
		workingKey: 'localgatewaysimulatorworkingkey1',
	},
	paypal: {
		clientId: 'local-gateway-simulator-client',
		clientSecret: 'local-gateway-simulator-secret',
		webhookId: 'LOCAL-GATEWAY-SIMULATOR-WEBHOOK',
	},
};

export const DEFAULT_SETTINGS: SimulatorSettings = {
	host: '127.0.0.1',
	port: 4734,
	ccavenue: LOCAL_TEST_KEYS.ccavenue,
	paypal: LOCAL_TEST_KEYS.paypal,
	ccavenueNotifyUrl: null,
	paypalWebhookUrl: null,
	latencyMs: 0,
	rates: { USD: 84.1, EUR: 91.3, GBP: 106.2, AED: 22.9, SGD: 62.4, AUD: 55.2, CAD: 61 },
	charges: { ccavenuePercent: 2, gstPercent: 18, paypalPercent: 4.4, paypalFixed: 0.3 },
	stateFile: null,
};

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/** The simulator only ever listens on this computer: a gateway stand-in reachable from outside is refused. */
export function isLoopbackHost(host: string): boolean {
	return LOOPBACK.has(host);
}

/** The settings the API reads to use the simulator (local stacks only), for a given address and return URL. */
export function apiSettingsFor(
	address: string,
	settings: Pick<SimulatorSettings, 'ccavenue' | 'paypal'>,
	ccavenueReturnUrl: string,
): Record<string, string> {
	return {
		CCAVENUE_MERCHANT_ID: settings.ccavenue.merchantId,
		CCAVENUE_ACCESS_CODE: settings.ccavenue.accessCode,
		CCAVENUE_WORKING_KEY: settings.ccavenue.workingKey,
		CCAVENUE_RETURN_URL: ccavenueReturnUrl,
		CCAVENUE_BASE_URL: address,
		CCAVENUE_API_URL: address,
		PAYPAL_CLIENT_ID: settings.paypal.clientId,
		PAYPAL_CLIENT_SECRET: settings.paypal.clientSecret,
		PAYPAL_ENV: 'sandbox',
		PAYPAL_WEBHOOK_ID: settings.paypal.webhookId,
		PAYPAL_API_BASE: address,
	};
}
