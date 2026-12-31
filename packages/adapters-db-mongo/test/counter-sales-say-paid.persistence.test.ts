import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { counterSalesSayPaid } from '../src/migrations/counter-sales-say-paid';
import { OrderModel } from '../src/models/order.model';
import { PaymentModel } from '../src/models/orders-build.model';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/** Migration 0151 on a real replica set: counter sales stored before with "paid 0", on a test database only. */
describe.runIf(hasMongoEnv())('migration 0151: a counter sale says that it is paid', () => {
	const P = runPrefix('till');
	const owed = (totalINR: number) => ({
		goodsINR: totalINR,
		couponINR: 0,
		shippingINR: 0,
		totalINR,
		paidINR: 0,
		dueINR: totalINR,
		paidAheadINR: 0,
		refundedINR: 0,
	});
	const put = async (
		id: string,
		balance: object,
		payments: Array<[number, string, number?]>,
		channel = 'counter',
	) => {
		await OrderModel.collection.insertOne({
			_id: `${P}${id}`,
			orderNumber: `${P}${id}`,
			channel,
			revision: 2,
			paymentStatus: 'paid',
			balance,
		} as never);
		for (const [at, [amountINR, state, refundedINR]] of payments.entries())
			await PaymentModel.collection.insertOne({
				_id: `${P}${id}_${at}`,
				orderId: `${P}${id}`,
				method: 'cash',
				recordedAt: '2026-12-01T05:00:00.000Z',
				amountINR,
				state,
				...(refundedINR ? { refundedINR } : {}),
			} as never);
	};
	const read = (id: string) => OrderModel.collection.findOne({ _id: `${P}${id}` as never });
	const clear = async () => {
		await OrderModel.collection.deleteMany({ _id: { $regex: `^${P}` } as never });
		await PaymentModel.collection.deleteMany({ _id: { $regex: `^${P}` } as never });
	};

	beforeAll(async () => {
		await connectMongo();
		// Another file's bills would be counted too.
		await counterSalesSayPaid();
	});
	beforeEach(clear);
	afterAll(async () => {
		await clear();
		await disconnectMongo();
	});

	it('writes what was paid from the payments, and leaves every other order and figure as it is', async () => {
		await put('cash', owed(1499), [[1499, 'received']]);
		// Paise before the whole-rupee rule: 0.1 and 0.2 come to 0.3, whatever a computer adds them up to.
		await put('split', owed(1000.3), [
			[1000, 'received'],
			[0.1, 'received'],
			[0.2, 'received'],
			[500, 'failed'],
		]);
		const others: Array<[string, object, Array<[number, string, number?]>, string?]> = [
			// A return worked the summary out again, from the payments.
			['returned', { ...owed(800), paidINR: 800, dueINR: 0 }, [[800, 'partRefunded', 300]]],
			['website', owed(700), [[700, 'received']], 'website'],
			['nothing', owed(0), []],
		];
		for (const other of others) await put(...other);
		const before = await Promise.all(others.map(([id]) => read(id)));

		expect(await counterSalesSayPaid()).toBe('2 counter sales say that they are paid now');
		expect(await read('cash')).toEqual({
			_id: `${P}cash`,
			orderNumber: `${P}cash`,
			channel: 'counter',
			revision: 2,
			paymentStatus: 'paid',
			balance: { ...owed(1499), paidINR: 1499, dueINR: 0 },
		});
		expect(await read('split')).toMatchObject({ balance: { ...owed(1000.3), paidINR: 1000.3, dueINR: 0 } });
		expect(await Promise.all(others.map(([id]) => read(id)))).toEqual(before);
		expect(await counterSalesSayPaid()).toBe('0 counter sales say that they are paid now');
	});

	it('names a sale whose payments say something else, the first fifty by number', async () => {
		await put('one', owed(100), [[100, 'received']]);
		await put('short', owed(100), [[60, 'received']]);
		await put('back', owed(100), [[100, 'partRefunded', 40]]);
		const said = await counterSalesSayPaid();
		expect(said).toBe(
			`1 counter sale says that it is paid now. Their payments don’t come to the total, or something went back; left as they are, for a person to look at: ${P}back, ${P}short`,
		);
		expect(await read('short')).toMatchObject({ balance: owed(100) });

		for (let at = 0; at < 50; at += 1) await put(`x${String(at).padStart(2, '0')}`, owed(100), []);
		const many = await counterSalesSayPaid();
		expect(many).toContain(`${P}x47, and 2 more`);
		expect(many).not.toContain(`${P}x48`);
	});
});
