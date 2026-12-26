import { randomUUID } from 'node:crypto';

import {
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	MongoPaymentRequestRepository,
	PaymentRequestModel,
} from '@saha-textile/adapters-db-mongo';
import { Order, OrderSettings, PaymentRequest } from '@saha-textile/contracts';
import type { NotificationMessage } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { hashPayToken, PayLinks } from '../src/admin-orders/pay-links';
import { PaymentRequestsService } from '../src/admin-orders/payment-requests.service';

// Its own database: other test files run beside this one and empty theirs.
process.env.MONGODB_DB_NAME = 'saha_textile_it_pay_link_resend';

/**
 * A payment request written before links were worked out (a random token, its link stored in clear) and sent again
 * from two API copies at the same moment, on the replica set (audit NA-27, 24 Dec 2026): the request is given its new
 * token by one write, both messages carry the same link and the same message key (so the provider keeps one), the
 * stored request holds no link, the token that was stored stops opening the pay page and the new one opens it.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s21_pay_it -- pnpm --filter @saha-textile/api exec vitest run test/pay-link-resend-replica-set.test.ts
 */
function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const P = `paylink_${randomUUID().slice(0, 8)}_`;
const NOW = new Date('2026-12-24T06:00:00.000Z');
const actor = { id: 'adm_1', name: null };
const config = {
	media: { shopOrigin: 'https://shop.example.test/' },
	cookies: { csrfSecret: 'replica-set-test-token-key' },
	jwt: { refreshSecret: 'replica-set-test-refresh-key' },
} as ConstructorParameters<typeof PayLinks>[0];

const order = Order.parse({
	id: `${P}order`,
	orderNumber: 'ST-2612-482190',
	currency: 'INR',
	lines: [
		{
			lineId: 'l1',
			productId: 'p1',
			title: { en: 'Kanjivaram saree' },
			sku: 'SAR-1',
			quantity: 1,
			unitPriceINR: 900,
			unitPricePaid: 900,
			lineTotalINR: 900,
			lineTotalPaid: 900,
		},
	],
	subtotalINR: 900,
	subtotalPaid: 900,
	totalINR: 900,
	totalPaid: 900,
	status: 'awaiting_payment',
	buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das', email: 'ananya@example.test' },
	balance: { goodsINR: 900, couponINR: 0, shippingINR: 0, totalINR: 900, paidINR: 0, dueINR: 900, paidAheadINR: 0 },
});

/** One API copy: its own service over the shared database; only the request store is real, as the claim is its own. */
function copy(sent: NotificationMessage[]) {
	const requests = new MongoPaymentRequestRepository();
	const service = new PaymentRequestsService(
		{ get: async () => order, settle: async () => order, tell: async () => undefined } as never,
		{} as never,
		requests,
		{} as never,
		{ get: async () => OrderSettings.parse({}) } as never,
		{ get: async () => null } as never,
		new Map() as never,
		{ withTransaction: async (work: (context: undefined) => Promise<unknown>) => work(undefined) } as never,
		config as never,
		{
			isChannelEnabled: async () => true,
			send: async (message: NotificationMessage) => {
				sent.push(message);
				return { status: 'sent', providerMessageId: 'm1', outboxEntryId: 'o1' };
			},
		} as never,
	);
	return { requests, service };
}

describe.runIf(hasMongoEnv())('a request with a stored link, sent again by two copies at once (rs0)', () => {
	const stored = new MongoPaymentRequestRepository();
	const id = `${P}req`;
	const oldToken = 'a-random-token-that-was-stored-in-clear';

	beforeAll(async () => {
		await connectMongo();
		await PaymentRequestModel.syncIndexes();
		const { id: _id, ...rest } = PaymentRequest.parse({
			id,
			orderId: order.id,
			number: 'ST-2612-482190/Q1',
			gateway: 'ccavenue',
			currency: 'INR',
			amount: 900,
			amountINR: 900,
			rateFromINR: 1,
			markupPercent: 0,
			gatewayRequestId: null,
			gatewayUrl: 'https://payit.example.test/1',
			tokenHash: hashPayToken(oldToken),
			sentTo: { email: 'ananya@example.test', mobile: null },
			expiresAt: '2099-01-01T00:00:00.000Z',
			status: 'active',
			createdBy: 'adm_1',
			createdAt: '2026-12-20T06:00:00.000Z',
		});
		// As the older code wrote it: the whole link beside the hash.
		await PaymentRequestModel.collection.insertOne({
			_id,
			...rest,
			ourUrl: `https://shop.example.test/pay/${oldToken}`,
			gatewayKey: null,
		} as never);
	}, 180_000);

	afterAll(async () => {
		await PaymentRequestModel.deleteMany({ _id: new RegExp(`^${P}`) }).exec();
		await disconnectMongo();
	});

	it('gives it one new token, and both messages carry the same link under one message key', async () => {
		const links = new PayLinks(config);
		const expected = `https://shop.example.test/pay/${links.token(id)}`;
		const sent: NotificationMessage[] = [];
		const copies = [copy(sent), copy(sent)];
		// Before any send the page answers with the stored token, and staff are shown no link for it.
		expect(await copies[0]!.service.payPage(oldToken, NOW)).toMatchObject({ state: 'payable' });
		expect(copies[0]!.service.withLinks([(await stored.findById(id)) as PaymentRequest])[0]?.ourUrl).toBeNull();

		const outcomes = await raceAtOnce(2, (index) =>
			copies[index]!.service.sendMessage(order.id, id, 'email', actor, NOW),
		);
		expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true]);
		for (const outcome of outcomes) {
			if (outcome.ok) expect(outcome.value.request.ourUrl).toBe(expected);
		}
		// Both carry the one link and one message key, so the provider's own claim keeps a single message.
		expect(sent.map((message) => message.variables?.pay_url)).toEqual([expected, expected]);
		expect(new Set(sent.map((message) => message.idempotencyKey)).size).toBe(1);

		const row = (await PaymentRequestModel.collection.findOne({ _id: id } as never)) as {
			tokenHash: string;
			ourUrl: string | null;
		} | null;
		expect(row).toMatchObject({ tokenHash: hashPayToken(links.token(id)), ourUrl: null });
		// The token that sat in clear opens nothing; the new one opens the page.
		await expect(copies[1]!.service.payPage(oldToken, NOW)).rejects.toMatchObject({ status: 404 });
		expect(await copies[1]!.service.payPage(links.token(id), NOW)).toMatchObject({ state: 'payable' });

		// Sent once more, nothing is written to the token again and the link is the same.
		const again = await copies[0]!.service.sendMessage(order.id, id, 'email', actor, NOW);
		expect(again.request.ourUrl).toBe(expected);
		expect(sent.at(-1)?.variables?.pay_url).toBe(expected);
	});
});
