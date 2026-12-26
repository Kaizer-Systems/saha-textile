import { indiaClockOf, istDay } from '@saha-textile/core-domain/days';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EventEmitter } from 'node:events';

import { indiaTime } from '../src/http.ts';
import { main, printLine, runAsProgram, settingsFromArgs, stopOnSignals, type RunningSimulator } from '../src/index.ts';
import { readPayoutRequest } from '../src/payouts.ts';
import { control, formFields, postForm, RETURN_URL, simulatorWithAdapters } from './support.ts';

let running: RunningSimulator | null = null;
afterEach(async () => {
	await running?.close();
	running = null;
});

/** The headings the admin's payout import guesses from (apps/admin payout-columns.ts), copied as the file's contract. */
const CCAVENUE_HEADING = 'Settlement ID,Settlement Date,Tracking ID,Order No,Gross Amount,Fee,GST,Kept Back';

describe('payout files', () => {
	it('pays each CCAvenue payment once, less charges and GST, as the admin import reads it', async () => {
		const { simulator, ccavenue } = await simulatorWithAdapters();
		running = simulator;
		const trackings: string[] = [];
		for (const [attemptId, amountMinor, outcome] of [
			['ST-P-1', 340_000, 'success'],
			['ST-P-2', 1_650_000, 'success'],
			['ST-P-3', 50_000, 'failure'],
		] as const) {
			await control(simulator, '/simulator/plans', { gateway: 'ccavenue', outcome });
			const intent = await ccavenue.createPayment({
				attemptId,
				amountMinor,
				currency: 'INR',
				returnUrl: RETURN_URL,
			});
			if (intent.handoff.kind !== 'form-post') throw new Error('expected a form post');
			const page = await (await postForm(intent.handoff.url, intent.handoff.fields)).text();
			trackings.push((await ccavenue.verifyCallback(formFields(page).fields)).gatewayReference as string);
		}
		const payout = await control(simulator, '/simulator/payouts', {
			gateway: 'ccavenue',
			date: '2026-12-14',
			payoutReference: 'CC-PO-1',
			short: { reference: trackings[0], paise: 10_000 },
			keptBack: { reference: trackings[1], paise: 50_000 },
		});
		expect(payout.body).toMatchObject({
			payoutReference: 'CC-PO-1',
			rows: [
				{
					reference: trackings[0],
					orderNumber: 'ST-P-1',
					grossPaise: 330_000,
					chargesPaise: 6800,
					gstPaise: 1224,
				},
				{
					reference: trackings[1],
					grossPaise: 1_650_000,
					chargesPaise: 33_000,
					gstPaise: 5940,
					keptBackPaise: 50_000,
				},
			],
			netPaise: 330_000 - 6800 - 1224 + 1_650_000 - 33_000 - 5940 - 50_000,
		});
		const lines = String(payout.body['csv']).trim().split('\n');
		expect(lines[0]).toBe(CCAVENUE_HEADING);
		expect(lines[1]).toBe(`CC-PO-1,2026-12-14,${trackings[0]},ST-P-1,3300.00,68.00,12.24,0.00`);
		// Paid once: the next payout is empty, unless the test asks the gateway to pay again.
		expect(
			(await control(simulator, '/simulator/payouts', { gateway: 'ccavenue', date: '2026-12-15' })).body,
		).toMatchObject({
			rows: [],
			payoutReference: 'CCAVENUE-20261215',
		});
		const again = await fetch(`${simulator.address}/simulator/payouts/ccavenue.csv?date=2026-12-16&again=true`);
		expect(again.headers.get('content-type')).toContain('text/csv');
		expect((await again.text()).trim().split('\n')).toHaveLength(1);
		expect((await fetch(`${simulator.address}/simulator/payouts/paypal.csv?date=16-12-2026`)).status).toBe(400);
		expect((await control(simulator, '/simulator/payouts', { gateway: 'stripe' })).status).toBe(400);
	});

	it('pays PayPal captures in rupees at its rate, less its fee', async () => {
		const { simulator, paypal } = await simulatorWithAdapters();
		running = simulator;
		await control(simulator, '/simulator/plans', { gateway: 'paypal', outcome: 'approve' });
		await control(simulator, '/simulator/plans', { gateway: 'paypal', outcome: 'approvePending' });
		const captures: string[] = [];
		for (const attemptId of ['ST-PP-1', 'ST-PP-2']) {
			const intent = await paypal.createPayment({
				attemptId,
				amountMinor: 2500,
				currency: 'USD',
				returnUrl: 'http://x/r',
			});
			const orderId = intent.auditRecord['paypal_order_id'] as string;
			await fetch(`${simulator.address}/checkoutnow?token=${orderId}`, { redirect: 'manual' });
			captures.push(
				(await paypal.fetchPaymentStatus({ attemptId, gatewayReference: orderId }))?.gatewayReference as string,
			);
		}
		await paypal.createPayment({
			attemptId: 'ST-PP-3',
			amountMinor: 100,
			currency: 'GBP',
			returnUrl: 'http://x/r',
		});
		const payout = await control(simulator, '/simulator/payouts', { gateway: 'paypal', date: '2026-12-14' });
		expect(payout.body).toMatchObject({
			rows: [
				{
					reference: captures[0],
					orderNumber: 'ST-PP-1',
					grossPaise: 210_250,
					chargesPaise: 11_774,
					gstPaise: 0,
				},
			],
			netPaise: 210_250 - 11_774,
		});
		const unknownRate = simulator.store.state.paypal[Object.keys(simulator.store.state.paypal)[1] as string];
		if (unknownRate) {
			unknownRate.captureStatus = 'COMPLETED';
			unknownRate.currency = 'XYZ';
		}
		expect(
			(await control(simulator, '/simulator/payouts', { gateway: 'paypal', date: '2026-12-15' })).body,
		).toMatchObject({
			rows: [{ grossPaise: 200_000 }],
		});
	});

	it('writes a courier’s COD remittance from the rows given', async () => {
		const { simulator } = await simulatorWithAdapters();
		running = simulator;
		const payout = await control(simulator, '/simulator/payouts', {
			gateway: 'cod',
			date: '2025-06-12',
			payoutReference: 'DLV-REM-1',
			rows: [
				{ orderNumber: 'ST-2504-678534', amountPaise: 180_000, chargesPaise: 4000 },
				{ orderNumber: 'ST,"Q"', amountPaise: 100 },
			],
		});
		expect(String(payout.body['csv']).split('\n')).toEqual([
			'Remittance ID,Remittance Date,Order No,COD Amount,Charges,GST',
			'DLV-REM-1,2025-06-12,ST-2504-678534,1800.00,40.00,7.20',
			'DLV-REM-1,2025-06-12,"ST,""Q""",1.00,0.00,0.00',
			'',
		]);
		expect(payout.body['netPaise']).toBe(180_000 - 4000 - 720 + 100);
	});

	it('checks what a payout is asked for', () => {
		expect(readPayoutRequest({ gateway: 'stripe' })).toContain('gateway must be');
		expect(readPayoutRequest({ gateway: 'cod' })).toContain('needs rows');
		expect(readPayoutRequest({ gateway: 'cod', rows: [{ orderNumber: '', amountPaise: 1 }] })).toContain(
			'each COD row',
		);
		expect(readPayoutRequest({ gateway: 'cod', rows: [{ orderNumber: 'A', amountPaise: 1.5 }] })).toContain(
			'each COD row',
		);
		expect(readPayoutRequest({ gateway: 'cod', rows: [{}] })).toContain('each COD row');
		expect(readPayoutRequest({ gateway: 'paypal', short: { reference: 'x' } })).toBe(
			'short must be { reference, paise }',
		);
		expect(readPayoutRequest({ gateway: 'paypal', keptBack: { paise: 1 } })).toBe(
			'keptBack must be { reference, paise }',
		);
		expect(readPayoutRequest({ gateway: 'paypal', keptBack: null })).toBe('keptBack must be { reference, paise }');
		// Half past one at night on 1 April in India is still March in UTC.
		vi.useFakeTimers({ now: Date.parse('2027-03-31T20:00:00Z'), toFake: ['Date'] });
		expect(readPayoutRequest({ gateway: 'paypal' })).toMatchObject({ date: '2027-04-01' });
		vi.useRealTimers();
		for (const at of ['2027-03-31T18:29:59.999Z', '2027-03-31T18:30:00.000Z'])
			expect(indiaTime(new Date(at)).slice(0, 16)).toBe(`${istDay(at)} ${indiaClockOf(at)}`);
	});
});

