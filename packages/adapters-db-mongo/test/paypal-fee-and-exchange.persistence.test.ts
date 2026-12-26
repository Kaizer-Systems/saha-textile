import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { keepPayPalFeeAndExchangeApart } from '../src/migrations/paypal-fee-and-exchange';
import { PaymentModel } from '../src/models/orders-build.model';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Release step 0075 on the replica set: every PayPal payment gets PayPal's fee and its exchange result as separate
 * figures, worked out from the capture figures the payment keeps, and a second run (or two runners at once) writes the
 * same figures and then nothing.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/paypal-fee-and-exchange.persistence.test.ts
 */
describe.runIf(hasMongoEnv())('PayPal payments keep the fee and the exchange result apart (rs0, step 0075)', () => {
	const P = runPrefix('ppfee');
	const AT = '2026-12-20T06:00:00.000Z';

	/** A stored gateway payment, as the payments collection keeps one: $60.00 taken for an order worth ₹5,040.00. */
	const payment = (key: string, over: Record<string, unknown> = {}) =>
		insertRaw(PaymentModel, {
			_id: `${P}${key}`,
			orderId: `${P}order_${key}`,
			method: 'gateway',
			state: 'received',
			amountINR: 5_040,
			currency: 'USD',
			amount: 60,
			reference: `CAP-${P}${key}`,
			gateway: { id: 'paypal', attemptId: `${P}att_${key}`, reference: `CAP-${P}${key}`, requestId: null },
			gatewayKey: `paypal:CAP-${P}${key}`,
			paypal: {
				grossAmount: 60,
				grossCurrency: 'USD',
				paypalFee: 2.46,
				netAmount: 57.54,
				receivableINR: 4_833.6,
				exchangeRate: null,
				source: 'capture',
			},
			collector: null,
			collectedBy: null,
			receivedOn: '2026-12-20',
			receiptNumber: null,
			note: null,
			proofMediaId: null,
			recordedBy: null,
			recordedAt: AT,
			...over,
		});
	const expectedOf = async (key: string) =>
		((await PaymentModel.collection.findOne({ _id: `${P}${key}` } as never)) as { expected?: unknown } | null)
			?.expected ?? null;
	/** The counts the step reports, read from its sentence. */
	const counts = (told: string) => (told.match(/\d+/g) ?? []).map(Number);

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await PaymentModel.init();
		// A payment as recorded before: one mixed "charges" figure, the order's rupees less the rupees credited.
		await payment('mixed', {
			expected: { chargesPaise: 20_640, gstPaise: 0, netPaise: 483_360, source: 'gateway' },
		});
		// PayPal credited more rupees than the order was worth: recorded with charges of nothing.
		await payment('floored', {
			paypal: {
				grossAmount: 60,
				grossCurrency: 'USD',
				paypalFee: 2.46,
				netAmount: 57.54,
				receivableINR: 5_100,
				exchangeRate: null,
				source: 'capture',
			},
			expected: { chargesPaise: 0, gstPaise: 0, netPaise: 510_000, source: 'gateway' },
		});
		// Already as the rule gives it.
		await payment('right', {
			expected: { chargesPaise: 20_665, gstPaise: 0, netPaise: 483_360, exchangePaise: 25, source: 'gateway' },
		});
		// PayPal's record gives no rupees: nothing is expected, and nothing is written.
		await payment('norupees', {
			paypal: {
				grossAmount: 60,
				grossCurrency: 'USD',
				paypalFee: 2.46,
				netAmount: 57.54,
				receivableINR: null,
				exchangeRate: null,
				source: 'capture',
			},
			expected: null,
		});
		// Another gateway's payment is never read.
		await payment('ccavenue', {
			currency: 'INR',
			amount: 5_040,
			gateway: { id: 'ccavenue', attemptId: `${P}att_cc`, reference: `CC-${P}`, requestId: null },
			gatewayKey: `ccavenue:CC-${P}`,
			paypal: null,
			expected: { chargesPaise: 10_080, gstPaise: 1_814, netPaise: 492_106, source: 'agreed' },
		});
	}, 120_000);

	afterAll(async () => {
		await PaymentModel.deleteMany({ orderId: { $regex: `^${P}` } }).exec();
		await disconnectMongo();
	}, 120_000);

	it('gives each PayPal payment its fee and exchange result, by two runners at once, and then writes nothing', async () => {
		const runs = await raceAtOnce(2, () => keepPayPalFeeAndExchangeApart());
		expect(runs.filter((run) => !run.ok)).toEqual([]);
		// ₹4,833.60 credited for $57.54: the fee $2.46 is ₹206.65 at that rate, and the rate brought ₹0.25 more.
		expect(await expectedOf('mixed')).toEqual({
			chargesPaise: 20_665,
			gstPaise: 0,
			netPaise: 483_360,
			exchangePaise: 25,
			source: 'gateway',
		});
		// ₹5,100.00 credited: the fee is ₹218.04, the exchange gain ₹278.04; nothing is hidden in a fee of nothing.
		expect(await expectedOf('floored')).toEqual({
			chargesPaise: 21_804,
			gstPaise: 0,
			netPaise: 510_000,
			exchangePaise: 27_804,
			source: 'gateway',
		});
		expect(await expectedOf('right')).toEqual({
			chargesPaise: 20_665,
			gstPaise: 0,
			netPaise: 483_360,
			exchangePaise: 25,
			source: 'gateway',
		});
		expect(await expectedOf('norupees')).toBeNull();
		expect(await expectedOf('ccavenue')).toEqual({
			chargesPaise: 10_080,
			gstPaise: 1_814,
			netPaise: 492_106,
			source: 'agreed',
		});
		// A run after: every payment of this suite is right already (other suites' rows may be counted too, so the
		// figures of this suite's own rows are what is compared).
		const before = await Promise.all(['mixed', 'floored', 'right', 'norupees'].map(expectedOf));
		const again = counts(await keepPayPalFeeAndExchangeApart());
		expect(again[0]).toBe(0);
		expect(await Promise.all(['mixed', 'floored', 'right', 'norupees'].map(expectedOf))).toEqual(before);
	});
});
