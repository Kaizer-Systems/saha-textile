/**
 * The simulator's settings. Every key here is a local test value that works only against this simulator on this
 * computer: it is printed, documented and committed on purpose, and is never a real gateway credential.
 */

import { generateKeyPairSync } from 'node:crypto';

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

/** CCAvenue's test hosts, which the API keeps: the redirect and the browser routing bring them here. */
export const CCAVENUE_TEST_HOSTS = { baseUrl: 'https://test.ccavenue.com', apiUrl: 'https://apitest.ccavenue.com' };

/**
 * The gateway settings a local or test API runs with beside the simulator: CCAvenue's test hosts and PayPal's sandbox,
 * as a test server has them, with the simulator's local test keys. The API reaches the simulator only through the
 * test-only redirect (`preloadOption`); these settings point nowhere else.
 */
export function apiSettingsFor(
	settings: Pick<SimulatorSettings, 'ccavenue' | 'paypal'>,
	ccavenueReturnUrl: string,
): Record<string, string> {
	return {
		CCAVENUE_MERCHANT_ID: settings.ccavenue.merchantId,
		CCAVENUE_ACCESS_CODE: settings.ccavenue.accessCode,
		CCAVENUE_WORKING_KEY: settings.ccavenue.workingKey,
		CCAVENUE_RETURN_URL: ccavenueReturnUrl,
		CCAVENUE_BASE_URL: CCAVENUE_TEST_HOSTS.baseUrl,
		CCAVENUE_API_URL: CCAVENUE_TEST_HOSTS.apiUrl,
		PAYPAL_CLIENT_ID: settings.paypal.clientId,
		PAYPAL_CLIENT_SECRET: settings.paypal.clientSecret,
		PAYPAL_ENV: 'sandbox',
		PAYPAL_WEBHOOK_ID: settings.paypal.webhookId,
	};
}

/** The Google Workspace domain a test API's mailboxes belong to; a sign-in code is an address on it. */
export const TEST_MAIL_DOMAIN = 'saha-textile.test';

/** Where Contact Us messages go in the simulator while no mailbox is chosen. */
export const TEST_CONTACT_ADDRESS = `wecare@${TEST_MAIL_DOMAIN}`;

/** A service account's key file as `GOOGLE_CONTACT_MAIL_KEY` wants it, with a key made for this run alone. */
function addOnlyKey(): string {
	const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
	const file = {
		client_email: 'contact@local-gateway-simulator.test',
		private_key_id: 'local-gateway-simulator',
		private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
	};
	return Buffer.from(JSON.stringify(file)).toString('base64');
}

/**
 * The Gmail settings a local or test API runs with beside the simulator, so an admin can connect a mailbox and Contact
 * Us messages reach it, or `TEST_CONTACT_ADDRESS` while none is chosen. Local test values again: they open nothing at
 * Google, whose hosts the redirect brings here.
 */
export function mailSettingsFor(apiOrigin: string, adminOrigin: string): Record<string, string> {
	return {
		GOOGLE_MAIL_CLIENT_ID: 'local-gateway-simulator-mail',
		GOOGLE_MAIL_CLIENT_SECRET: 'local-gateway-simulator-mail-secret',
		GOOGLE_MAIL_REDIRECT_URI: `${apiOrigin}/admin/mailboxes/oauth/callback`,
		MAILBOX_TOKEN_KEY: Buffer.from('localgatewaysimulatormailboxkey1').toString('base64'),
		MAILBOX_DOMAIN: TEST_MAIL_DOMAIN,
		ADMIN_APP_URL: adminOrigin,
		GOOGLE_CONTACT_MAIL_KEY: addOnlyKey(),
		CONTACT_MAIL_ADDRESS: TEST_CONTACT_ADDRESS,
	};
}

/**
 * The Node option that loads the test-only redirect to the simulator at `address` into a local or test API:
 * `--import=file:///…/preload.ts?to=…` (no spaces, so it fits NODE_OPTIONS beside other options as it is).
 */
export function preloadOption(address: string): string {
	return `--import=${new URL('./preload.ts', import.meta.url).href}?to=${encodeURIComponent(address)}`;
}
