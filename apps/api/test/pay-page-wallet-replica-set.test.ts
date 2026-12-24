import {
	CustomerWalletModel,
	IssuedNumberModel,
	MongoAdminOrderRepository,
	MongoOrderPaymentRepository,
	MongoPaymentRequestRepository,
	MongoTransactionManager,
	MongoWalletRepository,
	OrderModel,
	PaymentModel,
	PaymentRequestModel,
	WalletEntryModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { Order, OrderSettings, type PaymentRequest } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import type { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { PaymentRequestsService } from '../src/admin-orders/payment-requests.service';
import type { GiftCardsService } from '../src/gift-cards/gift-cards.service';
import { PayPageWalletService } from '../src/shop-checkout/pay-page-wallet.service';
import { WalletService } from '../src/wallet/wallet.service';
import { Bank, paymentsCopy } from './payments-copy';

/**
 * A payment link paid with the customer's wallet, on the real replica set: the real pay page, payment requests, order
 * steps, payments and wallet, one set for each API copy.
 *
 * - Pay pressed on two copies at once takes the wallet once, asks the gateway for the rest once, and answers both alike;
 * - with the claim out of the way (a copy that stopped for a minute) the guarded end of the link still lets one through;
 * - a wallet spent somewhere else meanwhile leaves the link as it was and no request for the rest;
 * - staff cancelling the link at the same moment: it is paid or cancelled, never both.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/pay-page-wallet-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_pay_page_wallet';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const ASMA = 'cus_asma';
const ORDER = 'ord_1';
const NUMBER = 'ST-2612-000001';
const NOW = new Date('2026-12-24T06:00:00.000Z');
const STAFF = { id: 'adm_1', name: 'Ritu' };
const DUE = 5_000;

describe.skipIf(!hasMongoEnv())('a payment link paid with the wallet (replica set)', () => {
	const orders = new MongoAdminOrderRepository();
	const paid = new MongoOrderPaymentRepository();
	const requests = new MongoPaymentRequestRepository();
	const wallets = new MongoWalletRepository();
	/** The gateway's side of the requests, shared by every copy: those it made, those it was told to stop. */
	const gateway = { made: [] as string[], stopped: [] as string[], onAsk: async () => undefined as void };

	const copy = (over: Partial<MongoPaymentRequestRepository> = {}) => {
		const wallet = new WalletService(wallets);
		const shop = paymentsCopy({
			bank: new Bank(),
			stock: {} as never,
			coupons: { keepUse: async () => undefined, releaseUse: async () => undefined } as never,
			balances: { wallet, giftCards: null as unknown as GiftCardsService },
		});
		const steps = Reflect.get(shop, 'orders') as AdminOrdersService;
		const port = {
			gateway: 'ccavenue',
			stopsRequests: true,
			requestReach: () => ({ email: true, sms: false, needs: 'email' }),
			createPaymentRequest: async ({ reference }: { reference: string }) => {
				await gateway.onAsk();
				gateway.made.push(reference);
				const id = `cc_${gateway.made.length}`;
				return { gatewayRequestId: id, url: `https://gateway.test/${id}`, auditRecord: {} };
			},
			cancelPaymentRequest: async (id: string) => void gateway.stopped.push(id),
		};
		const asking = new PaymentRequestsService(
			steps,
			{ childNumber: async (_kind: string, number: string, n: number) => `${number}/Q${n}` } as never,
			{
				convert: async (amountINR: number) => ({
					currency: 'INR',
					amount: amountINR,
					rateFromINR: 1,
					markupPercent: 0,
				}),
			} as never,
			requests,
			paid,
			{ get: async () => OrderSettings.parse({}) } as never,
			{ get: async () => null } as never,
			new Map([['ccavenue', port]]) as never,
			new MongoTransactionManager(),
			{
				media: { shopOrigin: 'https://shop.test' },
				cookies: { csrfSecret: 'unit-test-token-key' },
				jwt: { refreshSecret: 'unit-test-refresh-key' },
			} as never,
			{} as never,
		);
		const own = Object.assign(new MongoPaymentRequestRepository(), over);
		const page = new PayPageWalletService(own, new MongoTransactionManager(), steps, asking, shop, wallet);
		return { page, asking };
	};
	/** Staff's link for all that is due, and the token its address carries. */
	const link = async () => {
		const made = await copy().asking.create(ORDER, { amountINR: DUE, currency: 'INR', revision: 0 }, STAFF, NOW);
		return { id: made.id, token: (made.ourUrl as string).split('/pay/')[1] as string };
	};
	const has = (rupees: number) =>
		CustomerWalletModel.updateOne({ _id: ASMA }, { $set: { balancePaise: rupees * 100 } }).exec();
	const pay = (token: string, walletTakes: number, one = copy()) =>
		one.page.pay(token, { expected: { amount: DUE, walletTakes } }, NOW);
	const stored = async () => (await orders.findById(ORDER)) as Order;
	const statuses = async () => (await requests.listByOrder(ORDER)).map((row: PaymentRequest) => row.status);
	const codeOf = (error: unknown) =>
		(error as { getResponse: () => { issues?: Array<{ code: string }> } }).getResponse().issues?.[0]?.code;
	/** What the wallet paid on the order, in rupees; its entries and the balance always agree with it. */
	const spent = async (had: number) => {
		const shares = (await paid.listByOrder(ORDER)).map((payment) => payment.amountINR);
		const total = shares.reduce((sum, share) => sum + share, 0);
		expect(await WalletEntryModel.countDocuments({ kind: 'spent' })).toBe(shares.length);
		expect(await wallets.balance(ASMA)).toBe(had - total);
		expect((await stored()).balance).toMatchObject({ paidINR: total, dueINR: DUE - total });
		return shares;
	};

	const models = [
		CustomerWalletModel,
		IssuedNumberModel,
		OrderModel,
		PaymentModel,
		PaymentRequestModel,
		WalletEntryModel,
	];

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
		for (const model of models) await model.createCollection();
		for (const model of [OrderModel, PaymentModel, PaymentRequestModel, WalletEntryModel])
			await model.syncIndexes();
	}, 180_000);

	beforeEach(async () => {
		Object.assign(gateway, { made: [], stopped: [], onAsk: async () => undefined });
		await Promise.all(models.map((model) => model.collection.deleteMany({})));
		await CustomerWalletModel.create({ _id: ASMA, balancePaise: 0, heldPaise: 0 });
		await orders.create(
			Order.parse({
				id: ORDER,
				orderNumber: NUMBER,
				currency: 'INR',
				channel: 'admin',
				status: 'awaiting_payment',
				lines: [
					{
						lineId: 'l1',
						productId: 'prd_1',
						title: { en: 'Kantha saree' },
						sku: 'KS-1',
						quantity: 1,
						unitPriceINR: DUE,
						unitPricePaid: DUE,
						lineTotalINR: DUE,
						lineTotalPaid: DUE,
					},
				],
				subtotalINR: DUE,
				subtotalPaid: DUE,
				totalINR: DUE,
				totalPaid: DUE,
				buyer: { kind: 'person', customerId: ASMA, name: 'Asma', email: 'asma@example.test' },
				balance: {
					goodsINR: DUE,
					couponINR: 0,
					shippingINR: 0,
					totalINR: DUE,
					paidINR: 0,
					dueINR: DUE,
					paidAheadINR: 0,
				},
			}),
			null,
		);
	}, 60_000);

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it(
		'takes a wallet that covers the link once, whichever copies the presses reach',
		{ timeout: 120_000 },
		async () => {
			await has(12_000);
			const { token } = await link();
			const results = await raceAtOnce(4, () => pay(token, DUE));
			expect(results.map((one) => (one.ok ? one.value : codeOf(one.error)))).toEqual(
				Array.from({ length: 4 }, () => ({ state: 'paid' })),
			);
			expect(await spent(12_000)).toEqual([DUE]);
			expect(await statuses()).toEqual(['paid']);
			expect((await stored()).status).toBe('placed');
			expect(gateway.stopped).toEqual(['cc_1']);
			// Pressed once more later, from a page left open: the same answer.
			expect(await pay(token, DUE)).toEqual({ state: 'paid' });
			expect(await spent(12_000)).toEqual([DUE]);
		},
	);

	it(
		'takes a part once and makes one request for the rest, opened by every press',
		{ timeout: 120_000 },
		async () => {
			await has(2_000);
			const { token } = await link();
			const results = await raceAtOnce(3, () => pay(token, 2_000));
			const answer = { state: 'redirect', url: 'https://gateway.test/cc_2' };
			expect(results.map((one) => (one.ok ? one.value : codeOf(one.error)))).toEqual([answer, answer, answer]);
			expect(await spent(2_000)).toEqual([2_000]);
			expect(await statuses()).toEqual(['replaced', 'active']);
			expect((await requests.listByOrder(ORDER))[1]).toMatchObject({ number: `${NUMBER}/Q2`, amountINR: 3_000 });
			expect(gateway).toMatchObject({ made: [`${NUMBER}/Q1`, `${NUMBER}/Q2`], stopped: ['cc_1'] });
			expect(await pay(token, 2_000)).toEqual(answer);
			expect(await spent(2_000)).toEqual([2_000]);
		},
	);

	it('lets one press through when both believe the link is theirs', { timeout: 120_000 }, async () => {
		await has(4_000);
		const { token } = await link();
		// A claim that ran out while its copy still works on the link: both presses have it.
		const claimed = (): Partial<MongoPaymentRequestRepository> => ({
			claimCancel: async (id) => requests.findById(id),
		});
		const results = await raceAtOnce(2, () => pay(token, 2_000 * 2, copy(claimed())));
		expect(results.filter((one) => one.ok)).toHaveLength(1);
		// Refused at the link's guarded end, or before that, while the other press's request is still being made.
		const [refused] = results.flatMap((one) => (one.ok ? [] : [codeOf(one.error)]));
		expect(['request_not_active', 'request_being_made']).toContain(refused);
		expect(await spent(4_000)).toEqual([4_000]);
		expect((await statuses()).filter((status) => status !== 'cancelled')).toEqual(['replaced', 'active']);
		// Every other request the gateway made is stopped: the link both presses paid, and the loser's own, if it got there.
		const open = (await requests.listByOrder(ORDER)).find((row) => row.status === 'active') as PaymentRequest;
		expect([...gateway.stopped].sort()).toEqual(
			gateway.made.map((_, index) => `cc_${index + 1}`).filter((id) => id !== open.gatewayRequestId),
		);
	});

	it('leaves the link as it was when the wallet went elsewhere meanwhile', { timeout: 120_000 }, async () => {
		await has(2_000);
		const { token, id } = await link();
		const before = await stored();
		// The wallet pays something else while the gateway is asked for the rest.
		gateway.onAsk = async () => void (await has(500));
		await expect(pay(token, 2_000)).rejects.toSatisfy((error) => codeOf(error) === 'wallet_balance_changed');
		expect(await spent(500)).toEqual([]);
		expect(await stored()).toEqual(before);
		// The request for the rest is on record, ended, and stopped at the gateway.
		expect(await statuses()).toEqual(['active', 'cancelled']);
		expect(gateway.stopped).toEqual(['cc_2']);
		// The link is free again at once: the page's new figures pay it.
		gateway.onAsk = async () => undefined;
		expect(await pay(token, 500)).toEqual({ state: 'redirect', url: 'https://gateway.test/cc_3' });
		expect(await spent(500)).toEqual([500]);
		expect((await requests.findById(id))?.status).toBe('replaced');
	});

	it.each([1, 2, 3])(
		'is paid or cancelled, never both, when staff cancel it at the same moment (%s)',
		{ timeout: 120_000 },
		async () => {
			await has(12_000);
			const { token, id } = await link();
			const [press, cancel] = await raceAtOnce<unknown>(2, (index) =>
				index === 0 ? pay(token, DUE) : copy().asking.cancel(ORDER, id, STAFF, NOW),
			);
			const [status] = await statuses();
			expect(await spent(12_000)).toEqual(status === 'paid' ? [DUE] : []);
			expect([press?.ok, cancel?.ok]).toEqual(status === 'paid' ? [true, false] : [false, true]);
			expect(['paid', 'cancelled']).toContain(status);
		},
	);
});
