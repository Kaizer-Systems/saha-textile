import { randomBytes } from 'node:crypto';

import { CcavenuePaymentGateway, PayPalPaymentGateway } from '@saha-textile/adapters-payments';
import { describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../src/config/app-config';
import {
	buildCheckoutGateways,
	buildInrPaymentGateway,
	buildPayPalGateway,
	buildPaymentRequestPorts,
} from '../src/infra/payment-gateway-factory';
import { PAYPAL_SIGN_IN, ProviderSignIns } from '../src/infra/provider-sign-ins';
import { UnavailablePaymentGateway } from '../src/infra/unavailable-payment-gateway.adapter';

/** Only the parts the factory reads; production is never loaded here (it demands every hardening setting). */
const config = (paypal: Record<string, string | undefined>, deployEnv: string | undefined = 'development') =>
	({ deployEnv, payments: { paypal, ccavenue: { configured: false } } }) as never;
const keys = { clientId: 'client-test', clientSecret: 'secret-test' };

const ccavenue = () =>
	buildInrPaymentGateway(
		loadConfig({
			JWT_ACCESS_SECRET: 'a'.repeat(32),
			JWT_REFRESH_SECRET: 'b'.repeat(32),
			CCAVENUE_MERCHANT_ID: '123456',
			CCAVENUE_ACCESS_CODE: 'TESTACCESSCODE',
			CCAVENUE_WORKING_KEY: randomBytes(16).toString('hex'),
			CCAVENUE_RETURN_URL: 'https://api.example.test/payments/return',
		} as NodeJS.ProcessEnv),
	);

describe('PayPal on or off', () => {
	it('stays off quietly without keys outside production, and says so in production', () => {
		const logger = { warn: vi.fn() };
		expect(buildPayPalGateway(config({}), logger as never)).toBeNull();
		expect(logger.warn).not.toHaveBeenCalled();
		expect(buildPayPalGateway(config({}, 'production'), logger as never)).toBeNull();
		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(buildPayPalGateway(config({}))).toBeNull();
	});

	it('says why it stays off with keys but no usable environment', () => {
		const logger = { warn: vi.fn() };
		expect(buildPayPalGateway(config({ ...keys, env: 'moon' }), logger as never)).toBeNull();
		expect(buildPayPalGateway(config({ ...keys, env: 'live' }), logger as never)).toBeNull();
		expect(logger.warn).toHaveBeenCalledTimes(2);
	});

	it('turns on with keys and the sandbox outside production', () => {
		expect(buildPayPalGateway(config({ ...keys, env: 'sandbox' }))).toBeInstanceOf(PayPalPaymentGateway);
	});
});

describe('a provider’s sign-in, in the log and on the health check', () => {
	it('names the settings to check when PayPal refuses the keys, never their values, and clears once a sign-in works', async () => {
		const logger = { error: vi.fn(), log: vi.fn() };
		const signIns = new ProviderSignIns(logger);
		const line = signIns.probe(PAYPAL_SIGN_IN);
		expect(line).toMatchObject({ name: 'paypal', required: false });
		await expect(line.check()).resolves.toEqual({ up: true, detail: 'not signed in yet' });

		// The adapter itself reports: its token call is answered 401, as PayPal answers keys it does not take.
		const answer = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 401 }));
		const { paypal } = buildCheckoutGateways(config({ ...keys, env: 'sandbox' }), ccavenue(), signIns);
		await expect(paypal?.listDisputes('2026-12-01T00:00:00Z')).rejects.toMatchObject({ failure: 'rejected' });
		const refused = 'PayPal refused our sign-in (401): check PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_ENV';
		await expect(line.check()).resolves.toEqual({ up: false, detail: refused });
		expect(logger.error.mock.calls).toEqual([[refused]]);
		expect(refused).not.toContain(keys.clientSecret);

		answer
			.mockResolvedValueOnce(Response.json({ access_token: 'token-test', expires_in: 3600 }))
			.mockResolvedValueOnce(Response.json({ items: [] }));
		await expect(paypal?.listDisputes('2026-12-01T00:00:00Z')).resolves.toEqual([]);
		await expect(line.check()).resolves.toEqual({ up: true, detail: 'signed in' });
		expect(logger.log).toHaveBeenCalledTimes(1);
		answer.mockRestore();

		signIns.reporter(PAYPAL_SIGN_IN)({ result: 'unavailable', status: null });
		await expect(line.check()).resolves.toMatchObject({
			up: false,
			detail: expect.stringContaining('did not answer'),
		});
	});
});

describe('the checkout gateways and payment-request ports', () => {
	it('leaves the INR gateway out until it has its keys, and PayPal out while off', () => {
		expect(buildCheckoutGateways(config({}), new UnavailablePaymentGateway('ccavenue'))).toEqual({
			inr: null,
			paypal: null,
		});
		const both = buildCheckoutGateways(config({ ...keys, env: 'sandbox' }), ccavenue());
		expect(both.inr).toBeInstanceOf(CcavenuePaymentGateway);
		expect(both.paypal).toBeInstanceOf(PayPalPaymentGateway);
	});

	it('sends payment requests through CCAvenue and PayPal only when each is there', () => {
		const both = buildCheckoutGateways(config({ ...keys, env: 'sandbox' }), ccavenue());
		expect([...buildPaymentRequestPorts(both).keys()]).toEqual(['ccavenue', 'paypal']);
		const other = { gateway: 'other' } as never;
		expect(buildPaymentRequestPorts({ inr: other, paypal: null }).size).toBe(0);
	});
});
