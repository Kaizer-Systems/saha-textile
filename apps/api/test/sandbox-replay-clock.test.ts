import { describe, expect, it } from 'vitest';

import { PayPalTestRequests } from '../src/sandbox/paypal-test-requests';
import { installReplayClock } from '../src/sandbox/replay-clock';

describe('the replay clock (brief 16.5)', () => {
	it('reads the replayed moment and runs on from it, until it reads real time again and is taken out', () => {
		const host = { Date };
		const RealDate = Date;
		const before = new RealDate();
		const clock = installReplayClock(host);
		const Replay = host.Date;
		expect(Replay).not.toBe(RealDate);
		expect(Replay.name).toBe('Date');
		clock.set('2025-10-06T09:00:00.000Z');
		const now = new Replay();
		expect(now.getTime()).toBeGreaterThanOrEqual(Date.parse('2025-10-06T09:00:00.000Z'));
		expect(now.getTime()).toBeLessThan(Date.parse('2025-10-06T09:01:00.000Z'));
		expect(Replay.now()).toBeGreaterThanOrEqual(now.getTime());
		expect(new Replay('2026-01-01T00:00:00.000Z').toISOString()).toBe('2026-01-01T00:00:00.000Z');
		expect(new Replay(2026, 0, 2).getFullYear()).toBe(2026);
		expect(new Replay(0).getTime()).toBe(0);
		expect(before instanceof Replay).toBe(true);
		expect(now instanceof RealDate).toBe(true);
		expect(('2025' as unknown) instanceof Replay).toBe(false);
		expect(Replay.parse('2025-10-06T09:00:00.000Z')).toBe(Date.parse('2025-10-06T09:00:00.000Z'));
		clock.set(new RealDate('2024-01-01T00:00:00.000Z'));
		expect(new Replay().getUTCFullYear()).toBe(2024);
		clock.real();
		expect(Math.abs(Replay.now() - RealDate.now())).toBeLessThan(1000);
		clock.restore();
		expect(host.Date).toBe(RealDate);
		expect(installReplayClock().set).toBeTypeOf('function');
		globalThis.Date = RealDate;
	});
});

describe('PayPal test mode for the demo orders', () => {
	it('makes a request, reports it paid in full in its own currency, and forgets a cancelled one', async () => {
		const paypal = new PayPalTestRequests();
		expect(paypal.gateway).toBe('paypal');
		expect(paypal.requestReach({ email: 'demo@example.test', mobile: null })).toEqual({
			email: true,
			sms: false,
			needs: 'email',
		});
		expect(paypal.requestReach({ email: null, mobile: null }).email).toBe(false);
		const made = await paypal.createPaymentRequest({
			reference: 'ST-2510-000001/Q1',
			orderNumber: 'ST-2510-000001',
			currency: 'USD',
			amountMinor: 9345,
			customer: { name: 'Demo', email: null, mobile: null },
			validDays: 7,
			emailSubject: 'Pay',
			smsText: null,
			items: [],
		});
		expect(made).toEqual({
			gatewayRequestId: 'TEST-INV2-ST2510000001Q1',
			url: 'https://www.sandbox.paypal.com/invoice/p/#TEST-INV2-ST2510000001Q1',
			auditRecord: { mode: 'test', invoice_id: 'TEST-INV2-ST2510000001Q1' },
		});
		const report = await paypal.fetchPaymentRequestStatus(made.gatewayRequestId);
		expect(report.state).toBe('paid');
		expect(report.payments).toEqual([
			expect.objectContaining({
				gatewayReference: 'TEST-CAPTURE-ST2510000001Q1',
				amountMinor: 9345,
				currency: 'USD',
				method: 'paypal',
			}),
		]);
		await paypal.cancelPaymentRequest(made.gatewayRequestId);
		expect((await paypal.fetchPaymentRequestStatus(made.gatewayRequestId)).state).toBe('unknown');
	});
});
