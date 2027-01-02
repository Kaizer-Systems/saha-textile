import { randomUUID } from 'node:crypto';

import { Coupon, LedgerEntry, Order, PaymentAttempt, PaymentRequest, Shipment } from '@saha-textile/contracts';
import { StaleRevisionError } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import {
	CouponModel,
	CouponUseModel,
	LedgerEntryModel,
	OrderModel,
	PaymentAttemptModel,
	PaymentModel,
	PaymentRequestModel,
	PriceZoneModel,
	ShipmentModel,
	SupplierModel,
} from '../src/models/index';
import {
	MongoAdminOrderRepository,
	MongoBusinessRepository,
	MongoCouponRepository,
	MongoDocumentNumberingRepository,
	MongoLedgerRepository,
	MongoOrderPaymentRepository,
	MongoOrderSettingsRepository,
	MongoPaymentAttemptRepository,
	MongoPaymentRequestRepository,
	MongoPriceZoneRepository,
	MongoShipmentRepository,
} from '../src/repositories/orders-build.repository';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * The orders repositories' remaining reads and writes, against the real replica set, on this run's rows only.
 *
 *   MONGODB_DB_NAME=saha_textile_test RUN_DB_IT=1 pnpm --filter @saha-textile/adapters-db-mongo test
 */
