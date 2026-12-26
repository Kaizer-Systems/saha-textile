import { istDay } from '@saha-textile/core-domain/days';
import { afterEach, describe, expect, it } from 'vitest';

import type { RunningSimulator } from '../src/index.ts';
import {
	CCAVENUE_PAGES,
	control,
	formFields,
	postForm,
	RETURN_URL,
	receiver,
	simulatorWithAdapters,
} from './support.ts';

/**
 * The real CCAvenue adapter against the simulator, by settings alone (owner, 6 Dec 2026): the billing page, the
 * browser's return, the Status API, refunds, notices, Quick Invoice and faults.
 */

let running: RunningSimulator | null = null;
afterEach(async () => {
	await running?.close();
	running = null;
});

async function setUp(settings = {}, timeoutMs?: number) {
	const parts = await simulatorWithAdapters(settings, timeoutMs);
	running = parts.simulator;
	return parts;
}

/** Starts a payment through the adapter and posts its form to the billing page, as the browser does. */
async function pay(gateway: Awaited<ReturnType<typeof setUp>>['ccavenue'], attemptId: string, amountMinor = 149_910) {
	const intent = await gateway.createPayment({ attemptId, amountMinor, currency: 'INR', returnUrl: RETURN_URL });
	if (intent.handoff.kind !== 'form-post') throw new Error('expected a form post');
	return postForm(intent.handoff.url, intent.handoff.fields);
}

