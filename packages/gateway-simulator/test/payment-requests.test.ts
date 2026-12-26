import { afterEach, describe, expect, it } from 'vitest';

import { validUntil } from '../src/ccavenue.ts';
import type { RunningSimulator } from '../src/index.ts';
import { readPending } from '../src/paypal.ts';
import { control, postForm, simulatorWithAdapters } from './support.ts';

/**
 * Payment requests in the states audit cards A-41 and A-42 need: a CCAvenue Quick Invoice paid after the shop cancelled
 * or ended its request (CCAvenue has no cancel call, so the link is payable until its own validity ends), and a PayPal
 * invoice whose payment stays pending while an e-cheque clears, then completes or bounces.
 */

let running: RunningSimulator | null = null;
afterEach(async () => {
	await running?.close();
	running = null;
});

async function setUp() {
	const parts = await simulatorWithAdapters();
	running = parts.simulator;
	return parts;
}

const DAY = 86_400_000;
const request = (currency: 'INR' | 'USD', reference: string, validDays = 3) => ({
	reference,
	orderNumber: reference.split('/')[0] as string,
	currency,
	amountMinor: 250_000,
	customer: { name: 'Pia', email: 'pia@example.test', mobile: null },
	validDays,
	emailSubject: 'Pay',
	smsText: null,
	items: [{ name: 'Saree', quantity: 1, unitAmountMinor: 250_000 }],
});

describe('a CCAvenue Quick Invoice after the shop is done with it (A-41)', () => {
	it('stays payable until CCAvenue’s own validity ends, whatever the shop cancelled', async () => {
		const { simulator, ccavenue } = await setUp();
		const created = await ccavenue.createPaymentRequest(request('INR', 'ST-QI-9/Q1'));
		const id = created.gatewayRequestId;
		const invoice = simulator.store.state.invoices[id];
		expect(Date.parse(invoice?.validUntil as string) - Date.parse(invoice?.createdAt as string)).toBe(3 * DAY);
		// The shop ends its request; CCAvenue is not told (it has no call for that) and the link still works.
		await ccavenue.cancelPaymentRequest(id);
		const late = new Date(Date.now() + DAY).toISOString();
		expect((await control(simulator, `/simulator/ccavenue/invoices/${id}/pay`, { at: late })).status).toBe(200);
		await expect(ccavenue.fetchPaymentRequestStatus(id)).resolves.toMatchObject({
			state: 'paid',
			// Read as paid now: no payment is booked on a day that hasn't come.
			payments: [{ amountMinor: 250_000, at: expect.any(String) }],
		});
		expect(simulator.store.state.invoices[id]?.payments).toMatchObject([{ at: late }]);
		// Once its validity is over CCAvenue refuses the payment.
		const after = new Date(Date.now() + 4 * DAY).toISOString();
		const refused = await control(simulator, `/simulator/ccavenue/invoices/${id}/pay`, { at: after });
		expect(refused).toMatchObject({ status: 410, body: { error: expect.stringContaining('validity ended') } });
		expect((await control(simulator, `/simulator/ccavenue/invoices/${id}/pay`, { at: 'soon' })).status).toBe(400);
		// The payer's own page says so too.
		if (invoice) invoice.validUntil = new Date(Date.now() - 1).toISOString();
		expect(
			await (await postForm(`${simulator.address}/simulator/ccavenue/invoices/${id}/paid`, {})).text(),
		).toContain('This payment request has expired.');
	});

	it('reads the validity in the unit CCAvenue was given', () => {
		const from = Date.parse('2026-12-12T00:00:00Z');
		expect(validUntil(from, '2', 'days')).toBe('2026-12-14T00:00:00.000Z');
		expect(validUntil(from, '5', 'hours')).toBe('2026-12-12T05:00:00.000Z');
		expect(validUntil(from, '30', 'minutes')).toBe('2026-12-12T00:30:00.000Z');
		expect(validUntil(from, '1', undefined)).toBe('2026-12-13T00:00:00.000Z');
		expect(validUntil(from, undefined, 'days')).toBeNull();
		expect(validUntil(from, '0', 'days')).toBeNull();
	});
});

describe('a request whose answer was lost (R1-04)', () => {
	it.each([
		['ccavenue', 'INR', 'generateQuickInvoice'],
		['paypal', 'USD', 'invoices'],
	] as const)(
		'is found again at %s by its number, and paid there reads as paid',
		async (gateway, currency, operation) => {
			const parts = await setUp();
			const port = parts[gateway];
			const asked = { ...request(currency, 'ST-LOST-1/Q2'), orderNumber: 'ST-LOST-1' };
			const sought = {
				reference: asked.reference,
				orderNumber: asked.orderNumber,
				askedAt: new Date().toISOString(),
			};
			expect(await port.findPaymentRequest(sought)).toBeNull();
			// PayPal drafts an invoice and then sends it: the answer to the sending is the one that is lost.
			if (gateway === 'paypal') {
				const made = await port.createPaymentRequest(asked);
				expect((await port.findPaymentRequest(sought))?.gatewayRequestId).toBe(made.gatewayRequestId);
			} else {
				await control(parts.simulator, '/simulator/faults', { gateway, operation, loseAnswer: true });
				await expect(port.createPaymentRequest(asked)).rejects.toThrow();
			}
			const found = await port.findPaymentRequest(sought);
			expect(found).toMatchObject({ report: { state: 'open', payments: [] } });
			// PayPal gives the payer's link again; CCAvenue's lookup has none.
			if (gateway === 'paypal') expect(found?.url).toContain('http');
			else expect(found?.url).toBeNull();
			// Another request of the same order is not taken for it.
			expect(await port.findPaymentRequest({ ...sought, reference: 'ST-LOST-1/Q3' })).toBeNull();
			// CCAvenue's lookup names no invoice either, so the payer's page is found on its own side.
			const [held] = Object.values(parts.simulator.store.state.invoices);
			await control(parts.simulator, `/simulator/${gateway}/invoices/${held?.id}/pay`, {});
			expect((await port.findPaymentRequest(sought))?.report).toMatchObject({
				state: 'paid',
				payments: [{ amountMinor: 250_000 }],
			});
		},
	);
});

