import { describe, expect, it, vi } from 'vitest';

import { parsePayPalConfig, PayPalPaymentGateway, type PayPalOrdersApi, type PayPalPaymentsApi } from '../src/index';

const config = parsePayPalConfig({ clientId: 'id', clientSecret: 'secret', env: 'sandbox', webhookId: 'wh_1' });
if (!config.configured) throw new Error('test config');

const gateway = (options: {
	orders?: Record<string, unknown>;
	payments?: Record<string, unknown>;
	fetch?: typeof fetch;
}) =>
	new PayPalPaymentGateway({
		config,
		orders: (options.orders ?? {}) as unknown as PayPalOrdersApi,
		payments: (options.payments ?? {}) as unknown as PayPalPaymentsApi,
		fetch: options.fetch,
	});

const captureOf = (orderId?: string) =>
	vi.fn(async (_asked: { captureId: string }) => ({
		result: { id: 'CAP1', ...(orderId ? { supplementaryData: { relatedIds: { orderId } } } : {}) },
	}));
const failing = (statusCode?: number) =>
	vi.fn(async () => {
		throw Object.assign(new Error('failed'), statusCode === undefined ? {} : { statusCode });
	});

describe('the refunds PayPal holds on a payment (audit verdict RR-03)', () => {
	it('lists each refund of the payment’s order in our words, with our own reference when there is one', async () => {
		const getOrder = vi.fn(async (_asked: { id: string }) => ({
			result: {
				id: 'PPORDER1',
				purchaseUnits: [
					{
						payments: {
							refunds: [
								{ id: 'R1', status: 'COMPLETED', customId: 'RF-1', amount: { value: '5.00' } },
								{ id: 'R2', status: 'PENDING', customId: 'RF-2', amount: { value: '1.50' } },
								{ id: 'R3', status: 'FAILED', customId: 'RF-3', amount: { value: '2' } },
								{ id: 'R4', status: 'CANCELLED', customId: 'RF-4', amount: { value: '3.00' } },
								{ id: 'R5', status: 'SOMETHING_NEW', amount: { value: '0.25' } },
								{},
							],
						},
					},
					{ payments: {} },
					{},
				],
			},
		}));
		const getCapturedPayment = captureOf('PPORDER1');
		const refunds = await gateway({ orders: { getOrder }, payments: { getCapturedPayment } }).fetchRefunds('CAP1');
		expect(getCapturedPayment).toHaveBeenCalledWith({ captureId: 'CAP1' });
		expect(getOrder).toHaveBeenCalledWith({ id: 'PPORDER1' });
		expect(refunds).toEqual([
			{
				refundReference: 'RF-1',
				amountMinor: 500,
				state: 'completed',
				auditRecord: { refund_id: 'R1', status: 'COMPLETED' },
			},
			{
				refundReference: 'RF-2',
				amountMinor: 150,
				state: 'pending',
				auditRecord: { refund_id: 'R2', status: 'PENDING' },
			},
			{
				refundReference: 'RF-3',
				amountMinor: 200,
				state: 'failed',
				auditRecord: { refund_id: 'R3', status: 'FAILED' },
			},
			{
				refundReference: 'RF-4',
				amountMinor: 300,
				state: 'declined',
				auditRecord: { refund_id: 'R4', status: 'CANCELLED' },
			},
			// Made inside PayPal itself, in a state we do not know: never counted as made.
			{
				refundReference: null,
				amountMinor: 25,
				state: 'review',
				auditRecord: { refund_id: 'R5', status: 'SOMETHING_NEW' },
			},
			{ refundReference: null, amountMinor: 0, state: 'review', auditRecord: { refund_id: '', status: '' } },
		]);
	});

	it('answers an empty list only when PayPal was asked and holds none', async () => {
		const getOrder = vi.fn(async () => ({ result: { id: 'PPORDER1' } }));
		await expect(
			gateway({
				orders: { getOrder },
				payments: { getCapturedPayment: captureOf('PPORDER1') },
			}).fetchRefunds('CAP1'),
		).resolves.toEqual([]);
	});

	it('reads a reference kept from before captures had ids as the order’s own id', async () => {
		const getOrder = vi.fn(async (_asked: { id: string }) => ({ result: { id: 'PPORDER7' } }));
		await expect(
			gateway({ orders: { getOrder }, payments: { getCapturedPayment: failing(404) } }).fetchRefunds('PPORDER7'),
		).resolves.toEqual([]);
		expect(getOrder).toHaveBeenCalledWith({ id: 'PPORDER7' });
	});

	it.each([500, undefined])('throws when PayPal cannot be asked about the payment (%s)', async (status) => {
		const getOrder = vi.fn();
		await expect(
			gateway({ orders: { getOrder }, payments: { getCapturedPayment: failing(status) } }).fetchRefunds('CAP1'),
		).rejects.toMatchObject({ failure: 'unavailable', message: 'PayPal did not answer about the payment' });
		expect(getOrder).not.toHaveBeenCalled();
	});

	it('throws when the payment names no order, or the order cannot be read', async () => {
		await expect(
			gateway({ payments: { getCapturedPayment: captureOf() } }).fetchRefunds('CAP1'),
		).rejects.toMatchObject({ failure: 'unreadable', message: 'PayPal named no order for the payment' });
		await expect(
			gateway({
				orders: { getOrder: failing(503) },
				payments: { getCapturedPayment: captureOf('PPORDER1') },
			}).fetchRefunds('CAP1'),
		).rejects.toMatchObject({ failure: 'unavailable' });
	});
});

