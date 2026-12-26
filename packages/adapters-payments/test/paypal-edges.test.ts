import { describe, expect, it, vi } from 'vitest';

import { parsePayPalConfig, PayPalPaymentGateway, type PayPalOrdersApi, type PayPalPaymentsApi } from '../src/index';

const config = parsePayPalConfig({ clientId: 'id', clientSecret: 'secret', env: 'sandbox', webhookId: 'wh_1' });
if (!config.configured) throw new Error('test config');

const gateway = (orders: Record<string, unknown>) =>
	new PayPalPaymentGateway({
		config,
		orders: orders as unknown as PayPalOrdersApi,
		payments: {} as unknown as PayPalPaymentsApi,
	});

const orderWithCapture = (capture: Record<string, unknown>, status = 'COMPLETED') => ({
	result: {
		id: 'PPORDER1',
		status,
		purchaseUnits: [
			{
				customId: 'att_1',
				amount: { currencyCode: 'USD', value: '10.00' },
				payments: { captures: [capture] },
			},
		],
	},
});

describe('PayPal return edge cases', () => {
	it.each([
		['no payload', null],
		['a lower-case order id', { attempt: 'att_1', token: 'pporder1' }],
		['an attempt id with a space', { attempt: 'att 1', token: 'PPORDER1' }],
		['an order id under five characters', { attempt: 'att_1', token: 'PP01' }],
		['an order id over forty characters', { attempt: 'att_1', token: 'A'.repeat(41) }],
		['an attempt id over eighty characters', { attempt: 'a'.repeat(81), token: 'PPORDER1' }],
		['numbers where text belongs', { attempt: 1, token: 12345 }],
	])('refuses %s', async (_label, payload) => {
		await expect(gateway({}).verifyCallback(payload)).rejects.toThrow('PayPal return could not be read');
	});

	it('takes the longest attempt id and the shortest and longest order ids it allows, as a claim only', async () => {
		for (const [attempt, token] of [
			['a'.repeat(80), 'ABCDE'],
			['att-1_x', 'Z'.repeat(40)],
		] as const) {
			const report = await gateway({}).verifyCallback({ attempt, token });
			expect(report).toMatchObject({
				attemptId: attempt,
				gatewayReference: token,
				state: 'pending',
				amountMinor: 0,
			});
		}
	});
});

describe('PayPal status edge cases', () => {
	it('asks PayPal nothing without an order id', async () => {
		const getOrder = vi.fn();
		await expect(
			gateway({ getOrder }).fetchPaymentStatus({ attemptId: 'att_1', gatewayReference: '' }),
		).resolves.toBeNull();
		expect(getOrder).not.toHaveBeenCalled();
	});

	it('does not capture an order the buyer has not approved', async () => {
		const captureOrder = vi.fn();
		const getOrder = vi.fn(async () => ({
			result: {
				id: 'PPORDER1',
				status: 'CREATED',
				purchaseUnits: [{ amount: { currencyCode: 'EUR', value: '19.99' } }],
			},
		}));
		const report = await gateway({ getOrder, captureOrder }).fetchPaymentStatus({
			attemptId: 'att_9',
			gatewayReference: 'PPORDER1',
		});
		expect(captureOrder).not.toHaveBeenCalled();
		expect(report).toMatchObject({ attemptId: 'att_9', state: 'pending', amountMinor: 1999, currency: 'EUR' });
		expect(report).toHaveProperty('onlyOpened', true);
	});

	it('reads a voided order with no capture as cancelled', async () => {
		const getOrder = vi.fn(async () => ({ result: { id: 'PPORDER1', status: 'VOIDED' } }));
		const report = await gateway({ getOrder }).fetchPaymentStatus({
			attemptId: 'att_1',
			gatewayReference: 'PPORDER1',
		});
		expect(report).toMatchObject({ state: 'cancelled', amountMinor: 0, currency: '' });
	});

	it.each([
		['PENDING', 'pending'],
		['DECLINED', 'failed'],
		['FAILED', 'failed'],
		['REFUNDED', 'refunded'],
		['PARTIALLY_REFUNDED', 'refunded'],
		['SOMETHING_NEW', 'review'],
		[undefined, 'review'],
	])('reads a capture in status %s as %s', async (status, state) => {
		const getOrder = vi.fn(async () =>
			orderWithCapture({ id: 'CAP1', status, amount: { currencyCode: 'USD', value: '10.00' } }),
		);
		const report = await gateway({ getOrder }).fetchPaymentStatus({
			attemptId: 'att_1',
			gatewayReference: 'PPORDER1',
		});
		expect(report?.state).toBe(state);
	});

	it.each([
		['0.29', 29],
		['19.99', 1999],
		['1.10', 110],
		['4.35', 435],
		['1234567.89', 123_456_789],
	])('reads the captured amount %s as %d cents, with no floating-point drift', async (value, minor) => {
		const getOrder = vi.fn(async () =>
			orderWithCapture({ id: 'CAP1', status: 'COMPLETED', amount: { currencyCode: 'USD', value } }),
		);
		const report = await gateway({ getOrder }).fetchPaymentStatus({
			attemptId: 'att_1',
			gatewayReference: 'PPORDER1',
		});
		expect(report?.amountMinor).toBe(minor);
	});

	it('keeps the decline reason and leaves out figures PayPal did not send', async () => {
		const getOrder = vi.fn(async () =>
			orderWithCapture({
				id: 'CAP1',
				status: 'DECLINED',
				amount: { currencyCode: 'USD', value: '10.00' },
				statusDetails: { reason: 'BUYER_COMPLAINT' },
				sellerReceivableBreakdown: {
					grossAmount: { currencyCode: 'USD', value: '10.00' },
					receivableAmount: { currencyCode: 'USD', value: '9.50' },
				},
			}),
		);
		const report = await gateway({ getOrder }).fetchPaymentStatus({
			attemptId: 'att_1',
			gatewayReference: 'PPORDER1',
		});
		expect(report).toMatchObject({ state: 'failed', failureReason: 'BUYER_COMPLAINT', gatewayReference: 'CAP1' });
		expect(report?.receivable).toEqual({
			grossAmount: 10,
			grossCurrency: 'USD',
			fee: null,
			net: null,
			receivableINR: null,
			exchangeRate: null,
		});
	});

	it('fills in the rate currencies PayPal leaves out from the gross currency and rupees', async () => {
		const getOrder = vi.fn(async () =>
			orderWithCapture({
				status: 'COMPLETED',
				amount: { currencyCode: 'GBP', value: '10.00' },
				sellerReceivableBreakdown: {
					grossAmount: { currencyCode: 'GBP', value: '10.00' },
					exchangeRate: { value: '112.5' },
				},
			}),
		);
		const report = await gateway({ getOrder }).fetchPaymentStatus({
			attemptId: 'att_1',
			gatewayReference: 'PPORDER1',
		});
		expect(report?.gatewayReference).toBe('PPORDER1');
		expect(report?.receivable?.exchangeRate).toEqual({
			sourceCurrency: 'GBP',
			targetCurrency: 'INR',
			value: 112.5,
		});
	});
});
