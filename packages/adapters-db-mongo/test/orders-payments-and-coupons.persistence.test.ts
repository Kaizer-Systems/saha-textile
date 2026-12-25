import { type Business, Coupon, Order, PaymentRequest } from '@saha-textile/contracts';
import {
	CouponUsedUpError,
	GstinTakenError,
	OrderSettingsUnreadableError,
	StaleRevisionError,
} from '@saha-textile/core-domain';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { InsightOrderChangeModel, OrderModel, SupplierModel } from '../src/models/index';
import {
	CouponModel,
	CouponUseModel,
	LedgerEntryModel,
	PaymentModel,
	PaymentRequestModel,
} from '../src/models/orders-build.model';
import { SiteSettingModel } from '../src/models/content-block.model';
import {
	MongoAdminOrderRepository,
	MongoBusinessRepository,
	MongoCouponRepository,
	MongoLedgerRepository,
	MongoOrderPaymentRepository,
	MongoOrderSettingsRepository,
	MongoPaymentRequestRepository,
} from '../src/repositories/orders-build.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, ownDatabase, put, refuseNext, stored } from './own-database';
import { AT, orderLineRow, orderRow, paymentRow } from './row-fixtures';

/** Orders, their payments and refunds, payment links, businesses and coupons: the parts beside the older order tests. */
const LATER = '2026-12-02T06:00:00.000Z';
const WB = '19DBYPS6736R1ZZ';