describe.runIf(hasMongoEnv())('orders repositories: the remaining reads and writes (rs0)', () => {
	const P = runPrefix('ordx');
	const TAG = `IT${randomUUID().slice(0, 6).toUpperCase()}`;
	const now = new Date().toISOString();
	const orders = new MongoAdminOrderRepository();

	const order = (key: string, over: Record<string, unknown> = {}) =>
		Order.parse({
			id: `${P}${key}`,
			orderNumber: `${TAG}-${key}`,
			currency: 'INR',
			lines: [],
			subtotalINR: 0,
			subtotalPaid: 0,
			totalINR: 0,
			totalPaid: 0,
			channel: 'admin',
			status: 'open',
			buyer: { kind: 'person', name: `Buyer ${TAG}`, customerId: `${P}cust` },
			...over,
		});

	beforeAll(async () => {
		await connectMongo();
	});

	afterAll(async () => {
		const ours = new RegExp(`^${P}`);
		await Promise.all([
			OrderModel.deleteMany({ _id: ours }).exec(),
			PaymentModel.deleteMany({ _id: ours }).exec(),
			PaymentAttemptModel.deleteMany({ orderId: ours }).exec(),
			PaymentRequestModel.deleteMany({ _id: ours }).exec(),
			ShipmentModel.deleteMany({ _id: ours }).exec(),
			LedgerEntryModel.deleteMany({ _id: ours }).exec(),
			PriceZoneModel.deleteMany({ _id: ours }).exec(),
			CouponModel.deleteMany({ _id: ours }).exec(),
			CouponUseModel.deleteMany({ couponId: ours }).exec(),
			SupplierModel.deleteMany({ _id: ours }).exec(),
		]);
		await disconnectMongo();
	});

	it('counts orders per filter and attention reason, and finds holds that ended', async () => {
		await orders.create(order('placed', { status: 'placed' }), null);
		await orders.create(order('waiting', { status: 'awaiting_payment' }), null);
		await OrderModel.updateOne(
			{ _id: `${P}waiting` },
			{ $set: { holdUntil: '2001-01-01T00:00:00.000Z', attention: 'pendingAtBank' } },
		).exec();
		const counts = await orders.counts({ q: TAG, filter: 'all', page: 1, pageSize: 10 } as never);
		expect(counts.all).toBe(2);
		expect(counts['attention:pendingAtBank']).toBe(1);
		expect(counts.toPack).toBe(1);
		expect((await orders.listHoldsEnded(new Date(), 500)).map((row) => row.id)).toContain(`${P}waiting`);
		expect(await orders.countPlacedByCustomer(`${P}cust`)).toBe(1);
	});

	it('finds shop orders still unpaid since Pay, older rows by when they were made (owner, 2026-11-27)', async () => {
		const OLD = '2001-01-01T00:00:00.000Z';
		const shop = (key: string, over: Record<string, unknown> = {}) =>
			order(key, { channel: 'shop', status: 'awaiting_payment', ...over });
		await orders.create(shop('unpaidOld', { lastPayAt: OLD }), null);
		await orders.create(shop('unpaidRecent', { lastPayAt: now }), null);
		await orders.create(shop('legacyOld'), null);
		await orders.create(shop('legacyRecent'), null);
		await orders.create(shop('adminOld', { channel: 'admin', lastPayAt: OLD }), null);
		await orders.create(shop('placedOld', { status: 'placed', lastPayAt: OLD }), null);
		await orders.create(shop('reviewOld', { lastPayAt: OLD }), null, undefined, { attention: ['paymentReview'] });
		await OrderModel.collection.updateOne(
			{ _id: `${P}legacyOld` as never },
			{ $set: { createdAt: new Date(OLD) } },
		);
		const found = (await orders.listUnpaidShopOrders(new Date('2001-06-01T00:00:00.000Z'), 500)).map(
			(row) => row.id,
		);
		expect(found).toEqual(expect.arrayContaining([`${P}unpaidOld`, `${P}legacyOld`]));
		for (const key of ['unpaidRecent', 'legacyRecent', 'adminOld', 'placedOld', 'reviewOld'])
			expect(found).not.toContain(`${P}${key}`);
		expect((await orders.findById(`${P}unpaidOld`))?.lastPayAt).toBe(OLD);
		// The sweep pages on: only orders made after the last one it saw (review B12).
		const next = (await orders.listUnpaidShopOrders(new Date('2001-06-01T00:00:00.000Z'), 500, OLD)).map(
			(row) => row.id,
		);
		expect(next).toContain(`${P}unpaidOld`);
		expect(next).not.toContain(`${P}legacyOld`);
	});

	it('finds a shopper’s own shop orders that wait for payment, newest first', async () => {
		const mine = (key: string, over: Record<string, unknown> = {}) =>
			order(key, {
				channel: 'shop',
				status: 'awaiting_payment',
				buyer: { kind: 'person', customerId: `${P}asma`, name: 'Asma' },
				...over,
			});
		await orders.create(mine('mineFirst'), null);
		await orders.create(mine('mineSecond'), null);
		await orders.create(mine('minePlaced', { status: 'placed' }), null);
		await orders.create(mine('mineByStaff', { channel: 'admin' }), null);
		await orders.create(mine('mineInReview'), null, undefined, { attention: ['paymentReview'] });
		await OrderModel.collection.updateOne(
			{ _id: `${P}mineFirst` as never },
			{ $set: { createdAt: new Date('2001-01-01T00:00:00.000Z') } },
		);
		expect((await orders.listUnpaidOfShopper(`${P}asma`)).map((row) => row.id)).toEqual([
			`${P}mineSecond`,
			`${P}mineFirst`,
		]);
		expect(await orders.listUnpaidOfShopper(`${P}nobody`)).toEqual([]);
	});

	it('finds paid orders with a bought gift card not yet issued (brief "Gift cards", 7 Dec 2026)', async () => {
		const card = (over: Record<string, unknown> = {}) => ({
			lineId: 'line_gc',
			designId: 'gcd_1',
			occasionId: 'gco_1',
			designVersion: 1,
			designName: { en: 'Durga Puja' },
			textTone: 'light',
			amountINR: 5_000,
			currency: 'INR',
			amount: 5_000,
			delivery: 'self',
			recipientName: '',
			recipientEmail: null,
			recipientMobile: null,
			message: '',
			fromName: '',
			sendAt: null,
			cardId: null,
			issuedAt: null,
			refundedAt: null,
			...over,
		});
		await orders.create(order('gcPaid', { status: 'placed', giftCards: [card()] }), null);
		await orders.create(order('gcWaiting', { status: 'awaiting_payment', giftCards: [card()] }), null);
		await orders.create(order('gcIssued', { status: 'placed', giftCards: [card({ cardId: 'gc_1' })] }), null);
		await orders.create(order('gcRefunded', { status: 'delivered', giftCards: [card({ refundedAt: now })] }), null);
		const found = (await orders.listGiftCardsToIssue(500)).map((row) => row.id);
		expect(found).toContain(`${P}gcPaid`);
		for (const key of ['gcWaiting', 'gcIssued', 'gcRefunded']) expect(found).not.toContain(`${P}${key}`);
		expect((await orders.findById(`${P}gcPaid`))?.giftCards?.[0]?.amountINR).toBe(5_000);

		// NA-21: placed orders of gift cards alone, a page at a time; one with goods too, or already delivered, is not one.
		const listed = { q: TAG, filter: 'all', page: 1, pageSize: 10 } as never;
		const toPackBefore = (await orders.counts(listed)).toPack ?? 0;
		const goods = {
			lineId: 'l1',
			productId: 'prd_1',
			title: { en: 'Saree' },
			sku: 'S1',
			quantity: 1,
			unitPriceINR: 1_300,
			unitPricePaid: 1_300,
			lineTotalINR: 1_300,
			lineTotalPaid: 1_300,
		};
		const withGoods = { status: 'placed', giftCards: [card()], lines: [goods] };
		await orders.create(order('gcMixed', withGoods), null);
		const page = async (limit: number, after: string | null) =>
			(await orders.listGiftCardOrdersPlaced(limit, after)).map((row) => row.id);
		const placed = (await page(5_000, null)).filter((id) => id.startsWith(P));
		expect(placed).toEqual([`${P}gcIssued`, `${P}gcPaid`]);
		expect(await page(1, `${P}gcIssued`)).toEqual([`${P}gcPaid`]);
		// None of them is to pack, waits for a place, or holds money: only the one with goods.
		expect((await orders.counts(listed)).toPack).toBe(toPackBefore + 1);
		const waiting = (await orders.listWaitingForPlace(10_000)).map((row) => row.id);
		expect(waiting.filter((id) => id.startsWith(`${P}gc`))).toEqual([`${P}gcMixed`]);
		await OrderModel.updateMany(
			{ _id: { $in: [`${P}gcPaid`, `${P}gcMixed`] } },
			{ $set: { 'balance.paidINR': 5_000 } },
		).exec();
		const holding = (await orders.listHoldingCustomerMoney()).map((row) => row.id);
		expect(holding.filter((id) => id.startsWith(`${P}gc`))).toEqual([`${P}gcMixed`]);
	});

	it('lists a business’s open orders on account, with and without a due date', async () => {
		await OrderModel.collection.insertMany([
			{
				_id: `${P}acct1` as never,
				orderNumber: `${TAG}-A1`,
				status: 'placed',
				placedWith: 'onAccount',
				buyer: { kind: 'business', businessId: `${P}biz` },
				balance: { dueINR: 500 },
				onAccountDueOn: '2026-12-01',
				createdAt: new Date('2026-11-01T00:00:00Z'),
			},
			{
				_id: `${P}acct2` as never,
				orderNumber: `${TAG}-A2`,
				status: 'placed',
				placedWith: 'onAccount',
				buyer: { kind: 'business', businessId: `${P}biz` },
				balance: { dueINR: 200 },
			},
			// Not the account's: to be paid by a link, paid in full, or cancelled.
			...[
				{ placedWith: 'paymentLink' },
				{ placedWith: 'onAccount', balance: { dueINR: 0 } },
				{ placedWith: 'onAccount', status: 'cancelled' },
			].map((over, index) => ({
				_id: `${P}acct_not_${index}` as never,
				orderNumber: `${TAG}-N${index}`,
				status: 'placed',
				buyer: { kind: 'business', businessId: `${P}biz` },
				balance: { dueINR: 700 },
				...over,
			})),
		]);
		expect(await orders.listOpenOnAccount(`${P}biz`)).toEqual([
			{
				orderId: `${P}acct2`,
				orderNumber: `${TAG}-A2`,
				dueINR: 200,
				placedAt: new Date(0).toISOString(),
				dueOn: null,
			},
			{
				orderId: `${P}acct1`,
				orderNumber: `${TAG}-A1`,
				dueINR: 500,
				placedAt: '2026-11-01T00:00:00.000Z',
				dueOn: '2026-12-01',
			},
		]);
	});

	it('finds an order payment by id', async () => {
		const payments = new MongoOrderPaymentRepository();
		expect(await payments.findById(`${P}nothing`)).toBeNull();
	});

	it('saves payment attempts, finds them, lists them by order and finds those due a check', async () => {
		const attempts = new MongoPaymentAttemptRepository();
		const attempt = PaymentAttempt.parse({
			id: `${TAG}-1`,
			orderId: `${P}placed`,
			gateway: 'ccavenue',
			currency: 'INR',
			amountMinor: 10000,
			amountINR: 100,
			state: 'pending',
			nextCheckAt: '2001-01-01T00:00:00.000Z',
			createdAt: now,
			updatedAt: now,
		});
		await attempts.save(attempt);
		expect((await attempts.findById(`${TAG}-1`))?.orderId).toBe(`${P}placed`);
		expect(await attempts.findById(`${TAG}-none`)).toBeNull();
		expect((await attempts.listByOrder(`${P}placed`)).map((row) => row.id)).toEqual([`${TAG}-1`]);
		expect((await attempts.listDue(new Date(), 500)).map((row) => row.id)).toContain(`${TAG}-1`);
	});

	it('writes a gateway’s answer on an attempt field by field, and only while it may still make that move', async () => {
		const attempts = new MongoPaymentAttemptRepository();
		const id = `${TAG}-2`;
		const attempt = PaymentAttempt.parse({
			id,
			orderId: `${P}placed`,
			gateway: 'ccavenue',
			currency: 'INR',
			amountMinor: 10000,
			amountINR: 100,
			state: 'pending',
			handoff: { kind: 'redirect', url: 'https://gateway.test/pay' },
			nextCheckAt: '2001-01-01T00:00:00.000Z',
			createdAt: now,
			updatedAt: now,
		});
		await attempts.save(attempt);
		const at = '2026-11-20T06:30:00.000Z';
		const asked = { lastCheckedAt: at, updatedAt: at, nextCheckAt: null };
		const refund = { reference: 'R1', outcome: 'unknown', soldOutLineIds: ['l1'], at } as const;
		const paid = await attempts.answered(id, ['pending', 'failed'], {
			...asked,
			state: 'captured',
			gatewayReference: '313012345678',
			refund: { ...refund, soldOutLineIds: ['l1'] },
		});
		expect(paid).toEqual({
			...attempt,
			...asked,
			state: 'captured',
			gatewayReference: '313012345678',
			refund,
			checks: 1,
		});
		// An older answer: the attempt is paid by now, so nothing is written.
		expect(await attempts.answered(id, ['pending'], { ...asked, state: 'failed' })).toBeNull();
		expect(await attempts.findById(id)).toEqual(paid);
		expect(await attempts.answered(`${TAG}-none`, ['pending'], asked)).toBeNull();
		// The refund's end is a write of its own: what was counted meanwhile stays.
		await attempts.answered(id, ['captured'], asked);
		expect(await attempts.refundAnswered(id, 'accepted')).toEqual({
			...paid,
			refund: { ...refund, outcome: 'accepted' },
			checks: 2,
		});
	});

	it('finds payment requests by order, id and the gateway’s own request id', async () => {
		const requests = new MongoPaymentRequestRepository();
		await requests.save(
			PaymentRequest.parse({
				id: `${P}req`,
				orderId: `${P}placed`,
				number: `${TAG}/Q1`,
				gateway: 'ccavenue',
				currency: 'INR',
				amount: 100,
				amountINR: 100,
				rateFromINR: 1,
				markupPercent: 0,
				gatewayRequestId: `${TAG}gw`,
				gatewayUrl: null,
				tokenHash: `${P}hash`,
				sentTo: { email: null, mobile: null },
				expiresAt: '2099-01-01T00:00:00Z',
				status: 'active',
				createdBy: 'adm',
				createdAt: now,
			}),
		);
		expect((await requests.listByOrder(`${P}placed`)).map((row) => row.id)).toEqual([`${P}req`]);
		expect((await requests.findById(`${P}req`))?.number).toBe(`${TAG}/Q1`);
		expect(await requests.findById(`${P}none`)).toBeNull();
		expect((await requests.findByGatewayRequestId('ccavenue', `${TAG}gw`))?.id).toBe(`${P}req`);
		expect(await requests.findByGatewayRequestId('ccavenue', `${TAG}none`)).toBeNull();
	});

	it('saves shipments, lists them by order and names the couriers used', async () => {
		const shipments = new MongoShipmentRepository();
		await shipments.save(
			Shipment.parse({
				id: `${P}ship`,
				orderId: `${P}placed`,
				number: `${TAG}/P1`,
				lineIds: [],
				mode: 'manual',
				courierName: `${TAG} Couriers`,
				trackingNumber: 'D1234',
				shippedOn: '2026-11-20',
				createdBy: null,
				createdAt: now,
			}),
		);
		expect((await shipments.listByOrder(`${P}placed`)).map((row) => row.id)).toEqual([`${P}ship`]);
		expect(await shipments.courierNames(1000)).toContain(`${TAG} Couriers`);
	});

	it('lists businesses by role, standing and zone, and counts them per zone', async () => {
		const businesses = new MongoBusinessRepository();
		await SupplierModel.collection.insertMany([
			{
				_id: `${P}cust_biz` as never,
				legalName: `${TAG} Retail`,
				deletedAt: null,
				active: true,
				address: { line: '1 Road', city: 'Kolkata', pin: '700001' },
				roles: { supplier: false, customer: { zoneId: `${P}zone`, standing: 'blocked' } },
			},
			{
				_id: `${P}both_biz` as never,
				legalName: `${TAG} Mill`,
				deletedAt: null,
				active: true,
				address: { line: '1 Road', city: 'Kolkata', pin: '700001' },
				roles: { supplier: true, customer: { zoneId: `${P}zone`, standing: 'creditOnHold' } },
			},
		]);
		const list = (over: Record<string, unknown>) =>
			businesses.list({ q: TAG, role: 'all', page: 1, pageSize: 10, ...over } as never);
		expect((await list({ role: 'customer' })).total).toBe(2);
		expect((await list({ role: 'supplier' })).items.map((row) => row.id)).toEqual([`${P}both_biz`]);
		expect((await list({ role: 'both' })).total).toBe(1);
		const blocked = await list({ standing: 'blocked', zoneId: `${P}zone` });
		expect(blocked.items.map((row) => row.id)).toEqual([`${P}cust_biz`]);
		expect(blocked.counts).toMatchObject({ all: 1, customer: 1, blocked: 1, creditOnHold: 1 });
		expect(await businesses.countByZone(`${P}zone`)).toBe(2);
	});

	it('pages an account’s ledger with the balance brought forward, and finds an entry', async () => {
		const ledger = new MongoLedgerRepository();
		const entry = (key: string, at: string, amountINR: number) =>
			LedgerEntry.parse({
				id: `${P}${key}`,
				businessId: `${P}biz`,
				side: 'receivable',
				kind: 'orderOnAccount',
				amountINR,
				documentType: 'order',
				documentId: 'o',
				at,
				by: 'adm',
			});
		await ledger.append(entry('l_old', '2026-10-01T06:00:00.000Z', 300));
		await ledger.append(entry('l_new', '2026-11-15T06:00:00.000Z', 200));
		const page = await ledger.list(`${P}biz`, 'receivable', {
			from: '2026-11-01',
			to: '2026-11-30',
			page: 1,
			pageSize: 10,
		});
		expect(page).toMatchObject({ total: 1, openingINR: 300 });
		expect((await ledger.list(`${P}biz`, 'receivable', { page: 1, pageSize: 10 })).openingINR).toBe(0);
		expect(
			(await ledger.list(`${P}biz`, 'payable', { from: '2026-11-01', page: 1, pageSize: 10 })).openingINR,
		).toBe(0);
		expect((await ledger.findById(`${P}l_new`))?.amountINR).toBe(200);
		expect(await ledger.findById(`${P}none`)).toBeNull();
		// Entries of one moment stand by their id, and a later page opens on the balance the ones before it closed on.
		await ledger.append(entry('l_new_b', '2026-11-15T06:00:00.000Z', -50.25));
		await ledger.append(entry('l_newest', '2026-11-20T06:00:00.000Z', 80));
		const all = { page: 1, pageSize: 2 };
		const pageOf = async (range: { from?: string; page: number; pageSize: number }) => {
			const { rows, openingINR, total } = await ledger.list(`${P}biz`, 'receivable', range);
			return [rows.map((row) => row.amountINR), openingINR, total];
		};
		expect([await pageOf(all), await pageOf({ ...all, page: 2 }), await pageOf({ ...all, page: 3 })]).toEqual([
			[[300, 200], 0, 4],
			[[-50.25, 80], 500, 4],
			[[], 529.75, 4],
		]);
		expect(await pageOf({ from: '2026-11-01', page: 2, pageSize: 2 })).toEqual([[80], 449.75, 3]);
	});

	it('reads the numbering and order settings, and refuses a save over another revision', async () => {
		const numbering = new MongoDocumentNumberingRepository();
		const settings = new MongoOrderSettingsRepository();
		const current = await numbering.get();
		await expect(numbering.save(current, current.revision + 999)).rejects.toBeInstanceOf(StaleRevisionError);
		const orderSettings = await settings.get();
		await expect(settings.save(orderSettings, orderSettings.revision + 999)).rejects.toBeInstanceOf(
			StaleRevisionError,
		);
	});

	it('lists price zones', async () => {
		const zones = new MongoPriceZoneRepository();
		expect(Array.isArray(await zones.list())).toBe(true);
	});

	it('lists coupons on, off and expired, finds one by code, lists usable ones and says whether one was used', async () => {
		const coupons = new MongoCouponRepository();
		const coupon = (key: string, over: Record<string, unknown> = {}) =>
			Coupon.parse({
				id: `${P}${key}`,
				code: `${TAG}${key.toUpperCase()}`,
				title: `${TAG} ${key}`,
				kind: 'percentOff',
				value: 10,
				...over,
			});
		await coupons.save(coupon('on'), null);
		await coupons.save(coupon('off', { enabled: false }), null);
		await coupons.save(coupon('old', { validUntil: '2001-01-01T00:00:00.000Z' }), null);
		const listed = (filter: string) => coupons.list({ q: TAG, filter, page: 1, pageSize: 10 } as never, new Date());
		expect((await listed('on')).items.map((row) => row.code)).toEqual([`${TAG}ON`]);
		expect((await listed('off')).total).toBe(1);
		const expired = await listed('expired');
		expect(expired.items[0]).toMatchObject({ code: `${TAG}OLD`, expired: true });
		expect((await listed('all')).counts).toEqual({ all: 3, on: 1, off: 1, expired: 1 });
		expect((await coupons.findByCode(` ${TAG.toLowerCase()}on `))?.id).toBe(`${P}on`);
		expect(await coupons.findByCode('NO-SUCH-CODE')).toBeNull();
		expect((await coupons.listUsable('shop', new Date())).map((row) => row.id)).toContain(`${P}on`);
		// One that ends at 11:59 pm on 31 March is on, and usable, through that minute, and over at midnight in India.
		await coupons.save(coupon('year', { validUntil: '2027-03-31T18:29:00.000Z' }), null);
		const yearAt = async (iso: string) => {
			const now = new Date(iso);
			const { items } = await coupons.list(
				{ q: `${TAG}YEAR`, filter: 'on', page: 1, pageSize: 10 } as never,
				now,
			);
			const row = (await coupons.list({ q: `${TAG}YEAR`, page: 1, pageSize: 10 } as never, now)).items[0];
			const usable = (await coupons.listUsable('shop', now)).some((c) => c.id === `${P}year`);
			return { on: items.length === 1, expired: row?.expired, usable };
		};
		expect(await yearAt('2027-03-31T18:29:59.999Z')).toEqual({ on: true, expired: false, usable: true });
		expect(await yearAt('2027-03-31T18:30:00.000Z')).toEqual({ on: false, expired: true, usable: false });
		expect(await coupons.usedOnOrders(`${P}on`)).toBe(false);
		await coupons.recordUse(`${P}on`, 'buyer', `${P}placed`);
		expect(await coupons.usedOnOrders(`${P}on`)).toBe(true);
	});
});