describe('a PayPal invoice whose answer never came', () => {
	const asked = { reference: 'ST-1-A', orderNumber: 'ST-1', askedAt: '2026-12-20T10:00:00.000Z' };
	const at = (invoice_number: string | undefined, create_time: string | undefined) => ({
		...(invoice_number === undefined ? {} : { invoice_number }),
		...(create_time === undefined ? {} : { metadata: { create_time } }),
	});
	/** PayPal's search answering `items`, and one invoice's own page. */
	const paypal = (items: unknown[] | undefined, invoice: unknown = { status: 'SENT' }) => {
		const calls: Array<{ url: string; body: string | undefined }> = [];
		const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
			calls.push({ url: String(url).slice(config.apiBase.length), body: init?.body as string | undefined });
			if (String(url).endsWith('/v1/oauth2/token')) return Response.json({ access_token: 'test' });
			return Response.json(String(url).includes('/search-invoices') ? { items } : invoice);
		});
		return { gateway: gateway({ fetch: fetch as typeof globalThis.fetch }), calls };
	};

	it('is found by its number, or that number with a second try’s suffix, and gives the payer’s link', async () => {
		for (const number of ['ST-1-A', 'ST-1-A-X1']) {
			const { gateway: shop, calls } = paypal(
				[
					{ id: 'INV-OTHER', status: 'SENT', detail: at('ST-1-B', '2026-12-20T10:00:05Z') },
					{ id: 'INV/1', status: 'SENT', detail: at(number, '2026-12-20T10:00:05Z') },
				],
				{ status: 'SENT', detail: { metadata: { recipient_view_url: 'https://pay.example.test/INV1' } } },
			);
			await expect(shop.findPaymentRequest(asked)).resolves.toMatchObject({
				gatewayRequestId: 'INV/1',
				url: 'https://pay.example.test/INV1',
				report: { gatewayRequestId: 'INV/1', state: 'open', payments: [] },
			});
			expect(calls[1]).toEqual({
				url: '/v2/invoicing/search-invoices?page=1&page_size=100',
				body: JSON.stringify({ reference: 'ST-1' }),
			});
			expect(calls[2]?.url).toBe('/v2/invoicing/invoices/INV%2F1');
		}
	});

	it('has no link when PayPal gives none', async () => {
		const { gateway: shop } = paypal([
			{ id: 'INV1', status: 'SENT', detail: at('ST-1-A', '2026-12-20T09:59:30Z') },
		]);
		await expect(shop.findPaymentRequest(asked)).resolves.toMatchObject({ gatewayRequestId: 'INV1', url: null });
	});

	it('is not one still a draft, one made before we asked, one of another number or one without an id', async () => {
		for (const items of [
			undefined,
			[],
			[{ id: 'INV1', status: 'DRAFT', detail: at('ST-1-A', '2026-12-20T10:00:05Z') }],
			[{ id: 'INV1', status: 'SENT', detail: at('ST-1-A', '2026-12-20T09:58:59Z') }],
			[{ id: 'INV1', status: 'SENT', detail: at('ST-1-A', undefined) }],
			[{ id: 'INV1', status: 'SENT', detail: at('ST-1-AB', '2026-12-20T10:00:05Z') }],
			[{ id: 'INV1', status: 'SENT', detail: at(undefined, '2026-12-20T10:00:05Z') }],
			[{ id: 'INV1', status: 'SENT' }],
			[{ status: 'SENT', detail: at('ST-1-A', '2026-12-20T10:00:05Z') }],
		]) {
			const { gateway: shop, calls } = paypal(items);
			await expect(shop.findPaymentRequest(asked)).resolves.toBeNull();
			expect(calls).toHaveLength(2);
		}
	});
});

describe('the adapter’s own sign-in', () => {
	it('is answered by something that is not JSON: no call is made, and the next one signs in again', async () => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(new Response('<html>Service page</html>'))
			.mockResolvedValueOnce(Response.json({ access_token: 'test' }))
			.mockResolvedValueOnce(Response.json({ status: 'SENT' }));
		const shop = gateway({ fetch });
		await expect(shop.fetchPaymentRequestStatus('INV1')).rejects.toMatchObject({
			failure: 'unreadable',
			message: 'PayPal sign-in answer could not be read',
		});
		expect(fetch).toHaveBeenCalledOnce();
		await expect(shop.fetchPaymentRequestStatus('INV1')).resolves.toMatchObject({ state: 'open' });
	});
});