describe('a PayPal invoice paid by e-cheque (A-42)', () => {
	it('is PAYMENT_PENDING while the e-cheque clears, listed among its payments, then paid', async () => {
		const { simulator, paypal } = await setUp();
		const created = await paypal.createPaymentRequest(request('USD', 'ST-EC-1/Q1'));
		const id = created.gatewayRequestId;
		const paid = await control(simulator, `/simulator/paypal/invoices/${id}/pay`, { pending: { days: 3 } });
		expect(paid.body).toMatchObject({
			status: 'PAYMENT_PENDING',
			payments: [{ status: 'PENDING', then: 'COMPLETED' }],
		});
		// PayPal's invoice says the money has not arrived, yet the payment is listed: a reader must go by the status.
		await expect(paypal.fetchPaymentRequestStatus(id)).resolves.toMatchObject({
			state: 'pending',
			payments: [{ amountMinor: 2_500_00 }],
		});
		// Three days on (here: the clearing moved to now), it has cleared.
		await control(simulator, `/simulator/paypal/invoices/${id}/clear`, {});
		await expect(paypal.fetchPaymentRequestStatus(id)).resolves.toMatchObject({
			state: 'paid',
			payments: [{ amountMinor: 2_500_00 }],
		});
	});

	it('clears by itself when its day comes, and a bounced e-cheque leaves the invoice payable again', async () => {
		const { simulator, paypal } = await setUp();
		const first = (await paypal.createPaymentRequest(request('USD', 'ST-EC-2/Q1'))).gatewayRequestId;
		const fourDaysAgo = new Date(Date.now() - 4 * DAY).toISOString();
		await control(simulator, `/simulator/paypal/invoices/${first}/pay`, {
			at: fourDaysAgo,
			pending: { days: 3, then: 'FAILED', listed: false },
		});
		await expect(paypal.fetchPaymentRequestStatus(first)).resolves.toMatchObject({ state: 'open', payments: [] });
		expect(simulator.store.state.invoices[first]).toMatchObject({
			status: 'SENT',
			payments: [{ status: 'FAILED' }],
		});

		// Unlisted while pending (the other reading of PayPal's silence): nothing shows until it clears.
		const second = (await paypal.createPaymentRequest(request('USD', 'ST-EC-3/Q1'))).gatewayRequestId;
		await control(simulator, `/simulator/paypal/invoices/${second}/pay`, { pending: { days: 5, listed: false } });
		await expect(paypal.fetchPaymentRequestStatus(second)).resolves.toMatchObject({
			state: 'pending',
			payments: [],
		});
		await control(simulator, `/simulator/paypal/invoices/${second}/clear`, { status: 'FAILED' });
		expect(simulator.store.state.invoices[second]).toMatchObject({ status: 'SENT' });
	});

	it('stays pending while one of two e-cheques is still clearing, and is part paid when only one comes through', async () => {
		const { simulator, paypal } = await setUp();
		const id = (await paypal.createPaymentRequest(request('USD', 'ST-EC-4/Q1'))).gatewayRequestId;
		const part = { value: '1000.00', status: 'PAYMENT_PENDING' };
		await control(simulator, `/simulator/paypal/invoices/${id}/pay`, {
			...part,
			at: new Date(Date.now() - 2 * DAY).toISOString(),
			pending: { days: 1 },
		});
		await control(simulator, `/simulator/paypal/invoices/${id}/pay`, {
			...part,
			pending: { days: 9, then: 'FAILED' },
		});
		await expect(paypal.fetchPaymentRequestStatus(id)).resolves.toMatchObject({ state: 'pending' });
		await control(simulator, `/simulator/paypal/invoices/${id}/clear`, {});
		expect(simulator.store.state.invoices[id]).toMatchObject({ status: 'PARTIALLY_PAID' });
		expect((await control(simulator, '/simulator/paypal/invoices/NONE/clear', {})).status).toBe(404);
	});

	it('checks the pending setting it is given', async () => {
		const { simulator } = await setUp();
		expect(readPending(undefined)).toBeNull();
		expect(readPending({ days: 2 })).toEqual({ days: 2, then: 'COMPLETED', listed: true });
		expect(readPending({ days: 0, then: 'FAILED', listed: false })).toEqual({
			days: 0,
			then: 'FAILED',
			listed: false,
		});
		expect(readPending(5)).toBe('pending.days must be a whole number');
		expect(readPending({ days: 1.5 })).toBe('pending.days must be a whole number');
		expect(readPending({ days: -1 })).toBe('pending.days must be a whole number');
		expect(readPending({ days: 1, then: 'LATER' })).toBe('pending.then must be COMPLETED or FAILED');
		const refused = await control(simulator, '/simulator/paypal/invoices/X/pay', { pending: { days: 'two' } });
		expect(refused).toMatchObject({ status: 400, body: { error: 'pending.days must be a whole number' } });
	});
});