describe('a CCAvenue payment on the simulator', () => {
	it('pays on the choice page, returns to the API and answers the Status API', async () => {
		const { simulator, ccavenue } = await setUp();
		const choice = await (await pay(ccavenue, 'ST-2512-000001-1')).text();
		expect(choice).toContain('CCAvenue test payment');
		expect(choice).toContain('₹1499.10');
		const back = formFields(
			await (
				await postForm(`${simulator.address}/simulator/ccavenue/pay/ST-2512-000001-1`, { outcome: 'success' })
			).text(),
		);
		expect(back.action).toBe(RETURN_URL);
		const claim = await ccavenue.verifyCallback(back.fields);
		expect(claim).toMatchObject({ state: 'authorized', amountMinor: 149_910, wayOfPaying: 'upi' });
		const [day, month, year] = istDay(new Date()).split('-').reverse();
		expect(claim.auditRecord['trans_date']).toMatch(new RegExp(`^${day}/${month}/${year} \\d\\d:\\d\\d:\\d\\d$`));
		const status = await ccavenue.fetchPaymentStatus({
			attemptId: 'ST-2512-000001-1',
			gatewayReference: claim.gatewayReference,
		});
		expect(status).toMatchObject({ state: 'authorized', amountMinor: 149_910, currency: 'INR' });
		await expect(
			ccavenue.fetchPaymentStatus({ attemptId: 'ST-2512-000001-1', gatewayReference: '1' }),
		).resolves.toBeNull();
		await expect(ccavenue.fetchPaymentStatus({ attemptId: 'ST-NONE-1' })).resolves.toBeNull();
		// The order id is spent: a second payment page for it is refused.
		expect(await (await pay(ccavenue, 'ST-2512-000001-1')).text()).toContain('processed already');
		// A button pressed again changes nothing.
		expect(
			await (
				await postForm(`${simulator.address}/simulator/ccavenue/pay/ST-2512-000001-1`, { outcome: 'failure' })
			).text(),
		).toContain('not waiting for a choice');
	});

	it.each([
		['failure', 'failed', 'failed', 'Declined by issuer'],
		['timeout', 'failed', 'failed', 'Timeout'],
		['pending', 'authorized', 'pending', null],
		['fraud', 'authorized', 'review', null],
	])('plays %s', async (outcome, claimed, enquired, reason) => {
		const { simulator, ccavenue } = await setUp();
		await control(simulator, '/simulator/plans', { gateway: 'ccavenue', outcome, way: 'card' });
		const back = formFields(await (await pay(ccavenue, 'ST-PLAN-1')).text());
		expect(back.action).toBe(RETURN_URL);
		await expect(ccavenue.verifyCallback(back.fields)).resolves.toMatchObject({
			state: claimed,
			wayOfPaying: 'card',
		});
		const status = await ccavenue.fetchPaymentStatus({ attemptId: 'ST-PLAN-1' });
		expect(status).toMatchObject({ state: enquired, failureReason: reason });
	});

	it('sends a cancelled payment to the cancel address, and an abandoned one nowhere', async () => {
		const { simulator, ccavenue } = await setUp();
		await control(simulator, '/simulator/plans', { gateway: 'ccavenue', outcome: 'cancel', match: 'ST-C' });
		await control(simulator, '/simulator/plans', { gateway: 'ccavenue', outcome: 'abandon', match: 'ST-A' });
		const cancelled = formFields(await (await pay(ccavenue, 'ST-C-1')).text());
		await expect(ccavenue.verifyCallback(cancelled.fields)).resolves.toMatchObject({ state: 'cancelled' });
		expect(await (await pay(ccavenue, 'ST-A-1')).text()).toContain('left without going back');
		await expect(ccavenue.fetchPaymentStatus({ attemptId: 'ST-A-1' })).resolves.toMatchObject({ state: 'pending' });
	});

	it('keeps a paid record hidden until the test reveals it (HDFC’s delay), then sends the late notice', async () => {
		const notices = await receiver();
		const { simulator, ccavenue } = await setUp({ ccavenueNotifyUrl: `${notices.url}/payments/ccavenue/notify` });
		try {
			await control(simulator, '/simulator/plans', {
				gateway: 'ccavenue',
				outcome: 'noRecord',
				returnDelayMs: 1500,
				paidMinor: 100,
			});
			const page = await (await pay(ccavenue, 'ST-LATE-1')).text();
			expect(page).toContain("setTimeout(function(){document.getElementById('back').submit()},1500)");
			await expect(ccavenue.fetchPaymentStatus({ attemptId: 'ST-LATE-1' })).resolves.toBeNull();
			const settled = await control(simulator, '/simulator/ccavenue/orders/ST-LATE-1', {
				reveal: true,
				status: 'Shipped',
				notify: true,
			});
			expect(settled.body).toMatchObject({ notified: 200 });
			await expect(ccavenue.fetchPaymentStatus({ attemptId: 'ST-LATE-1' })).resolves.toMatchObject({
				state: 'captured',
				amountMinor: 100,
			});
			const notice = Object.fromEntries(new URLSearchParams(notices.received[0]?.body));
			expect(notices.received[0]?.path).toBe('/payments/ccavenue/notify');
			await expect(ccavenue.verifyCallback(notice)).resolves.toMatchObject({
				attemptId: 'ST-LATE-1',
				amountMinor: 100,
			});
			expect((await control(simulator, '/simulator/ccavenue/orders/NONE', {})).status).toBe(404);
			expect((await control(simulator, '/simulator/ccavenue/orders/ST-LATE-1', {})).body).toMatchObject({
				notified: null,
			});
		} finally {
			await notices.close();
		}
	});

	it('sends a planned notice on its own after the wait', async () => {
		const notices = await receiver(503);
		const { simulator, ccavenue } = await setUp({ ccavenueNotifyUrl: notices.url });
		try {
			await control(simulator, '/simulator/plans', {
				gateway: 'ccavenue',
				outcome: 'success',
				notifyAfterMs: 10,
			});
			await pay(ccavenue, 'ST-NOTE-1');
			await expect.poll(() => notices.received.length).toBe(1);
			await expect
				.poll(() => simulator.store.state.log.some((entry) => entry.detail === 'ST-NOTE-1 → 503'))
				.toBe(true);
		} finally {
			await notices.close();
		}
	});

	it('closes with a notice still waiting, and sends none without an address', async () => {
		const { simulator, ccavenue } = await setUp();
		await control(simulator, '/simulator/plans', {
			gateway: 'ccavenue',
			outcome: 'success',
			notifyAfterMs: 60_000,
		});
		await control(simulator, '/simulator/plans', { gateway: 'ccavenue', outcome: 'success', notifyAfterMs: 0 });
		await pay(ccavenue, 'ST-WAIT-1');
		await pay(ccavenue, 'ST-WAIT-2');
		await expect
			.poll(() => simulator.store.state.log.filter((entry) => entry.operation === 'notify').length)
			.toBe(0);
	});

	it('refunds, refuses what CCAvenue refuses, and lists refunds', async () => {
		const { simulator, ccavenue } = await setUp();
		await control(simulator, '/simulator/plans', { gateway: 'ccavenue', outcome: 'success' });
		const back = formFields(await (await pay(ccavenue, 'ST-RF-1', 100_000)).text());
		const { gatewayReference } = await ccavenue.verifyCallback(back.fields);
		const reference = gatewayReference as string;
		const refund = (refundReference: string, amountMinor: number) =>
			ccavenue.refundPayment({ gatewayReference: reference, refundReference, amountMinor, currency: 'INR' });
		await expect(refund('RF1', 40_000)).resolves.toMatchObject({ outcome: 'accepted' });
		await expect(refund('RF1', 10_000)).resolves.toMatchObject({ outcome: 'duplicate', refusalCode: '51309' });
		await expect(refund('RF2', 70_000)).resolves.toMatchObject({ outcome: 'refused', refusalCode: '51329' });
		await control(simulator, '/simulator/settings', { ccavenueRefundStatus: 'TS-REFA' });
		await expect(refund('RF3', 60_000)).resolves.toMatchObject({ outcome: 'accepted' });
		await expect(ccavenue.fetchPaymentStatus({ attemptId: 'ST-RF-1' })).resolves.toMatchObject({
			state: 'refunded',
		});
		await expect(ccavenue.fetchRefunds(reference)).resolves.toMatchObject([
			{ refundReference: 'RF1', amountMinor: 40_000, state: 'completed' },
			{ refundReference: 'RF3', amountMinor: 60_000, state: 'pending' },
		]);
		expect((await control(simulator, '/simulator/ccavenue/refunds/RF3', { status: 'TS-REFF' })).body).toMatchObject(
			{ status: 'TS-REFF' },
		);
		expect((await control(simulator, '/simulator/ccavenue/refunds/RF3', {})).body).toMatchObject({
			status: 'TS-REFF',
		});
		expect((await control(simulator, '/simulator/ccavenue/refunds/NONE', {})).status).toBe(404);
		await expect(ccavenue.fetchRefunds('999')).resolves.toEqual([]);
		await expect(
			ccavenue.refundPayment({
				gatewayReference: '999',
				refundReference: 'RF9',
				amountMinor: 1,
				currency: 'INR',
			}),
		).resolves.toMatchObject({ outcome: 'refused', refusalCode: '51310' });
		await control(simulator, '/simulator/plans', { gateway: 'ccavenue', outcome: 'failure' });
		const failed = await ccavenue.verifyCallback(formFields(await (await pay(ccavenue, 'ST-RF-2')).text()).fields);
		await expect(
			ccavenue.refundPayment({
				gatewayReference: failed.gatewayReference as string,
				refundReference: 'RF8',
				amountMinor: 1,
				currency: 'INR',
			}),
		).resolves.toMatchObject({ outcome: 'refused', refusalCode: '51328' });
	});

	it('plays faults: an error status, a lost answer, a slow line', async () => {
		const { simulator, ccavenue } = await setUp({}, 200);
		await control(simulator, '/simulator/plans', { gateway: 'ccavenue', outcome: 'success' });
		const { gatewayReference } = await ccavenue.verifyCallback(
			formFields(await (await pay(ccavenue, 'ST-F-1')).text()).fields,
		);
		await control(simulator, '/simulator/faults', {
			gateway: 'ccavenue',
			operation: 'orderStatusTracker',
			status: 503,
		});
		await expect(ccavenue.fetchPaymentStatus({ attemptId: 'ST-F-1' })).rejects.toMatchObject({
			failure: 'unavailable',
		});
		await control(simulator, '/simulator/faults', {
			gateway: 'ccavenue',
			operation: 'refundOrder',
			loseAnswer: true,
		});
		const refund = {
			gatewayReference: gatewayReference as string,
			refundReference: 'RFL',
			amountMinor: 100,
			currency: 'INR',
		};
		await expect(ccavenue.refundPayment(refund)).rejects.toMatchObject({ failure: 'unavailable' });
		await expect(ccavenue.fetchRefunds(gatewayReference as string)).resolves.toMatchObject([
			{ refundReference: 'RFL' },
		]);
		await expect(ccavenue.refundPayment(refund)).resolves.toMatchObject({ outcome: 'duplicate' });
		await control(simulator, '/simulator/faults', { gateway: 'ccavenue', operation: '*', delayMs: 400, times: 0 });
		await expect(ccavenue.fetchPaymentStatus({ attemptId: 'ST-F-1' })).rejects.toMatchObject({
			failure: 'unavailable',
		});
		expect((await control(simulator, '/simulator/faults', undefined, 'DELETE')).body).toEqual({ faults: [] });
		await control(simulator, '/simulator/faults', {
			gateway: 'ccavenue',
			operation: 'paymentPage',
			status: 500,
			delayMs: 1,
		});
		expect((await pay(ccavenue, 'ST-F-2')).status).toBe(500);
	});

	it('refuses a payment page it cannot read, and merchant calls it does not know', async () => {
		const { simulator, ccavenue } = await setUp();
		const url = `${simulator.address}/transaction/transaction.do?command=initiateTransaction`;
		expect(await (await postForm(url, { encRequest: 'aa', access_code: 'WRONG' })).text()).toContain(
			'Invalid access code',
		);
		expect(
			await (await postForm(url, { encRequest: 'zz', access_code: 'LOCALGATEWAYSIMULATOR' })).text(),
		).toContain('could not be read');
		const cipher = simulator.store ? (await import('../src/index.ts')).KitCipher : null;
		const kit = new (cipher as NonNullable<typeof cipher>)('localgatewaysimulatorworkingkey1');
		const request = (pairs: string) =>
			postForm(url, { encRequest: kit.encrypt(pairs), access_code: 'LOCALGATEWAYSIMULATOR' });
		for (const pairs of [
			'merchant_id=9&order_id=A-1&currency=INR&amount=1.00&redirect_url=x&',
			'merchant_id=100001&order_id=bad id&currency=INR&amount=1.00&redirect_url=x&',
			'merchant_id=100001&order_id=A-1&currency=USD&amount=1.00&redirect_url=x&',
			'merchant_id=100001&order_id=A-1&currency=INR&amount=one&redirect_url=x&',
			'merchant_id=100001&order_id=A-1&currency=INR&amount=1.00&',
			'merchant_id=100001&currency=INR&amount=1.00&redirect_url=x&',
		])
			expect(await (await request(pairs)).text()).toContain('could not be read');
		const getPage = await fetch(
			`${url}&encRequest=${kit.encrypt('merchant_id=100001&order_id=G-1&currency=INR&amount=5&redirect_url=http://x/r&')}&access_code=LOCALGATEWAYSIMULATOR`,
		);
		expect(await getPage.text()).toContain('₹5.00');
		const servlet = `${simulator.address}/apis/servlet/DoWebTrans`;
		const call = async (fields: Record<string, string>) => (await postForm(servlet, fields)).text();
		expect(await call({ command: 'orderStatusTracker', access_code: 'WRONG' })).toBe(
			'status=1&enc_response=Failure&enc_error_code=51407',
		);
		const base = { access_code: 'LOCALGATEWAYSIMULATOR' };
		expect(await call({ ...base, command: 'orderStatusTracker', enc_request: 'zz' })).toContain('51419');
		expect(await call({ ...base, command: 'orderStatusTracker', enc_request: kit.encrypt('not json') })).toContain(
			'51419',
		);
		expect(await call({ ...base, command: 'cancelOrder', enc_request: kit.encrypt('{}') })).toContain('51001');
		expect(await call({ ...base, command: 'refundOrder', enc_request: kit.encrypt('{}') })).toContain('status=0');
		expect(await call({ ...base, command: 'invoiceList', enc_request: kit.encrypt('{}') })).toContain('51419');
		await expect(ccavenue.verifyCallback({ encResp: 'zz' })).rejects.toThrow();
		expect(kit.decrypt('zz')).toBeNull();
	});

	it('sends and settles a Quick Invoice', async () => {
		const { simulator, ccavenue } = await setUp();
		const created = await ccavenue.createPaymentRequest({
			reference: 'ST-QI-1/Q1',
			orderNumber: 'ST-QI-1',
			currency: 'INR',
			amountMinor: 250_000,
			customer: { name: 'Pia', email: 'pia@example.test', mobile: null },
			validDays: 3,
			emailSubject: 'Pay',
			smsText: null,
			items: [],
		});
		// The link is on CCAvenue's payment host, as CCAvenue hands it out; the redirect brings the page here.
		const link = `${CCAVENUE_PAGES}/simulator/ccavenue/invoices/${created.gatewayRequestId}`;
		expect(created.url).toBe(link);
		await expect(ccavenue.fetchPaymentRequestStatus(created.gatewayRequestId)).resolves.toMatchObject({
			state: 'open',
		});
		expect(await (await fetch(link)).text()).toContain('Payment request');
		expect(await (await postForm(`${link}/paid`, { outcome: 'pay' })).text()).toContain('is paid');
		await control(simulator, `/simulator/ccavenue/invoices/${created.gatewayRequestId}/pay`, {
			amount: '10.00',
			status: 'Successful',
		});
		await expect(ccavenue.fetchPaymentRequestStatus(created.gatewayRequestId)).resolves.toMatchObject({
			state: 'paid',
			payments: [{ amountMinor: 250_000 }, { amountMinor: 1000 }],
		});
		await expect(ccavenue.fetchPaymentRequestStatus('42')).resolves.toMatchObject({ state: 'unknown' });
		expect((await control(simulator, '/simulator/ccavenue/invoices/42/pay', {})).status).toBe(404);
		expect(await (await fetch(`${simulator.address}/simulator/ccavenue/invoices/42`)).text()).toContain(
			'No such payment request',
		);
		expect(await (await postForm(`${simulator.address}/simulator/ccavenue/invoices/42/paid`, {})).text()).toContain(
			'No such payment request',
		);
	});
});
