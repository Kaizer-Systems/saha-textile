import { createCipheriv, createHash } from 'node:crypto';

import {
	IssuedNumberModel,
	MongoAdminOrderRepository,
	MongoOrderPaymentRepository,
	MongoPaymentRequestRepository,
	MongoRefundVoucherRepository,
	MongoTransactionManager,
	OrderModel,
	PaymentModel,
	PaymentRequestModel,
	RefundVoucherModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { CcavenuePaymentGateway, PayPalPaymentGateway } from '@saha-textile/adapters-payments';
import { Order, type OrderPayment, OrderSettings, type PaymentRequest } from '@saha-textile/contracts';
import { PaymentGatewayError, type PaymentRequestStatusReport } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import type { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { PaymentRequestSweep } from '../src/admin-orders/payment-request-sweep';
import { PaymentRequestsService } from '../src/admin-orders/payment-requests.service';
import type { GiftCardsService } from '../src/gift-cards/gift-cards.service';
import type { WalletService } from '../src/wallet/wallet.service';
import { Bank, paymentsCopy } from './payments-copy';

/**
 * A payment link and its order, on the real replica set (audit R1-04, R1-19, A-40, A-41): the real order steps, payment
 * requests, round and refund vouchers, one set for each API copy, and one gateway they all ask.
 *
 * - a request is known here before the gateway is asked: an answer that never came is looked up and settled;
 * - a link ends with its order: cancelled, or paid another way, in the same transaction, then at the gateway;
 * - money that still comes goes back once (order cancelled) or is flagged (order paid already), however many copies see it;
 * - a request that ended while the gateway was being asked keeps its end.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/payment-link-ends-with-order-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_payment_link_test';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const ORDER = 'ord_1';
const NOW = new Date('2026-12-24T06:00:00.000Z');
const after = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const STAFF = { id: 'adm_1', name: 'Ritu' };
const DUE = 5_000;

describe.skipIf(!hasMongoEnv())('a payment link and its order (replica set)', () => {
	const orders = new MongoAdminOrderRepository();
	const paid = new MongoOrderPaymentRepository();
	const requests = new MongoPaymentRequestRepository();
	const vouchers = new MongoRefundVoucherRepository();
	/** The gateway's side, one for every copy: what it made, what it stopped, what it was paid. */
	const gateway = {
		stops: true,
		made: new Map<string, string>(),
		stopped: [] as string[],
		paid: new Map<string, string>(),
		/** Runs while the gateway is being asked, before it answers. */
		meanwhile: async () => undefined as void,
		/** The gateway makes the request and its answer is lost, or it refuses it. */
		answer: null as Error | null,
		/** What a real adapter reads from its gateway's own answer, in place of `reportOf`. */
		reads: null as ((id: string) => Promise<PaymentRequestStatusReport>) | null,
	};

	const reportOf = (id: string): PaymentRequestStatusReport => ({
		gatewayRequestId: id,
		state: gateway.paid.has(id) ? 'paid' : gateway.stopped.includes(id) ? 'cancelled' : 'open',
		payments: gateway.paid.has(id)
			? [
					{
						gatewayReference: gateway.paid.get(id) as string,
						amountMinor: DUE * 100,
						currency: 'INR',
						at: NOW.toISOString(),
						method: 'UPI',
					},
				]
			: [],
		auditRecord: {},
	});

	const copy = () => {
		const bank = new Bank();
		const shop = paymentsCopy({
			bank,
			stock: { release: async () => undefined } as never,
			coupons: { keepUse: async () => undefined, releaseUse: async () => undefined } as never,
			balances: {
				wallet: null as unknown as WalletService,
				giftCards: { undoFor: async () => null } as unknown as GiftCardsService,
			},
		});
		const steps = Reflect.get(shop, 'orders') as AdminOrdersService;
		const refunds: unknown = Reflect.get(shop, 'refundVouchers');
		const port = {
			gateway: 'ccavenue',
			get stopsRequests() {
				return gateway.stops;
			},
			requestReach: () => ({ email: true, sms: false, needs: 'email' }),
			createPaymentRequest: async ({ reference }: { reference: string }) => {
				await gateway.meanwhile();
				if (gateway.answer instanceof PaymentGatewayError && gateway.answer.failure === 'rejected')
					throw gateway.answer;
				const id = `cc_${gateway.made.size + 1}`;
				gateway.made.set(id, reference);
				if (gateway.answer) throw gateway.answer;
				return { gatewayRequestId: id, url: `https://gateway.test/${id}`, auditRecord: {} };
			},
			fetchPaymentRequestStatus: async (id: string) => {
				const report = gateway.reads ? await gateway.reads(id) : reportOf(id);
				await gateway.meanwhile();
				return report;
			},
			findPaymentRequest: async ({ reference }: { reference: string }) => {
				const id = [...gateway.made].find(([, number]) => number === reference)?.[0];
				return id ? { gatewayRequestId: id, url: `https://gateway.test/${id}`, report: reportOf(id) } : null;
			},
			cancelPaymentRequest: async (id: string) => {
				if (gateway.stops) gateway.stopped.push(id);
			},
		};
		const asking = new PaymentRequestsService(
			steps,
			{
				childNumber: async (_kind: string, number: string, n: number) => `${number}/Q${n}`,
				issue: async () => `RC/26-27/${Math.random().toString(36).slice(2)}`,
			} as never,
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
			null,
			null,
			null,
			{ get: () => refunds } as never,
		);
		const round = new PaymentRequestSweep(requests, asking, {} as never);
		return { steps, asking, round, bank };
	};

	const send = (one = copy(), revision = 0) =>
		one.asking.create(ORDER, { amountINR: DUE, currency: 'INR', revision }, STAFF, NOW);
	const stored = async () => (await orders.findById(ORDER)) as Order;
	const rows = () => requests.listByOrder(ORDER);
	const refusal = async (work: Promise<unknown>) => {
		const error = await work.then(
			() => null,
			(thrown: { getResponse: () => { issues?: Array<{ code: string }> } }) => thrown,
		);
		return error?.getResponse().issues?.[0]?.code;
	};
	const statuses = async () => (await rows()).map((row: PaymentRequest) => row.status);
	const cancelOrder = async ({ steps }: ReturnType<typeof copy>) =>
		steps.changeStatus(
			ORDER,
			{
				to: 'cancelled',
				from: (await stored()).status,
				revision: (await stored()).revision,
				cancel: { reason: 'customer_asked', note: null },
			} as never,
			STAFF,
			NOW,
		);
	/** Staff record the whole amount by hand: the order is paid another way. */
	const byHand = async ({ steps }: ReturnType<typeof copy>) => {
		const payment = {
			id: 'pay_hand',
			orderId: ORDER,
			method: 'upi',
			state: 'received',
			amountINR: DUE,
			currency: 'INR',
			amount: DUE,
			reference: 'UTR1',
			gateway: null,
			paypal: null,
			expected: null,
			collector: null,
			collectedBy: null,
			receivedOn: '2026-12-24',
			receiptNumber: null,
			note: null,
			proofMediaId: null,
			recordedBy: STAFF.id,
			recordedAt: NOW.toISOString(),
		} as unknown as OrderPayment;
		await new MongoTransactionManager().withTransaction(async (context) => {
			await paid.save(payment, context);
			const order = await stored();
			await steps.settle(order, order.revision, STAFF, NOW.toISOString(), context, { kind: 'payment' });
		});
	};

	const models = [IssuedNumberModel, OrderModel, PaymentModel, PaymentRequestModel, RefundVoucherModel];

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
		for (const model of models) await model.createCollection();
		for (const model of [OrderModel, PaymentModel, PaymentRequestModel, RefundVoucherModel])
			await model.syncIndexes();
	}, 180_000);

	beforeEach(async () => {
		Object.assign(gateway, {
			stops: true,
			made: new Map(),
			stopped: [],
			paid: new Map(),
			meanwhile: async () => undefined,
			answer: null,
			reads: null,
		});
		await Promise.all(models.map((model) => model.collection.deleteMany({})));
		await orders.create(
			Order.parse({
				id: ORDER,
				orderNumber: 'ST-2612-000001',
				currency: 'INR',
				channel: 'admin',
				status: 'awaiting_payment',
				shipsFromLocationId: 'loc_1',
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
				buyer: { kind: 'person', customerId: 'cus_1', name: 'Asma', email: 'asma@example.test' },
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

	const slow = { timeout: 120_000 };

	/** PayPal's invoice, as its Invoicing v2 prints it: the day of a payment alone. */
	const payPalReads = (id: string) =>
		new PayPalPaymentGateway({
			config: {
				configured: true,
				environment: 'sandbox',
				clientId: 'unit-test-client',
				clientSecret: 'unit-test-login',
				apiBase: 'https://paypal.test',
				webhookId: null,
				brandName: 'Saha Textile',
				returnUrl: 'https://api.test/return',
				cancelUrl: 'https://api.test/cancel',
			} as never,
			fetch: (async (url: string) =>
				Response.json(
					String(url).includes('/oauth2/token')
						? { access_token: 'unit-test-session', expires_in: 900 }
						: {
								status: 'PAID',
								payments: {
									transactions: [
										{
											payment_id: 'PAY1',
											amount: { value: `${DUE}.00`, currency_code: 'INR' },
											payment_date: '2026-12-23',
											method: 'PAYPAL',
										},
									],
								},
							},
				)) as typeof fetch,
		}).fetchPaymentRequestStatus(id);
	/** CCAvenue's invoice records, as HDFC's document prints them: a time in India with no zone. */
	const ccavenueReads = (id: string) => {
		const key = 'ee2218722c8c4933764c35175455c308';
		const cipher = createCipheriv(
			'aes-128-cbc',
			createHash('md5').update(key).digest(),
			Buffer.from([...Array(16).keys()]),
		);
		const record = {
			reference_no: '313012345678',
			order_status: 'Shipped',
			order_amt: `${DUE}.00`,
			order_date_time: '2026-12-23 00:10:44.47',
		};
		const sealed = cipher.update(JSON.stringify({ invoice_List: [record] }), 'utf8', 'hex') + cipher.final('hex');
		return new CcavenuePaymentGateway({
			merchantId: '123456',
			accessCode: 'TESTACCESSCODE',
			workingKey: key,
			baseUrl: 'https://test.ccavenue.com',
			apiUrl: 'https://apitest.ccavenue.com',
			returnUrl: 'https://api.test/return',
			fetch: (async () => new Response(`status=0&enc_response=${sealed}&enc_error_code=`)) as typeof fetch,
		}).fetchPaymentRequestStatus(id.replace(/\D/g, ''));
	};

	it.each([
		['PayPal, the day alone', payPalReads, 'PAY1', '2026-12-23T06:30:00.000Z'],
		['CCAvenue, India’s time with no zone', ccavenueReads, '313012345678', '2026-12-22T18:40:44.470Z'],
	])('records a paid link from what the gateway itself writes: %s', slow, async (_gateway, reads, reference, at) => {
		const one = copy();
		const request = await send(one);
		gateway.reads = reads;
		expect((await one.asking.check(ORDER, request.id, STAFF, after(5))).recorded).toBe(true);
		expect(await rows()).toMatchObject([
			{ status: 'paid', attempts: [{ at, state: 'captured', gatewayReference: reference }] },
		]);
		expect(await paid.listByOrder(ORDER)).toMatchObject([
			{ reference, amountINR: DUE, receivedOn: '2026-12-23', state: 'received' },
		]);
		expect(await stored()).toMatchObject({ status: 'placed', balance: { paidINR: DUE, dueINR: 0 } });
		// Asked again, by another copy: nothing more is recorded.
		expect((await copy().asking.check(ORDER, request.id, STAFF, after(6))).recorded).toBe(false);
		expect(await paid.listByOrder(ORDER)).toHaveLength(1);
	});

	it('knows a request before the gateway is asked, and settles one whose answer was lost', slow, async () => {
		gateway.meanwhile = async () => {
			expect(await statuses()).toEqual(['making']);
		};
		gateway.answer = new PaymentGatewayError('unavailable', 'no answer');
		await expect(send()).rejects.toThrow('no answer');
		gateway.meanwhile = async () => undefined;
		expect(await rows()).toMatchObject([{ status: 'making', gatewayRequestId: null }]);
		// A second press doesn't send the buyer a second link while the first is being looked up.
		expect(await refusal(send())).toBe('request_being_made');
		// Two copies of the round, one of them past its lease.
		await raceAtOnce(2, () => copy().round.sweep(after(3)));
		expect(await rows()).toMatchObject([{ status: 'active', gatewayRequestId: 'cc_1', askAgainAt: null }]);
		expect((await stored()).paymentStatus).toBe('request_sent');
		expect(gateway.stopped).toEqual([]);
	});

	it(
		'gives up a request the gateway refused at once, and one it shows nothing of after ten minutes',
		slow,
		async () => {
			gateway.answer = new PaymentGatewayError('rejected', 'refused');
			await expect(send()).rejects.toThrow('refused');
			expect(await statuses()).toEqual(['failed']);
			gateway.answer = new PaymentGatewayError('unavailable', 'no answer');
			await expect(send()).rejects.toThrow('no answer');
			gateway.made.clear();
			await copy().round.sweep(after(3));
			expect(await statuses()).toEqual(['failed', 'making']);
			await copy().round.sweep(after(11));
			expect(await statuses()).toEqual(['failed', 'failed']);
		},
	);

	it('makes one link of the same press on two copies', slow, async () => {
		const results = await raceAtOnce(2, () => send());
		expect(results.filter((one) => one.ok)).toHaveLength(1);
		expect(gateway.made.size).toBe(1);
		expect(await statuses()).toEqual(['active']);
	});

	it(
		'keeps a request on an order that changed while the gateway was asked, unless it no longer owes it',
		slow,
		async () => {
			const one = copy();
			gateway.meanwhile = async () => {
				gateway.meanwhile = async () => undefined;
				const order = await stored();
				await orders.update({ ...order, deliveryNote: 'gate 2' } as Order, order.revision);
			};
			await send(one);
			expect(await statuses()).toEqual(['active']);
			await one.asking.cancel(ORDER, (await rows())[0]?.id as string, STAFF, NOW);
			gateway.meanwhile = async () => {
				gateway.meanwhile = async () => undefined;
				await cancelOrder(one);
			};
			expect(await refusal(send(one, (await stored()).revision))).toBe('more_than_due');
			expect(await statuses()).toEqual(['cancelled', 'cancelled']);
			expect(gateway.stopped).toEqual(['cc_1', 'cc_2']);
		},
	);

	it('ends the link with its order, in the same step, then at the gateway', slow, async () => {
		const one = copy();
		await send(one);
		await cancelOrder(one);
		expect((await stored()).status).toBe('cancelled');
		expect(await statuses()).toEqual(['cancelled']);
		await one.round.sweep(after(1));
		expect(gateway.stopped).toEqual(['cc_1']);
		expect(await rows()).toMatchObject([{ askAgainAt: null }]);
	});

	it('ends the link when the order is paid another way, and flags money that still comes', slow, async () => {
		gateway.stops = false;
		const one = copy();
		await send(one);
		await byHand(one);
		expect(await statuses()).toEqual(['cancelled']);
		expect((await stored()).status).toBe('placed');
		// This gateway can't stop its link, so it is asked again until the link's own end.
		await one.round.sweep(after(1));
		expect((await rows())[0]?.askAgainAt).toBe(after(31).toISOString());
		gateway.paid.set('cc_1', 'cap_1');
		await raceAtOnce(2, () => copy().round.sweep(after(31)));
		expect((await paid.listByOrder(ORDER)).map((payment) => payment.amountINR)).toEqual([DUE, DUE]);
		expect((await stored()).paymentReview).toMatchObject({ attemptId: 'ST-2612-000001/Q1', reason: 'paidTwice' });
		expect(await rows()).toMatchObject([
			{ status: 'cancelled', askAgainAt: null, attempts: [{ gatewayReference: 'cap_1' }] },
		]);
	});

	it('gives money that comes on a cancelled order back once, whichever copies see it', slow, async () => {
		gateway.stops = false;
		const [one, two] = [copy(), copy()];
		await send(one);
		await cancelOrder(one);
		gateway.paid.set('cc_1', 'cap_1');
		await raceAtOnce(2, (index) => (index ? one : two).round.sweep(after(1)));
		const [payment, ...others] = await paid.listByOrder(ORDER);
		expect(others).toEqual([]);
		expect(payment).toMatchObject({ amountINR: DUE, state: 'refunded' });
		expect(await vouchers.listForOrder(ORDER)).toMatchObject([
			{ amountINR: DUE, reason: 'paid_after_cancel', status: 'refunded', reference: 'Rcap1' },
		]);
		expect([...one.bank.refunds, ...two.bank.refunds]).toEqual(['Rcap1']);
		expect((await stored()).paymentReview ?? null).toBeNull();
		// Asked once more by a press on an old screen: nothing is recorded or given back again.
		await one.asking.check(ORDER, (await rows())[0]?.id as string, STAFF, after(2));
		expect(await paid.listByOrder(ORDER)).toHaveLength(1);
		expect(await vouchers.listForOrder(ORDER)).toHaveLength(1);
	});

	it('keeps late money and flags the order when no refund voucher can be made', slow, async () => {
		gateway.stops = false;
		const one = copy();
		await send(one);
		await cancelOrder(one);
		gateway.paid.set('cc_1', 'cap_1');
		Reflect.set(one.asking, 'modules', { get: () => ({ automatic: async () => null }) });
		await one.round.sweep(after(1));
		expect(await paid.listByOrder(ORDER)).toMatchObject([{ amountINR: DUE, state: 'received' }]);
		expect((await stored()).paymentReview).toMatchObject({ reason: 'paidAfterCancel' });
	});

	it('never brings back a request that ended while its gateway was being asked', slow, async () => {
		const one = copy();
		const { id } = await send(one);
		gateway.meanwhile = async () => {
			gateway.meanwhile = async () => undefined;
			await copy().asking.cancel(ORDER, id, STAFF, NOW);
		};
		await one.asking.check(ORDER, id, STAFF, NOW);
		expect(await statuses()).toEqual(['cancelled']);
		// The round, at the link's end, with the copy it read before the cancel.
		const next = await send(one, (await stored()).revision);
		const late = after(60 * 24 * 30);
		const read = (await requests.findById(next.id)) as PaymentRequest;
		await one.asking.cancel(ORDER, next.id, STAFF, NOW);
		await one.asking.closeAtEnd(read, late);
		expect(await statuses()).toEqual(['cancelled', 'cancelled']);
		expect((await rows()).map((row) => row.attempts)).toEqual([[], []]);
	});

	it('records a rupee link paid before its end, asked at its end', slow, async () => {
		gateway.stops = false;
		const one = copy();
		await send(one);
		gateway.paid.set('cc_1', 'cap_1');
		await one.round.sweep(after(60 * 24 * 30));
		expect(await statuses()).toEqual(['paid']);
		expect(await stored()).toMatchObject({ status: 'placed', paymentStatus: 'paid' });
	});
});
