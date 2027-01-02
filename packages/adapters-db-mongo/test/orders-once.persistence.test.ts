import { Coupon, Order } from '@saha-textile/contracts';
import { CouponUsedUpError, runReleaseSteps, type ReleaseStepEvent } from '@saha-textile/core-domain';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { AuditLogModel, CouponModel, CouponUseModel, OrderModel } from '../src/models/index';
import { couponCountDrift, couponCountsStep } from '../src/release/coupon-counts';
import { MongoAuditLogRepository } from '../src/repositories/governance.repository';
import { MongoAdminOrderRepository, MongoCouponRepository } from '../src/repositories/orders-build.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv } from './mongo-test-env';

/**
 * MC-11 and MC-12 (owner, 12 Dec 2026) on the real replica set: the after-placing steps are claimed once per order, the
 * gift card round claims each order it issues, and a coupon's use is counted once per order with its row first. Two
 * callers race through `Promise.all`, outside any session. A database of its own, dropped at the end.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/orders-once.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_once`;

const AT = '2026-12-12T05:00:00.000Z';

describe.skipIf(!hasMongoEnv() || !ownDatabase)('once per order (integration, rs0)', () => {
	const orders = new MongoAdminOrderRepository();
	const coupons = new MongoCouponRepository();
	const tx = new MongoTransactionManager();
	const order = (id: string) =>
		Order.parse({
			id,
			orderNumber: `ST-2612-${id.slice(-6)}`,
			currency: 'INR',
			lines: [],
			subtotalINR: 0,
			subtotalPaid: 0,
			totalINR: 0,
			totalPaid: 0,
			channel: 'shop',
			status: 'placed',
			buyer: { kind: 'person', name: 'Ananya Das' },
		});
	const coupon = (id: string, totalUses: number | null) =>
		Coupon.parse({
			id,
			code: id.toUpperCase().replace(/_/g, '-'),
			title: 'Ten off',
			kind: 'percentOff',
			value: 10,
			totalUses,
		});
	const uses = (couponId: string) => CouponUseModel.countDocuments({ couponId }).exec();
	const used = async (couponId: string) =>
		(await CouponModel.findById(couponId).lean<{ usedCount?: number }>().exec())?.usedCount ?? 0;

	beforeAll(async () => {
		await connectMongo();
		await mongoose.connection.db?.dropDatabase();
		await Promise.all([OrderModel.syncIndexes(), CouponModel.syncIndexes(), CouponUseModel.syncIndexes()]);
	}, 120_000);

	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('lets one of two settlers mark an order’s after-placing steps, and no later save of the order clears it', async () => {
		await orders.create(order('ord_000001'), null);
		const marks = await Promise.all([
			orders.markPlacedEffects('ord_000001', AT),
			orders.markPlacedEffects('ord_000001', AT),
		]);
		expect(marks.sort()).toEqual([false, true]);
		const saved = (await orders.findById('ord_000001')) as Order;
		await orders.update({ ...saved, holdUntil: null }, saved.revision);
		expect(await orders.markPlacedEffects('ord_000001', AT)).toBe(false);
		expect(
			(await OrderModel.findById('ord_000001').lean<{ placedEffectsAt?: string }>().exec())?.placedEffectsAt,
		).toBe(AT);
		// Inside a transaction the mark joins it, and goes with it when it is undone.
		await orders.create(order('ord_000002'), null);
		await expect(
			tx.withTransaction(async () => {
				expect(await orders.markPlacedEffects('ord_000002', AT)).toBe(true);
				throw new Error('undone');
			}),
		).rejects.toThrow('undone');
		expect(await orders.markPlacedEffects('ord_000002', AT)).toBe(true);
		expect(await orders.markPlacedEffects('missing', AT)).toBe(false);
	});

	it('gives one of two gift card rounds an order, and the next round once the claim has ended', async () => {
		await orders.create(order('ord_000003'), null);
		const until = '2026-12-12T05:02:00.000Z';
		const claims = await Promise.all([
			orders.claimGiftCardIssue('ord_000003', until, AT),
			orders.claimGiftCardIssue('ord_000003', until, AT),
		]);
		expect(claims.sort()).toEqual([false, true]);
		expect(
			await orders.claimGiftCardIssue('ord_000003', '2026-12-12T05:03:00.000Z', '2026-12-12T05:01:00.000Z'),
		).toBe(false);
		expect(await orders.claimGiftCardIssue('ord_000003', '2026-12-12T05:04:00.000Z', until)).toBe(true);
		// Only the claim still held is given back: an older one that ran out gives back nothing.
		await orders.releaseGiftCardIssue('ord_000003', until);
		expect(await orders.claimGiftCardIssue('ord_000003', '2026-12-12T05:05:00.000Z', until)).toBe(false);
		await orders.releaseGiftCardIssue('ord_000003', '2026-12-12T05:04:00.000Z');
		expect(await orders.claimGiftCardIssue('ord_000003', '2026-12-12T05:05:00.000Z', until)).toBe(true);
	});

	it('counts a coupon once per order, with its row first, however many settlers record it at once', async () => {
		await coupons.save(coupon('cpn_race', 100), null);
		const counted = await Promise.all([
			coupons.recordUse('cpn_race', 'customer:cus_1', 'ord_race'),
			coupons.recordUse('cpn_race', 'customer:cus_1', 'ord_race'),
			coupons.recordUse('cpn_race', 'customer:cus_1', 'ord_race'),
		]);
		expect(counted.filter(Boolean)).toHaveLength(1);
		expect(await used('cpn_race')).toBe(1);
		expect(await uses('cpn_race')).toBe(1);
		// Again later, inside the caller's own transaction: nothing changes.
		expect(await tx.withTransaction((context) => coupons.recordUse('cpn_race', 'x', 'ord_race', context))).toBe(
			false,
		);
		expect(await used('cpn_race')).toBe(1);
		// Another order counts.
		expect(await coupons.recordUse('cpn_race', 'customer:cus_2', 'ord_other')).toBe(true);
		expect(await used('cpn_race')).toBe(2);
	});

	it('refuses a use past the limit and writes nothing for it', async () => {
		await coupons.save(coupon('cpn_one', 1), null);
		const outcomes = await Promise.allSettled([
			coupons.recordUse('cpn_one', 'customer:cus_1', 'ord_a'),
			coupons.recordUse('cpn_one', 'customer:cus_2', 'ord_b'),
		]);
		expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
		expect((outcomes.find((o) => o.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(
			CouponUsedUpError,
		);
		expect(await used('cpn_one')).toBe(1);
		expect(await uses('cpn_one')).toBe(1);
	});

	it('sets each drifted coupon count back to its rows, logged, and leaves alone one counted meanwhile', async () => {
		await CouponModel.deleteMany({});
		await CouponUseModel.deleteMany({});
		await coupons.save(coupon('cpn_twice', 100), null);
		await coupons.save(coupon('cpn_fine', 100), null);
		await coupons.save(coupon('cpn_moving', 100), null);
		await coupons.save(coupon('cpn_busy', 100), null);
		await coupons.recordUse('cpn_twice', 'customer:cus_1', 'ord_1');
		await coupons.recordUse('cpn_fine', 'customer:cus_1', 'ord_1');
		// Counted twice for one order before the fix, and a coupon whose count never moved for its rows.
		await CouponModel.updateOne({ _id: 'cpn_twice' }, { $inc: { usedCount: 1 } });
		await CouponModel.updateOne({ _id: 'cpn_busy' }, { $set: { usedCount: 4 } });
		await CouponUseModel.collection.insertOne({ _id: 'gone:ord_1', couponId: 'gone', orderId: 'ord_1' } as never);
		await CouponModel.updateOne({ _id: 'cpn_moving' }, { $set: { usedCount: 7 } });
		expect((await couponCountDrift()).map((d) => [d.couponId, d.stored, d.rows])).toEqual([
			['cpn_busy', 4, 0],
			['cpn_moving', 7, 0],
			['cpn_twice', 2, 1],
		]);

		const events: ReleaseStepEvent[] = [];
		const step = couponCountsStep({
			settleMs: 5,
			// The serving release counts cpn_moving's use while the step waits: a moment's difference, not drift.
			sleep: async () => {
				await CouponUseModel.collection.insertOne({
					_id: 'cpn_moving:ord_9',
					couponId: 'cpn_moving',
					orderId: 'ord_9',
				} as never);
				await CouponModel.updateOne({ _id: 'cpn_moving' }, { $set: { usedCount: 1 } });
			},
			clock: () => new Date(AT),
		});
		const needed = await step.needed();
		expect(needed).toEqual({
			needed: true,
			reason: '2 coupon counts differ from the use rows: CPN-BUSY 4 → 0, CPN-TWICE 2 → 1',
		});
		// cpn_busy is used again between the check and the correction, so its write finds a newer count.
		await CouponModel.updateOne({ _id: 'cpn_busy' }, { $set: { usedCount: 5 } });
		// A release that stops before the line leaves the count for the next one.
		vi.spyOn(MongoAuditLogRepository.prototype, 'append').mockRejectedValueOnce(new Error('the server stopped'));
		await expect(step.run()).rejects.toThrow('the server stopped');
		expect(await used('cpn_twice')).toBe(2);
		await expect(step.run()).resolves.toBe(
			'corrected 1 coupon from the use rows: CPN-TWICE 2 → 1; 1 counted again meanwhile, read afresh next release',
		);
		expect(await used('cpn_twice')).toBe(1);
		expect(await used('cpn_busy')).toBe(5);
		const rows = await AuditLogModel.find({ action: 'coupon.count_corrected' }).lean().exec();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			entityType: 'coupon',
			entityId: 'cpn_twice',
			severity: 'warn',
			actorUserId: null,
			diffs: [{ field: 'usedCount', before: 2, after: 1 }],
			metadata: { code: 'CPN-TWICE', useRows: 1 },
		});
		await expect(step.check()).resolves.toEqual({
			ok: true,
			detail: '1 coupon count differs still: CPN-BUSY 5 → 0',
		});

		// The next release corrects it, and then has nothing to do.
		const next = couponCountsStep({ settleMs: 0 });
		await runReleaseSteps([next], (event) => events.push(event));
		expect(events.map((event) => [event.phase, event.detail])).toEqual([
			['start', 'Coupon use counts'],
			['run', '1 coupon count differs from the use rows: CPN-BUSY 5 → 0'],
			['check', 'corrected 1 coupon from the use rows: CPN-BUSY 5 → 0'],
			['done', 'every coupon count matches its use rows'],
		]);
		await expect(next.needed()).resolves.toEqual({
			needed: false,
			reason: 'every coupon count matches its use rows',
		});
		// A difference that went away during the wait leaves nothing to run.
		await CouponModel.updateOne({ _id: 'cpn_fine' }, { $set: { usedCount: 9 } });
		const settling = couponCountsStep({
			sleep: async () => void (await CouponModel.updateOne({ _id: 'cpn_fine' }, { $set: { usedCount: 1 } })),
		});
		await expect(settling.needed()).resolves.toMatchObject({ needed: false });
		await expect(settling.run()).resolves.toBe('corrected 0 coupons from the use rows');
	});

	it('waits its default moment before trusting a difference, then corrects it', async () => {
		// A coupon saved before counts were kept reads as none used.
		await CouponModel.collection.insertOne({ _id: 'cpn_raw', code: 'CPN_RAW' } as never);
		await CouponModel.updateOne({ _id: 'cpn_fine' }, { $set: { usedCount: 3 } });
		const step = couponCountsStep();
		const started = Date.now();
		await expect(step.needed()).resolves.toMatchObject({ needed: true });
		expect(Date.now() - started).toBeGreaterThanOrEqual(1_900);
		await expect(step.run()).resolves.toBe('corrected 1 coupon from the use rows: CPN-FINE 3 → 1');
		expect(await couponCountDrift()).toEqual([]);
	}, 15_000);
});