describe('the command line', () => {
	it('reads its flags, with the API’s addresses for notices and webhooks', () => {
		expect(
			settingsFromArgs([
				'--port',
				'4800',
				'--api',
				'http://localhost:4815/',
				'--state',
				's.json',
				'--latency',
				'5',
			]),
		).toEqual({
			api: 'http://localhost:4815',
			returnUrl: 'https://localhost:4815/payments/ccavenue/return',
			settings: {
				host: '127.0.0.1',
				port: 4800,
				stateFile: 's.json',
				latencyMs: 5,
				ccavenueNotifyUrl: 'http://localhost:4815/payments/ccavenue/notify',
				paypalWebhookUrl: 'http://localhost:4815/payments/paypal/webhook',
			},
		});
		expect(settingsFromArgs([])).toMatchObject({
			api: null,
			returnUrl: 'https://<API host>/payments/ccavenue/return',
			settings: { ccavenueNotifyUrl: null, port: 4734 },
		});
		expect(settingsFromArgs(['--return-url', 'https://shop.example.test/payments/ccavenue/return'])).toMatchObject({
			returnUrl: 'https://shop.example.test/payments/ccavenue/return',
		});
	});

	it('starts, prints the API settings, and stops on a signal; does nothing when only imported', async () => {
		const lines: string[] = [];
		const close = await main(['--port', '0', '--api', 'http://localhost:4815'], (line) => lines.push(line));
		expect(lines[0]).toMatch(/^Gateway simulator on http:\/\/127\.0\.0\.1:\d+/);
		expect(lines).toContain('CCAVENUE_RETURN_URL=https://localhost:4815/payments/ccavenue/return');
		expect(lines).toContain('CCAVENUE_BASE_URL=https://test.ccavenue.com');
		expect(lines.some((line) => /^NODE_OPTIONS=--import=file:.*preload\.ts\?to=/.test(line))).toBe(true);
		expect(lines.some((line) => line.includes('PAYPAL_API_BASE'))).toBe(false);
		expect(lines).toContain(
			'The API answers on http: route https://localhost:4815 to http://localhost:4815 there too (its origins).',
		);
		await close();
		const quiet: string[] = [];
		const closeQuiet = await main(['--port', '0'], (line) => quiet.push(line));
		expect(quiet).toContain('CCAVENUE_RETURN_URL=https://<API host>/payments/ccavenue/return');
		expect(quiet.some((line) => line.startsWith('The API answers on http'))).toBe(false);
		await closeQuiet();
		const secure: string[] = [];
		const closeSecure = await main(['--port', '0', '--api', 'https://localhost:4000'], (line) => secure.push(line));
		expect(secure).toContain('CCAVENUE_RETURN_URL=https://localhost:4000/payments/ccavenue/return');
		expect(secure.some((line) => line.startsWith('The API answers on http'))).toBe(false);
		await closeSecure();
		const onStop = vi.fn();
		await expect(runAsProgram(false, [], () => undefined, onStop)).resolves.toBe(false);
		await expect(runAsProgram(undefined, [], () => undefined, onStop)).resolves.toBe(false);
		expect(onStop).not.toHaveBeenCalled();
		await expect(runAsProgram(true, ['--port', '0'], () => undefined, onStop)).resolves.toBe(true);
		const stop = onStop.mock.calls[0]?.[0] as () => void;
		const signals = new EventEmitter();
		stopOnSignals(stop, signals as unknown as Pick<NodeJS.Process, 'once'>);
		signals.emit('SIGTERM');
		expect(signals.listenerCount('SIGTERM')).toBe(0);
		expect(signals.listenerCount('SIGINT')).toBe(1);
		const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
		printLine('hello');
		expect(write).toHaveBeenCalledWith('hello\n');
		write.mockRestore();
	});
});
