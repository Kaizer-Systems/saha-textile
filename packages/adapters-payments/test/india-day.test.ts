import { afterEach, describe, expect, it, vi } from 'vitest';

import { parsePayPalConfig, PayPalPaymentGateway } from '../src/index';

/** PayPal's due date for an invoice that names no end of its own: so many days after today in India. */
describe('the due date of a PayPal invoice', () => {
	afterEach(() => vi.useRealTimers());

	const dueWhenMadeAt = async (now: string): Promise<unknown> => {
		vi.useFakeTimers({ now: new Date(now) });
		const config = parsePayPalConfig({ clientId: 'id', clientSecret: 'secret', env: 'sandbox' });
		if (!config.configured) throw new Error('test config');
		const bodies: Array<{ detail: { payment_term: { due_date: string } } }> = [];
		const gateway = new PayPalPaymentGateway({
			config,
			orders: {} as never,
			payments: {} as never,
			fetch: (async (url: string | URL | Request, init?: RequestInit) => {
				const path = String(url).replace(config.apiBase, '');
				if (path === '/v1/oauth2/token') return Response.json({ access_token: 'tok', expires_in: 3600 });
				if (path === '/v2/invoicing/invoices') {
					bodies.push(JSON.parse(String(init?.body)));
					return Response.json({ id: 'INV2-1' });
				}
				if (path.endsWith('/send')) return Response.json({});
				return Response.json({ detail: { metadata: { recipient_view_url: 'https://paypal.test/INV2-1' } } });
			}) as typeof fetch,
		});
		await gateway.createPaymentRequest({
			reference: 'ST-1/Q1',
			orderNumber: 'ST-1',
			currency: 'GBP',
			amountMinor: 3444,
			customer: { name: 'Jane', email: 'jane@example.test', mobile: null },
			validDays: 7,
			emailSubject: 'Pay for your order',
			smsText: null,
			items: [{ name: 'Saree', quantity: 1, unitAmountMinor: 3444 }],
		});
		return bodies[0]?.detail.payment_term.due_date;
	};

	it('is the seventh day after today in India, whatever the hour', async () => {
		expect(await dueWhenMadeAt('2027-03-31T18:29:59.999Z')).toBe('2027-04-07');
		// 00:00, 02:00 and 05:30 on 1 April.
		expect(await dueWhenMadeAt('2027-03-31T18:30:00.000Z')).toBe('2027-04-08');
		expect(await dueWhenMadeAt('2027-03-31T20:30:00.000Z')).toBe('2027-04-08');
		expect(await dueWhenMadeAt('2027-04-01T00:00:00.000Z')).toBe('2027-04-08');
	});
});