describe.skipIf(!hasMongoEnv())('orders, payments, links, businesses and coupons (integration, rs0)', () => {
	ownDatabase('orders_more');
	const transactions = new MongoTransactionManager();
	const listed = async () => (await allStored(InsightOrderChangeModel)).map((row) => row.orderId).sort();
	afterEach(() => {
		vi.restoreAllMocks();
	});
	beforeAll(async () => {
		// Written inside transactions: the collection is there before the first one.
		await InsightOrderChangeModel.createCollection();
	});

	describe('orders', () => {
		const orders = new MongoAdminOrderRepository();

		it('finds the orders that keep pieces for one buyer while they wait for payment, newest first', async () => {
			const waiting = (id: string, day: number, held: boolean, over: Doc = {}) =>
				orderRow(id, {
					status: 'awaiting_payment',
					buyer: { kind: 'customer', customerId: 'cus1', name: 'Asha' },
					lines: [orderLineRow('a'), orderLineRow('b', { held })],
					createdAt: new Date(`2026-12-0${day}T06:00:00.000Z`),
					...over,
				});
			await put(
				OrderModel,
				waiting('o1', 1, true),
				waiting('o2', 3, true),
				waiting('o3', 2, false),
				waiting('o4', 4, true, { status: 'placed' }),
				waiting('o5', 5, true, { buyer: { kind: 'customer', customerId: 'cus2', name: 'Other' } }),
			);
			expect((await orders.listKeepingPieces('cus1')).map((order) => order.id)).toEqual(['o2', 'o1']);
			expect(await orders.listKeepingPieces('cus3')).toEqual([]);
		});

		it('keeps the checkout an order was made from, the salesman and the exchanges of a counter bill', async () => {
			const exchange = {
				key: 'page-1',
				at: AT,
				by: 'adm_1',
				back: [{ lineId: 'a', quantity: 1, goes: 'restock' }],
				creditNoteId: 'cn1',
				creditNoteNumber: 'CN/1',
				backINR: 1_000,
				outINR: 1_500,
				differenceINR: 500,
				saleOrderId: 'o9',
			};
			const salesman = { employeeId: 'emp1', name: 'Ravi', code: 'E7', commissionOn: true };
			const { _id, ...row } = orderRow('o1', { salesman, counterExchanges: [exchange], coupons: [] });
			const order = Order.parse({ ...row, id: _id, createdAt: AT, updatedAt: AT });
			await transactions.withTransaction((context) =>
				orders.create(order, 'idem-1', context, { checkoutKey: 'checkout-1' }),
			);
			const { _id: _two, ...second } = orderRow('o2', { coupons: [] });
			await orders.create(Order.parse({ ...second, id: 'o2', createdAt: AT, updatedAt: AT }), null);
			const read = await orders.findByCheckoutKey('checkout-1');
			expect([read?.id, read?.salesman, read?.counterExchanges]).toEqual(['o1', salesman, [exchange]]);
			expect(await orders.findByCheckoutKey('checkout-2')).toBeNull();
			const plain = await orders.findById('o2');
			expect(plain).not.toHaveProperty('salesman');
			expect(plain).not.toHaveProperty('counterExchanges');
			expect(await stored(OrderModel, 'o2')).not.toHaveProperty('checkoutKey');
			await OrderModel.updateOne({ _id: 'o1' }, { $set: { status: 'cancelled' } }).exec();
			expect(await orders.findByCheckoutKey('checkout-1')).toBeNull();
		});
	});

	describe('a payment’s refunds', () => {
		const payments = new MongoOrderPaymentRepository();
		const claimed = async (id: string) => {
			const row = await stored(PaymentModel, id);
			return [row?.state, row?.refundClaimedPaise, row?.refundedINR];
		};
		const inOne = <T>(work: (context: never) => Promise<T>) =>
			transactions.withTransaction((context) => work(context as never));

		it('claims no more than was paid, and lets a claim go down to nothing, never below', async () => {
			await put(PaymentModel, paymentRow('p1', 'o1', 1_050.55));
			expect(await inOne((context) => payments.claimRefund('p1', 100_000, context))).toBe(true);
			expect(await inOne((context) => payments.claimRefund('p1', 5_056, context))).toBe(false);
			expect(await inOne((context) => payments.claimRefund('p1', 5_055, context))).toBe(true);
			for (const nothing of [0, -5, 10.5])
				expect(await inOne((context) => payments.claimRefund('p1', nothing, context))).toBe(false);
			expect(await claimed('p1')).toEqual(['received', 105_055, undefined]);
			for (const nothing of [0, -5, 10.5])
				await inOne((context) => payments.releaseRefund('p1', nothing, context));
			expect(await claimed('p1')).toEqual(['received', 105_055, undefined]);
			await inOne((context) => payments.releaseRefund('p1', 5_055, context));
			expect(await claimed('p1')).toEqual(['received', 100_000, undefined]);
			await inOne((context) => payments.releaseRefund('p1', 200_000, context));
			expect(await claimed('p1')).toEqual(['received', 0, undefined]);
		});

		it('adds up what has gone back to the paisa, marks the payment refunded once all has, and lists the order', async () => {
			await put(PaymentModel, paymentRow('p1', 'o1', 1_050.55), paymentRow('p2', 'o2', 300));
			const first = await inOne((context) => payments.settleRefund('p1', 10, context));
			expect([first.refundedINR, first.state]).toEqual([0.1, 'received']);
			const second = await inOne((context) => payments.settleRefund('p1', 20, context));
			expect([second.refundedINR, second.state]).toEqual([0.3, 'received']);
			expect(await listed()).toEqual(['o1', 'o1']);
			const last = await inOne((context) => payments.settleRefund('p1', 999_999, context));
			expect([last.refundedINR, last.state]).toEqual([1_050.55, 'refunded']);
			expect(await stored(PaymentModel, 'p1')).not.toHaveProperty('refundedGonePaise');
			// All of a refunded payment has gone, whatever its own figure says.
			await PaymentModel.updateOne({ _id: 'p1' }, { $unset: { refundedINR: 1 } }).exec();
			const again = await inOne((context) => payments.settleRefund('p1', 100, context));
			expect([again.refundedINR, again.state]).toEqual([1_050.55, 'refunded']);
			await expect(inOne((context) => payments.settleRefund('gone', 100, context))).rejects.toThrow(
				'payment_not_found',
			);
			expect(await claimed('p2')).toEqual(['received', undefined, undefined]);
		});

		it('takes a payment back once, only while nothing of it was refunded or claimed', async () => {
			await put(
				PaymentModel,
				paymentRow('p1', 'o1', 500),
				paymentRow('p2', 'o2', 500, { refundClaimedPaise: 100 }),
				paymentRow('p3', 'o3', 500, { refundedINR: 1 }),
				paymentRow('p4', 'o4', 500, { state: 'refunded' }),
			);
			const voided = { at: LATER, by: 'adm_1', reason: 'Entered on the wrong order' } as never;
			expect(await payments.voidPayment('p1', voided, {})).toBe(true);
			expect(await payments.voidPayment('p1', voided, {})).toBe(false);
			for (const id of ['p2', 'p3', 'p4', 'gone'])
				expect(await inOne((context) => payments.voidPayment(id, voided, context))).toBe(false);
			expect(await stored(PaymentModel, 'p1')).toMatchObject({ state: 'void', voided });
			expect(await listed()).toEqual(['o1']);
		});
	});

	describe('payment links', () => {
		const requests = new MongoPaymentRequestRepository();
		beforeAll(() => PaymentRequestModel.createIndexes());
		const link = (id: string, over: Partial<PaymentRequest> = {}) =>
			PaymentRequest.parse({
				id,
				orderId: 'o1',
				number: `PL/${id}`,
				gateway: 'paypal',
				currency: 'USD',
				amount: 12,
				amountINR: 1_000,
				rateFromINR: 0.012,
				markupPercent: 0,
				gatewayRequestId: null,
				gatewayUrl: null,
				tokenHash: `hash-${id}`,
				sentTo: { email: 'asha@example.test', mobile: null },
				expiresAt: LATER,
				status: 'active',
				createdBy: 'adm_1',
				createdAt: AT,
				...over,
			});

		it('asks again about links that are no longer active here, the longest due first', async () => {
			await requests.save(link('r1', { status: 'expired', askAgainAt: '2026-12-01T05:00:00.000Z' }));
			await requests.save(link('r2', { status: 'cancelled', askAgainAt: '2026-12-01T04:00:00.000Z' }));
			await requests.save(link('r3', { status: 'active', askAgainAt: '2026-12-01T03:00:00.000Z' }));
			await requests.save(link('r4', { status: 'expired', askAgainAt: '2026-12-01T07:00:00.000Z' }));
			await requests.save(link('r5', { status: 'expired', askAgainAt: null }));
			const due = async (limit: number) =>
				(await requests.listToAskAgain(new Date(AT), limit)).map((request) => request.id);
			expect(await due(10)).toEqual(['r2', 'r1']);
			expect(await due(1)).toEqual(['r2']);
		});

		it('changes a link only from the states given, and keeps the gateway’s own id with its key', async () => {
			await requests.save(link('r1'));
			expect(await requests.change('r1', ['paid', 'expired'], { status: 'cancelled' } as never)).toBe(false);
			expect(await requests.change('gone', null, { gatewayRequestId: 'PP-1' } as never)).toBe(false);
			expect(await requests.change('r1', null, { gatewayRequestId: 'PP-1' } as never)).toBe(true);
			expect((await requests.findByGatewayRequestId('paypal', 'PP-1'))?.id).toBe('r1');
			await expect(
				transactions.withTransaction(async (context) => {
					expect(
						await requests.change(
							'r1',
							['active'],
							{ status: 'expired', gatewayRequestId: 'PP-2' } as never,
							context,
						),
					).toBe(true);
					throw new Error('the order was not saved');
				}),
			).rejects.toThrow('the order was not saved');
			expect(await requests.findById('r1')).toMatchObject({ status: 'active', gatewayRequestId: 'PP-1' });
			expect(await requests.change('r1', ['active'], { status: 'expired' } as never)).toBe(true);
			expect(await stored(PaymentRequestModel, 'r1')).toMatchObject({
				status: 'expired',
				gatewayKey: 'paypal:PP-1',
			});
		});

		it('keeps each payment the gateway reports once, and every message sent', async () => {
			await requests.save(link('r1'));
			await requests.save(link('r2'));
			const attempt = (gatewayReference: string | null, state: 'failed' | 'captured' = 'failed') => ({
				at: AT,
				state,
				method: 'card',
				reason: null,
				gatewayReference,
			});
			await requests.addAttempts('r1', [attempt('T1'), attempt('T2', 'captured'), attempt('T1')]);
			await transactions.withTransaction((context) => requests.addAttempts('r1', [attempt('T2')], context));
			// One with no reference of its own can't be told from another, so each is kept.
			await requests.addAttempts('r1', [attempt(null), attempt(null)]);
			await requests.addAttempts('r1', []);
			const send = { channel: 'email' as const, to: 'asha@example.test', at: AT, by: 'adm_1' };
			await requests.addSend('r1', send);
			await transactions.withTransaction((context) =>
				requests.addSend('r1', { ...send, channel: 'sms', to: '+91 90000 00000' }, context),
			);
			const read = await requests.findById('r1');
			expect(read?.attempts.map((each) => each.gatewayReference)).toEqual(['T1', 'T2', null, null]);
			expect(read?.sends.map((each) => each.channel)).toEqual(['email', 'sms']);
			expect(await requests.findById('r2')).toMatchObject({ attempts: [], sends: [] });
		});
	});

	describe('businesses, their accounts and the order settings', () => {
		const businesses = new MongoBusinessRepository();
		beforeAll(() => SupplierModel.createIndexes());
		const business = (id: string, over: Partial<Business> = {}): Business => ({
			id,
			legalName: `Boutique ${id}`,
			tradeName: '',
			businessType: 'other',
			kind: 'regular',
			gstin: null,
			pan: null,
			stateCode: '19',
			stateName: 'West Bengal',
			registeredAddress: { line: '4 Mill Road', city: 'Kolkata', pin: '700001' },
			abroad: null,
			addresses: [],
			contacts: [],
			roles: { supplier: true, customer: null },
			supplier: { paymentTermsDays: 15, usesItemCodes: false, taxType: 'intra_state' },
			setOff: { mode: 'never' },
			active: true,
			notes: null,
			revision: 0,
			createdAt: AT,
			updatedAt: AT,
			...over,
		});

		it('gives a business its supplier terms when all were saved, and lets one business hold a GSTIN', async () => {
			await businesses.save(business('b1', { gstin: WB }), null);
			await businesses.save(business('b2', { supplier: null, roles: { supplier: false, customer: null } }), null);
			expect(await businesses.findById('b1')).toEqual(business('b1', { gstin: WB }));
			expect((await businesses.findById('b2'))?.supplier).toBeNull();
			const refused = await businesses.save(business('b3', { gstin: WB }), null).catch((error: unknown) => error);
			expect(refused).toBeInstanceOf(GstinTakenError);
			expect((refused as GstinTakenError).gstin).toBe(WB);
			await expect(businesses.save(business('b2', { gstin: WB }), 0)).rejects.toThrow(GstinTakenError);
			await expect(businesses.save(business('b2'), 7)).rejects.toThrow(StaleRevisionError);
			expect((await allStored(SupplierModel)).map((row) => [row._id, row.gstin])).toEqual([
				['b1', WB],
				['b2', null],
			]);
		});

		it('finds the row that turned another round, on that business’s account only', async () => {
			const entry = (id: string, businessId: string, over: Doc = {}): Doc => ({
				_id: id,
				businessId,
				side: 'receivable',
				kind: 'invoice',
				amountINR: 500,
				documentType: 'invoice',
				documentId: `doc_${id}`,
				at: AT,
				by: 'adm_1',
				...over,
			});
			await put(
				LedgerEntryModel,
				entry('e1', 'b1'),
				entry('e2', 'b1', { kind: 'reversal', amountINR: -500, reversalOf: 'e1' }),
				entry('e3', 'b2', { kind: 'reversal', amountINR: -500, reversalOf: 'e4' }),
			);
			const accounts = new MongoLedgerRepository();
			expect(await accounts.findReversalOf('b1', 'e1')).toMatchObject({ id: 'e2', amountINR: -500 });
			expect(
				await transactions.withTransaction((context) => accounts.findReversalOf('b1', 'e1', context)),
			).toMatchObject({ id: 'e2' });
			expect(await accounts.findReversalOf('b1', 'e4')).toBeNull();
		});

		it('passes on a refusal of the first save of the settings that is not somebody else’s save', async () => {
			const repository = new MongoOrderSettingsRepository();
			const settings = await repository.get();
			refuseNext(SiteSettingModel, 'updateOne', 121, 'not allowed');
			await expect(repository.save(settings, 0)).rejects.toThrow('not allowed');
			expect(await allStored(SiteSettingModel)).toEqual([]);
			expect((await repository.save(settings, 0)).revision).toBe(1);
			await expect(repository.save(settings, 0)).rejects.toThrow(StaleRevisionError);
		});

		it('keeps the owner’s other settings when one saved setting cannot be read, and refuses that one when it is used', async () => {
			const repository = new MongoOrderSettingsRepository();
			const saved = { ...(await repository.get()), refundReaskAfterMinutes: 30, revision: 4 };
			const unreadable = { _id: 'orders.settings', value: { ...saved, paymentLinkDays: 'ten' } };
			await put(SiteSettingModel, unreadable);
			const settings = await repository.get();
			expect(settings.refundReaskAfterMinutes).toBe(30);
			expect(() => settings.paymentLinkDays).toThrow(OrderSettingsUnreadableError);
			expect(await repository.read()).toMatchObject({
				unreadable: ['paymentLinkDays'],
				settings: { paymentLinkDays: 7, refundReaskAfterMinutes: 30, revision: 4 },
			});
			expect(await stored(SiteSettingModel, 'orders.settings')).toMatchObject(unreadable);
			// Put right over the revision it still has; the screen's older copy is refused as stale.
			await expect(repository.save({ ...saved, paymentLinkDays: 10 }, 3)).rejects.toThrow(StaleRevisionError);
			await repository.save({ ...saved, paymentLinkDays: 10 }, 4);
			expect((await repository.get()).paymentLinkDays).toBe(10);
		});

		it.each([['four'], [null], [undefined]])('puts right a record whose revision is %s, once', async (revision) => {
			const repository = new MongoOrderSettingsRepository();
			const usual = await repository.get();
			await put(SiteSettingModel, { _id: 'orders.settings', value: { ...usual, paymentLinkDays: 0, revision } });
			const { settings } = await repository.read();
			expect(settings.revision).toBe(0);
			const saves = await Promise.allSettled([repository.save(settings, 0), repository.save(settings, 0)]);
			expect(saves.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
			expect(await repository.read()).toMatchObject({ unreadable: [], settings: { revision: 1 } });
		});

		it('puts right a saved value that is not a record of settings at all', async () => {
			const repository = new MongoOrderSettingsRepository();
			await put(SiteSettingModel, { _id: 'orders.settings', value: 'on' });
			const { settings, unreadable } = await repository.read();
			expect(unreadable).toContain('adminPaymentMethods');
			expect((await repository.save(settings, 0)).revision).toBe(1);
			expect((await repository.read()).unreadable).toEqual([]);
		});
	});

	describe('coupon uses', () => {
		const coupons = new MongoCouponRepository();
		const coupon = (id: string, over: object = {}): Doc => {
			const { id: _id, ...row } = Coupon.parse({
				id,
				code: 'DIWALI',
				title: 'Diwali',
				kind: 'percentOff',
				value: 10,
				...over,
			});
			return { ...row, _id, deletedAt: null };
		};
		const count = async () => (await stored(CouponModel, 'c1'))?.usedCount;
		const uses = async () => (await allStored(CouponUseModel)).map((row) => [row._id, row.buyerKey, row.held]);
		beforeAll(async () => {
			await CouponModel.createCollection();
			await CouponUseModel.createCollection();
		});

		it('counts a use for one order once, up to the buyer’s own limit', async () => {
			await put(CouponModel, coupon('c1', { usesPerCustomer: 2 }));
			expect(await coupons.recordUse('c1', 'asha', 'o1')).toBe(true);
			expect(await coupons.recordUse('c1', 'asha', 'o1')).toBe(false);
			expect(await coupons.recordUse('c1', 'asha', 'o2')).toBe(true);
			const refused = await coupons.recordUse('c1', 'asha', 'o3').catch((error: unknown) => error);
			expect(refused).toBeInstanceOf(CouponUsedUpError);
			expect(refused).toMatchObject({ couponId: 'c1', limit: 'buyer' });
			expect(await coupons.recordUse('c1', 'ravi', 'o4')).toBe(true);
			expect(await count()).toBe(3);
			expect(await coupons.usesBy('c1', 'asha')).toBe(2);
		});

		it('spends a held use in place when the order is placed, and counts one let go earlier again', async () => {
			await put(CouponModel, coupon('c1', { usesPerCustomer: null }));
			await coupons.recordUse('c1', 'asha', 'o1', undefined, true);
			await transactions.withTransaction((context) => coupons.recordUse('c1', 'asha', 'o2', context, true));
			await coupons.recordUse('c1', 'ravi', 'o3', undefined, true);
			await coupons.recordUse('c1', 'asha', 'o4');
			expect(await coupons.heldUses('c1', 'asha')).toEqual(['o1', 'o2']);
			await coupons.keepUse('c1', 'asha', 'o1');
			await transactions.withTransaction((context) => coupons.keepUse('c1', 'ravi', 'o3', context));
			expect(await coupons.heldUses('c1', 'asha')).toEqual(['o2']);
			expect(await count()).toBe(4);
			// The hold ran out and went back, then the payment came after all.
			expect(await coupons.releaseUse('c1', 'o2')).toBe(true);
			expect(await coupons.releaseUse('c1', 'o2')).toBe(false);
			expect(await count()).toBe(3);
			await coupons.keepUse('c1', 'asha', 'o2');
			expect(await count()).toBe(4);
			expect(await uses()).toEqual([
				['c1:o1', 'asha', false],
				['c1:o2', 'asha', false],
				['c1:o3', 'ravi', false],
				['c1:o4', 'asha', false],
			]);
			expect(await transactions.withTransaction((context) => coupons.releaseUse('c1', 'o4', context))).toBe(true);
			expect(await count()).toBe(3);
		});
	});
});
