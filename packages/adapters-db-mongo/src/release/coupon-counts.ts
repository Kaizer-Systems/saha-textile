import { randomUUID } from 'node:crypto';

import { AuditLog } from '@saha-textile/contracts';
import type { ReleaseStep } from '@saha-textile/core-domain';
import type { ClientSession } from 'mongoose';

import { CouponModel, CouponUseModel } from '../models/index';
import { MongoAuditLogRepository } from '../repositories/governance.repository';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

/** A coupon whose stored use count is not the number of its use rows (one row per order that used it). */
export interface CouponCountDrift {
	couponId: string;
	code: string;
	stored: number;
	rows: number;
}

/** How many coupons the release's own words name; the audit rows hold every one. */
const NAMED = 20;

/**
 * Every coupon whose `usedCount` differs from its use rows, read in one transaction so both sides come from the same
 * moment. A row whose coupon is gone is left alone.
 */
export async function couponCountDrift(): Promise<CouponCountDrift[]> {
	return new MongoTransactionManager().withTransaction(async (context) => {
		const session = sessionFrom(context) as ClientSession;
		const counted = await CouponUseModel.aggregate<{ _id: string; rows: number }>([
			{ $group: { _id: '$couponId', rows: { $sum: 1 } } },
		])
			.session(session)
			.exec();
		const rows = new Map(counted.map((row) => [row._id, row.rows]));
		const coupons = await CouponModel.find({}, { code: 1, usedCount: 1 })
			.sort({ _id: 1 })
			.session(session)
			.lean<Array<{ _id: string; code: string; usedCount?: number | null }>>()
			.exec();
		return coupons
			.map((coupon) => ({
				couponId: coupon._id,
				code: coupon.code,
				stored: coupon.usedCount ?? 0,
				rows: rows.get(coupon._id) ?? 0,
			}))
			.filter((coupon) => coupon.stored !== coupon.rows);
	});
}

/**
 * The drift that holds still across `settleMs`: the release before this one still serves while the steps run, and its
 * count goes up a moment before its row is written, so a coupon caught in that moment is not "corrected".
 */
async function steadyDrift(settleMs: number, sleep: (ms: number) => Promise<void>): Promise<CouponCountDrift[]> {
	const first = await couponCountDrift();
	if (!first.length) return first;
	await sleep(settleMs);
	const again = await couponCountDrift();
	return first.filter((seen) =>
		again.some((now) => now.couponId === seen.couponId && now.stored === seen.stored && now.rows === seen.rows),
	);
}

/** "TEN 5 → 4" for each coupon, the first twenty by code. */
export function describeDrift(drift: readonly CouponCountDrift[]): string {
	const named = drift.slice(0, NAMED).map((coupon) => `${coupon.code} ${coupon.stored} → ${coupon.rows}`);
	return `${named.join(', ')}${drift.length > NAMED ? `, and ${drift.length - NAMED} more` : ''}`;
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * MC-12 (owner, 12 Dec 2026): a coupon's stored use count is set back to the number of its use rows (one per order that
 * used it) wherever the two differ, as a coupon counted twice for one order left them. Each correction is a
 * conditional write (it changes nothing if a use was counted meanwhile) in one transaction with a warning row in
 * Governance › Audit; a run that stopped leaves the rest to the next release.
 */
export function couponCountsStep(
	options: { settleMs?: number; sleep?: (ms: number) => Promise<void>; clock?: () => Date } = {},
): ReleaseStep {
	const settleMs = options.settleMs ?? 2_000;
	const sleep = options.sleep ?? pause;
	const clock = options.clock ?? (() => new Date());
	let found: CouponCountDrift[] = [];
	return {
		key: 'coupon-counts',
		label: 'Coupon use counts',
		cadence: 'every-release',
		needed: async () => {
			found = await steadyDrift(settleMs, sleep);
			return found.length
				? {
						needed: true,
						reason: `${plural(found.length, 'coupon count differs', 'coupon counts differ')} from the use rows: ${describeDrift(found)}`,
					}
				: { needed: false, reason: 'every coupon count matches its use rows' };
		},
		run: async () => {
			const audit = new MongoAuditLogRepository();
			const transactions = new MongoTransactionManager();
			const correct = (coupon: CouponCountDrift) =>
				transactions.withTransaction(async (context) => {
					const result = await CouponModel.updateOne(
						{ _id: coupon.couponId, usedCount: coupon.stored },
						{ $set: { usedCount: coupon.rows } },
						{ session: sessionFrom(context) },
					).exec();
					// Counted again meanwhile: left for the next release to read afresh.
					if (result.matchedCount === 0) return false;
					await audit.append(
						AuditLog.parse({
							id: `aud_${randomUUID()}`,
							audience: 'system',
							action: 'coupon.count_corrected',
							entityType: 'coupon',
							entityId: coupon.couponId,
							severity: 'warn',
							retentionTier: 'books',
							diffs: [{ field: 'usedCount', before: coupon.stored, after: coupon.rows }],
							metadata: { code: coupon.code, useRows: coupon.rows },
							createdAt: clock().toISOString(),
						}),
						context,
					);
					return true;
				});
			const corrected: CouponCountDrift[] = [];
			for (const coupon of found) if (await correct(coupon)) corrected.push(coupon);
			const skipped = found.length - corrected.length;
			return `corrected ${plural(corrected.length, 'coupon', 'coupons')} from the use rows${
				corrected.length ? `: ${describeDrift(corrected)}` : ''
			}${skipped ? `; ${skipped} counted again meanwhile, read afresh next release` : ''}`;
		},
		check: async () => {
			const left = await couponCountDrift();
			// A use being counted by the serving release reads as a difference for a moment: reported, never a stop.
			return {
				ok: true,
				detail: left.length
					? `${plural(left.length, 'coupon count differs', 'coupon counts differ')} still: ${describeDrift(left)}`
					: 'every coupon count matches its use rows',
			};
		},
	};
}
