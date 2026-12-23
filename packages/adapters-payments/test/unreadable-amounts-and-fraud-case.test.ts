import { describe, expect, it, vi } from 'vitest';

import { merchantApiState } from '../src/ccavenue/ccavenue-status-map';
import { parsePayPalConfig, PayPalPaymentGateway, type PayPalOrdersApi, type PayPalPaymentsApi } from '../src/index';

/**
 * Amounts a gateway sends that we cannot read are refused, never taken as NaN or 0 on a payment that counts as paid,
 * and a high fraud rating holds the payment however CCAvenue writes it.
 */
const config = parsePayPalConfig({ clientId: 'id', clientSecret: 'secret', env: 'sandbox', webhookId: 'wh_1' });
if (!config.configured) throw new Error('test config');

const gateway = (orders: Record<string, unknown>) =>
	new PayPalPaymentGateway({
		config,
		orders: orders as unknown as PayPalOrdersApi,
		payments: {} as unknown as PayPalPaymentsApi,
	});

const captured = (value: string) => ({
	result: {
		id: 'PPORDER1',
		status: 'COMPLETED',
		purchaseUnits: [
			{
				customId: 'att_1',
				amount: { currencyCode: 'USD', value },
				payments: { captures: [{ id: 'CAP1', status: 'COMPLETED', amount: { currencyCode: 'USD', value } }] },
			},
		],
	},
});

const status = (value: string) =>
	gateway({ getOrder: vi.fn(async () => captured(value)) }).fetchPaymentStatus({
		attemptId: 'att_1',
		gatewayReference: 'PPORDER1',
	});

describe('PayPal amounts', () => {
	it.each(['1,499.00', 'abc', '12.345', '-5.00', '', '1e3'])('refuses the captured amount %j', async (value) => {
		await expect(status(value)).rejects.toThrow('PayPal sent an amount we cannot read');
	});

	it.each([
		['1499', 149900],
		['1499.5', 149950],
		[' 0.07 ', 7],
		['9999999999999.99', 999999999999999],
	])('reads %j as %s in minor units, with no float arithmetic', async (value, minor) => {
		expect((await status(value))?.amountMinor).toBe(minor);
	});
});

describe('CCAvenue fraud rating', () => {
	it.each(['High', 'HIGH', 'high', ' High '])('holds a payment rated %j for an operator', (rating) => {
		expect(merchantApiState('Shipped', rating)).toBe('review');
	});

	it.each(['Low', 'NA', '', null, undefined])('lets the order status decide when the rating is %j', (rating) => {
		expect(merchantApiState('Shipped', rating)).toBe('captured');
	});
});
