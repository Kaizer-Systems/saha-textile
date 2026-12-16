#!/usr/bin/env node
/**
 * After a run with two of every part (NCOPY-DESIGN §3.4), reads the database and lists every effect that happened
 * twice: what the "once per" indexes should have refused, counts that drifted from their rows, and timed jobs whose runs
 * overlapped. Read-only (aggregations only), so it can also check a staging database (§0.2).
 *
 *   MONGODB_URI=… MONGODB_DB_NAME=… node scripts/assert-no-duplicates.mjs   exits 1 when any check finds rows
 *   node scripts/assert-no-duplicates.mjs --list                              the checks, as JSON
 *
 * The checks that need the gateway simulator's or the fake mailbox's own counts (one accepted refund per refund
 * reference, one Gmail import per message) are steps of the two-copy job, not database reads; see
 * `docker/two-copies/race-specs.json`.
 */
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const twiceBy = (match, by) => [
	{ $match: match },
	{ $group: { _id: by, count: { $sum: 1 }, ids: { $push: '$_id' } } },
	{ $match: { count: { $gt: 1 } } },
];
const keyed = (field) => ({ [field]: { $type: 'string' } });

/** Each check: its words, the collection it reads, and a pipeline whose rows are the problems. */
export const CHECKS = [
	{
		name: 'gift cards: one live sold card per order line',
		collection: 'giftCards',
		pipeline: twiceBy(
			{ kind: 'sold', blocked: null, refundedAt: null, orderId: { $type: 'string' } },
			{ orderId: '$orderId', lineId: '$lineId' },
		),
	},
	{
		name: 'coupons: the use count equals the coupon’s use rows',
		collection: 'coupons',
		pipeline: [
			{ $lookup: { from: 'couponUses', localField: '_id', foreignField: 'couponId', as: 'uses' } },
			{ $project: { code: 1, usedCount: { $ifNull: ['$usedCount', 0] }, rows: { $size: '$uses' } } },
			{ $match: { $expr: { $ne: ['$usedCount', '$rows'] } } },
		],
	},
	{
		name: 'contact messages: one stored message per Gmail message',
		collection: 'contactMessages',
		pipeline: twiceBy(keyed('gmailMessageId'), '$gmailMessageId'),
	},
	{
		name: 'voucher drafts: one draft per key (a recurring entry and its day)',
		collection: 'voucherDrafts',
		pipeline: twiceBy(keyed('key'), '$key'),
	},
	{
		name: 'vouchers: one voucher per idempotency key',
		collection: 'journalVouchers',
		pipeline: twiceBy(keyed('idempotencyKey'), '$idempotencyKey'),
	},
	{
		name: 'payments: one payment per gateway reference',
		collection: 'payments',
		pipeline: twiceBy(keyed('gatewayKey'), '$gatewayKey'),
	},
	{
		name: 'messages: no two sent messages for one key',
		collection: 'messageOutbox',
		pipeline: twiceBy({ ...keyed('idempotencyKey'), status: 'sent' }, '$idempotencyKey'),
	},
	{
		name: 'timed jobs: no two runs of one job overlap',
		collection: 'jobRuns',
		pipeline: [
			{
				$setWindowFields: {
					partitionBy: '$job',
					sortBy: { startedAt: 1 },
					output: { endedBefore: { $max: '$finishedAt', window: { documents: ['unbounded', -1] } } },
				},
			},
			{ $match: { $expr: { $lt: ['$startedAt', '$endedBefore'] } } },
			{ $project: { job: 1, holder: 1, startedAt: 1, endedBefore: 1 } },
		],
	},
];

/** Runs every check on `db` (a MongoDB driver `Db`): the problems of each, by check. */
export async function findDuplicates(db, checks = CHECKS) {
	const found = [];
	for (const check of checks) {
		const rows = await db.collection(check.collection).aggregate(check.pipeline).toArray();
		found.push({ name: check.name, rows });
	}
	return found;
}

/** Opens the database through the Mongo adapter's mongoose, the way the e2e stack does. */
export async function connect(uri, dbName, timeoutMs = 10_000) {
	const mongoose = createRequire(join(ROOT, 'packages/adapters-db-mongo/package.json'))('mongoose');
	const connection = await mongoose
		.createConnection(uri, { dbName, serverSelectionTimeoutMS: timeoutMs })
		.asPromise();
	return { db: connection.db, close: () => connection.close() };
}

export async function main(argv, env = process.env, out = console, open = connect) {
	if (argv.includes('--list')) {
		out.log(JSON.stringify(CHECKS, null, '\t'));
		return 0;
	}
	if (!env.MONGODB_URI || !env.MONGODB_DB_NAME) {
		out.error('assert-no-duplicates: set MONGODB_URI and MONGODB_DB_NAME to the database the run used.');
		return 2;
	}
	const { db, close } = await open(env.MONGODB_URI, env.MONGODB_DB_NAME);
	try {
		const found = await findDuplicates(db);
		const failed = found.filter((check) => check.rows.length);
		for (const check of found) out.log(`  ${check.rows.length ? 'FAIL' : 'ok  '} ${check.name}`);
		for (const check of failed) out.error(`${check.name}:\n${JSON.stringify(check.rows, null, '\t')}`);
		out.log(
			failed.length
				? `assert-no-duplicates: ${failed.length} of ${found.length} checks found something done twice`
				: `assert-no-duplicates: OK (${found.length} checks)`,
		);
		return failed.length ? 1 : 0;
	} finally {
		await close();
	}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = await main(process.argv.slice(2));
}
