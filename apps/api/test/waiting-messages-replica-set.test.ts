import {
	connectMongo,
	disconnectMongo,
	getMongoose,
	MessageOutboxModel,
	MongoAdminOrderRepository,
	MongoMessageOutboxRepository,
	MongoOrderPaymentRepository,
	MongoPaymentAttemptRepository,
	MongoRefundVoucherRepository,
	MongoShipmentRepository,
	MongoTransactionManager,
	OrderModel,
	WaitingMessageModel,
} from '@saha-textile/adapters-db-mongo';
import { Order, OrderHistoryEntry } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { LateOrderNotices } from '../src/admin-orders/late-order-notices';
import { OrderNoticesService } from '../src/admin-orders/order-notices.service';
import { type Asked, messagesOfACopy } from './message-copies';
import { hasMongoEnv } from './shopper-identity-stack';
import { wholeRound } from './waiting-messages-copy';

/**
 * A message that follows a change is not lost with the server that made the change, and is never sent twice, whichever
 * and however many copies look for it. Every copy here is one of its own: the real waiting list, send record and MSG91
 * sender on the replica set; what MSG91 is asked lands in `asked`.
 */
process.env.MONGODB_DB_NAME = 'saha_textile_waiting_messages_test';
vi.setConfig({ testTimeout: 240_000, hookTimeout: 180_000 });

const at = '2026-12-31T06:00:00.000Z';
const transactions = new MongoTransactionManager();
const orders = new MongoAdminOrderRepository();
let asked: Asked[] = [];
let made = 0;

/** An API copy of its own that sends the orders' messages. */
function copy(options: Parameters<typeof messagesOfACopy>[1] = {}) {
	const { notifications, waiting } = messagesOfACopy(asked, options);
	const notices = new OrderNoticesService(
		notifications,
		{ media: { shopOrigin: 'https://shop.example' } } as never,
		waiting,
		null,
		new MongoMessageOutboxRepository(),
	);
	new LateOrderNotices(
		waiting,
		notices,
		orders,
		new MongoShipmentRepository(),
		new MongoOrderPaymentRepository(),
		new MongoPaymentAttemptRepository(),
		new MongoRefundVoucherRepository(),
	).onModuleInit();
	return { notices, round: () => waiting.round(wholeRound) };
}

/** An order placed by `by`, its confirmation written down in the same step. */
async function placed(by = copy(), stop = false): Promise<Order> {
	made += 1;
	const order = Order.parse({
		id: `wm_${made}`,
		orderNumber: `ST-WM-${made}`,
		currency: 'INR',
		lines: [
			{
				lineId: 'l1',
				productId: 'p1',
				title: { en: 'Red Saree' },
				sku: 'SAR-1',
				quantity: 1,
				unitPriceINR: 1_000,
				unitPricePaid: 1_000,
				lineTotalINR: 1_000,
				lineTotalPaid: 1_000,
			},
		],
		subtotalINR: 1_000,
		subtotalPaid: 1_000,
		totalINR: 1_000,
		totalPaid: 1_000,
		status: 'placed',
		paymentStatus: 'paid',
		statusTimeline: [{ status: 'placed', at }],
		buyer: { kind: 'person', name: 'Rina Das', email: 'rina@example.test' },
		createdAt: at,
	});
	return transactions.withTransaction(async (context) => {
		const saved = await orders.create(order, null, context);
		await by.notices.wait(saved, ['order_confirmed'], {}, context);
		if (stop) throw new Error('the server stopped');
		return saved;
	});
}

const waits = () => WaitingMessageModel.countDocuments({});
/** What the order page says became of the confirmation, whichever copy is asked. */
const shown = async (order: Order) => {
	const { notices } = copy();
	const entry = OrderHistoryEntry.parse({
		at,
		by: null,
		kind: 'created',
		messages: notices.plan(order, ['order_confirmed'], false, '1'),
	});
	const [told] = await notices.withOutcomes({ id: order.id, history: [entry] });
	return told?.messages.map(({ channel, went }) => [channel, went]);
};
/** The time the stopped copy holds its messages passes. */
const holdsLapse = () =>
	WaitingMessageModel.updateMany({}, { $set: { heldUntil: new Date(Date.now() - 1_000) } }).exec();
const outcomes = async () =>
	(await MessageOutboxModel.find({}).lean<{ status: string }[]>().exec()).map(({ status }) => status);

describe.runIf(hasMongoEnv())('a message that follows a change (rs0)', () => {
	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all([MessageOutboxModel.syncIndexes(), WaitingMessageModel.syncIndexes()]);
	});
	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	});
	beforeEach(async () => {
		asked = [];
		await Promise.all([WaitingMessageModel.deleteMany({}), MessageOutboxModel.deleteMany({})]);
	});

	it('is not there when its change is undone, and names ids only when it is', async () => {
		await expect(placed(copy(), true)).rejects.toThrow('the server stopped');
		expect(await waits()).toBe(0);
		const order = await placed();
		const [row] = await WaitingMessageModel.find({}).lean().exec();
		expect(row).toMatchObject({ kind: 'order', recordId: order.id });
		expect(JSON.stringify(row)).not.toMatch(/example\.test|Rina|1,?000/);
	});

	it('is sent at once by the copy that made the change, and is off the list', async () => {
		const first = copy();
		const order = await placed(first);
		expect(await shown(order)).toEqual([['email', 'waiting']]);
		await first.notices.send(order, ['order_confirmed']);
		expect(asked.map(({ template, to }) => [template, to])).toEqual([['order_confirmed', 'rina@example.test']]);
		expect(await waits()).toBe(0);
		expect(await shown(order)).toEqual([['email', 'sent']]);
		// A delivery report that says it never arrived shows as well.
		await MessageOutboxModel.updateOne({}, { $set: { status: 'undelivered' } }).exec();
		expect(await shown(order)).toEqual([['email', 'failed']]);
	});

	it('is sent once by the copies left when that one stopped, with the same words', async () => {
		const copies = [copy(), copy(), copy(), copy()];
		for (let race = 0; race < 10; race += 1) {
			asked.length = 0;
			const order = await placed();
			// Held by the copy that made the change until its time is up.
			await Promise.all(copies.map((one) => one.round()));
			expect(asked).toEqual([]);
			await holdsLapse();
			const ends = await raceAtOnce(copies.length, (index) => copies[index]?.round());
			expect(ends.filter(({ ok }) => !ok)).toEqual([]);
			expect(asked).toHaveLength(1);
			expect(await waits()).toBe(0);
			expect(asked[0]?.variables).toMatchObject({ order_number: order.orderNumber, total: '₹1,000' });
			// The first copy, asked now, finds its message sent.
			await copy().notices.send(order, ['order_confirmed']);
			expect(asked).toHaveLength(1);
		}
	});

	it('is sent once when a slow copy is overtaken in the middle of sending', async () => {
		let answer = (_: Response) => {};
		const slow = copy({ answer: () => new Promise<Response>((resolve) => (answer = resolve)) });
		const order = await placed(slow);
		const sending = slow.notices.send(order, ['order_confirmed']);
		await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 30_000 });
		await holdsLapse();
		// Another copy takes it over, sees it on its way and leaves it on the list.
		expect(await copy().round()).toBeUndefined();
		expect([asked.length, await waits()]).toEqual([1, 1]);
		expect(await shown(order)).toEqual([['email', 'waiting']]);
		answer(Response.json({ status: 'success', data: { unique_id: 'u1' } }));
		await sending;
		expect([asked.length, await waits()]).toEqual([1, 0]);
	});

	it('is left out when it is no longer true', async () => {
		const order = await placed();
		await OrderModel.updateOne({ _id: order.id }, { $set: { status: 'cancelled' } }).exec();
		await holdsLapse();
		await copy().round();
		expect([asked, await waits(), await outcomes()]).toEqual([[], 0, []]);
		expect(await shown(order)).toEqual([['email', 'not_sent']]);
	});

	it('ends where it ends today when it is switched off or MSG91 refuses it', async () => {
		const heldBack = await placed();
		await holdsLapse();
		await copy({ off: true }).round();
		expect([asked, await waits(), await outcomes()]).toEqual([[], 0, ['suppressed_channel_disabled']]);
		expect(await shown(heldBack)).toEqual([['email', 'not_sent']]);

		const order = await placed();
		await holdsLapse();
		const refused = copy({ answer: async () => Response.json({ type: 'error', message: 'no' }, { status: 400 }) });
		await refused.round();
		expect([asked.length, await waits()]).toEqual([1, 0]);
		expect((await outcomes()).sort()).toEqual(['failed', 'suppressed_channel_disabled']);
		expect(await shown(order)).toEqual([['email', 'failed']]);
		// Never tried again by itself.
		expect(await copy().round()).toBeUndefined();
	});
});
