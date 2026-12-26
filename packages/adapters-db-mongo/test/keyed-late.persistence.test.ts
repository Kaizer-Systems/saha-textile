import type { DateLateKind } from '@saha-textile/contracts';
import type { KeyedLateFilter } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { AdminUserModel, AuditLogModel, JournalVoucherModel, KeyedLateMarkModel } from '../src/models/index';
import { MongoAuditLogRepository } from '../src/repositories/governance.repository';
import { MongoKeyedLateRepository } from '../src/repositories/keyed-late.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Accounts › Keyed late, read from the audit log's own lines on a real replica set:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/keyed-late.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('the list of late entries (integration, rs0)', () => {
	const P = runPrefix('kl');
	const [SHOP, STORE, OFFICE] = [`${P}shop`, `${P}store`, `${P}office`];
	const levels = { delivery: 2, money: 7, stock: 7, supplierBills: 30, journals: 7 };
	const repo = new MongoKeyedLateRepository();
	const audit = new MongoAuditLogRepository();
	const transactions = new MongoTransactionManager();

	/** A line of the audit log, keyed on 20 May 2031 at the hour given (a time no other test writes in). */
	const line = (
		id: string,
		hour: number,
		of: { kind?: DateLateKind; keyedLate: number; date: string; place?: string | null } & Record<string, unknown>,
	) => {
		const { kind = 'money', keyedLate, date, place = SHOP, action = 'accounts.voucher.post', ...more } = of;
		const { voucher = null, number = id, party = null, by = `${P}anil`, listed = true, ...rest } = more;
		return audit.append({
			id: `${P}${id}`,
			actorUserId: by as string,
			targetUserId: null,
			audience: 'admin',
			action: action as string,
			entityType: 'journalVoucher',
			entityId: id,
			severity: 'info',
			retentionTier: 'books',
			diffs: [],
			metadata: {
				date,
				keyedLate,
				...(kind ? { lateKind: kind } : {}),
				...(listed
					? {
							late: {
								what: 'supplierPayment',
								documentId: id,
								number,
								party,
								amountPaise: 1_000_00,
								locationId: place,
								voucherId: voucher && `${P}${voucher as string}`,
								reason: null,
							},
						}
					: {}),
				...rest,
			},
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: `2031-05-20T${String(hour).padStart(2, '0')}:00:00.000Z`,
		});
	};
	const voucher = (id: string, date: string, more: object = {}) =>
		JournalVoucherModel.collection.insertOne({
			_id: `${P}${id}`,
			number: `${P}${id}`,
			idempotencyKey: `${P}${id}`,
			date,
			supersededById: null,
			reversedById: null,
			...more,
		} as never);
	const ask = async (over: Partial<KeyedLateFilter> = {}) => {
		const { items, total, groups } = await repo.page({
			levels,
			places: { every: false, ids: [SHOP, STORE, OFFICE] },
			from: '2031-05-19T18:30:00.000Z',
			before: '2031-05-20T18:30:00.000Z',
			chip: 'all',
			search: P,
			page: 1,
			pageSize: 50,
			...over,
		});
		return { ids: items.map(({ id }) => id.slice(P.length)), items, total, groups };
	};
	const names = async (over: Partial<KeyedLateFilter> = {}) => (await ask({ search: '', ...over })).ids;

	beforeAll(async () => {
		await connectMongo();
		await AuditLogModel.init();
		await AdminUserModel.collection.insertOne({ _id: `${P}rita`, displayName: `${P}Rita Sen` } as never);
		await voucher('stands', '2031-05-01');
		await voucher('moved_books', '2031-05-04', { ownDate: '2031-04-20' });
		await voucher('reversed', '2031-05-02', { reversedById: `${P}back` });
		// Edited twice: the narration only, the day staying as it was.
		await voucher('words_1', '2031-05-03', { supersededById: `${P}words_2` });
		await voucher('words_2', '2031-05-03', { supersededById: `${P}words_3` });
		await voucher('words_3', '2031-05-03');
		await voucher('day_1', '2031-05-03', { supersededById: `${P}day_2` });
		await voucher('day_2', '2031-05-19');
		await line('stands', 1, { keyedLate: 19, date: '2031-05-01', voucher: 'stands', party: 'Bose & Co (Kolkata)' });
		await line('moved_books', 2, { keyedLate: 30, date: '2031-04-20', voucher: 'moved_books' });
		await line('reversed', 3, { keyedLate: 18, date: '2031-05-02', voucher: 'reversed' });
		await line('words', 4, { keyedLate: 17, date: '2031-05-03', voucher: 'words_1', kind: 'journals' });
		await line('day', 5, { keyedLate: 17, date: '2031-05-03', voucher: 'day_1', kind: 'journals' });
		await line('on_level', 6, { keyedLate: 7, date: '2031-05-13' });
		await line('bill_in_time', 7, { kind: 'supplierBills', keyedLate: 30, date: '2031-04-20' });
		await line('bill', 8, { kind: 'supplierBills', keyedLate: 31, date: '2031-04-19', place: STORE });
		await line('parcel', 9, {
			kind: 'delivery',
			keyedLate: 1,
			date: '2031-05-19',
			action: 'order.shipped_before_invoice',
			later: [{ number: 'INV/7', date: '2031-05-20' }],
			taxINR: 47.62,
			by: `${P}rita`,
		});
		await line('parcel_late', 10, {
			kind: 'delivery',
			keyedLate: 2,
			date: '2031-05-18',
			action: 'order.shipped_on',
		});
		await line('nowhere', 11, { keyedLate: 8, date: '2031-05-12', place: null });
		await line('elsewhere', 12, { keyedLate: 8, date: '2031-05-12', place: `${P}other` });
		await line('older_row', 13, { keyedLate: 40, date: '2031-04-10', listed: false });
	});
	afterAll(async () => {
		const mine = { _id: { $regex: `^${P}` } } as never;
		await AuditLogModel.collection.deleteMany(mine);
		await JournalVoucherModel.collection.deleteMany(mine);
		await AdminUserModel.collection.deleteMany(mine);
		await KeyedLateMarkModel.collection.deleteMany(mine);
		await disconnectMongo();
	});

	it('holds what was keyed later than its level, and a parcel that left before its invoice, the latest first', async () => {
		expect(await names()).toEqual([
			'nowhere',
			'parcel',
			'bill',
			'day',
			'words',
			'reversed',
			'moved_books',
			'stands',
		]);
		// The levels are read each time: with others, other lines are on it.
		expect(await names({ levels: { ...levels, money: 18, supplierBills: 29 } })).toEqual([
			'parcel',
			'bill',
			'bill_in_time',
			'day',
			'words',
			'moved_books',
			'stands',
		]);
	});

	it('says what became of each entry: reversed or put on another day is undone, other edits change nothing', async () => {
		const { items } = await ask({ search: '' });
		const of = new Map(items.map((item) => [item.id.slice(P.length), item]));
		expect(['stands', 'words', 'moved_books', 'nowhere'].map((id) => of.get(id)?.status)).toEqual(
			Array(4).fill('to_look_at'),
		);
		expect(['reversed', 'day'].map((id) => of.get(id)?.status)).toEqual(['undone', 'undone']);
		// The version that stands is the one a line opens.
		expect(['stands', 'words', 'day', 'nowhere'].map((id) => of.get(id)?.voucherId)).toEqual([
			`${P}stands`,
			`${P}words_3`,
			`${P}day_2`,
			null,
		]);
		// The books took it on 4 May; what posts no entry has no day in them.
		expect(['moved_books', 'stands', 'nowhere'].map((id) => of.get(id)?.bookedOn)).toEqual([
			'2031-05-04',
			'2031-05-01',
			null,
		]);
		expect(of.get('parcel')).toEqual({
			id: `${P}parcel`,
			kind: 'delivery',
			what: 'supplierPayment',
			documentId: 'parcel',
			number: 'parcel',
			voucherId: null,
			party: null,
			amountPaise: 1_000_00,
			locationId: SHOP,
			reason: null,
			keyedAt: '2031-05-20T09:00:00.000Z',
			happenedOn: '2031-05-19',
			daysLate: 1,
			byUserId: `${P}rita`,
			bookedOn: null,
			laterInvoices: [{ number: 'INV/7', date: '2031-05-20' }],
			laterTaxINR: 47.62,
			status: 'to_look_at',
			seenBy: null,
			seenAt: null,
		});
		expect([of.get('stands')?.laterInvoices, of.get('stands')?.laterTaxINR]).toEqual([[], 0]);
	});

	it('shows only the locations the person sees; a record with none to whoever sees any', async () => {
		expect(await names({ places: { every: false, ids: [STORE] } })).toEqual(['nowhere', 'bill']);
		expect(await names({ places: { every: false, ids: [] } })).toEqual([]);
		expect(await names({ places: { every: true, ids: [] } })).toContain('elsewhere');
	});

	it('is searched by number, by name and by who keyed it, letters taken as they are', async () => {
		expect((await ask({ search: 'MOVED_' })).ids).toEqual(['moved_books']);
		expect((await ask({ search: '(kolkata)' })).ids).toEqual(['stands']);
		expect((await ask({ search: `${P}rita s` })).ids).toEqual(['parcel']);
		expect((await ask({ search: '.*' })).ids).toEqual([]);
	});

	it('is narrowed by its chips and read a page at a time, the counts staying whole', async () => {
		expect(await names({ chip: 'to_look_at' })).toEqual([
			'nowhere',
			'parcel',
			'bill',
			'words',
			'moved_books',
			'stands',
		]);
		expect(await names({ chip: 'money' })).toEqual(['nowhere', 'moved_books', 'stands']);
		expect(await names({ chip: 'seen' })).toEqual([]);
		const second = await ask({ search: '', chip: 'money', page: 2, pageSize: 2 });
		expect([second.ids, second.total]).toEqual([['stands'], 3]);
		const count = (kind: string, status: string) =>
			second.groups.find((group) => group.kind === kind && group.status === status)?.count;
		expect([count('money', 'to_look_at'), count('money', 'undone'), count('delivery', 'to_look_at')]).toEqual([
			3, 1, 1,
		]);
		// By the day it was keyed, in India: the first moment of the period is in it, the first after it is not.
		const at = '2031-05-20T08:00:00.000Z';
		expect(await names({ from: at, before: '2031-05-20T09:00:00.000Z' })).toEqual(['bill']);
		const none = await ask({ from: '2031-06-01T00:00:00.000Z', before: '2031-06-02T00:00:00.000Z' });
		expect([none.ids, none.total, none.groups]).toEqual([[], 0, []]);
	});

	it('is marked seen once a line: a second press, or another person’s at once, changes nothing', async () => {
		const scope = { levels, places: { every: false, ids: [SHOP] } };
		const ids = ['stands', 'words', 'reversed', 'bill', 'on_level'].map((id) => P + id);
		const waiting = await repo.waiting({ ...scope, ids });
		// What is undone, another location's or within its level is not there to be marked.
		expect(waiting).toHaveLength(2);
		expect(waiting).toEqual(
			expect.arrayContaining([
				{ id: `${P}stands`, number: 'stands' },
				{ id: `${P}words`, number: 'words' },
			]),
		);
		const before = await repo.countWaiting(scope);
		const mark = (by: string, which = ['stands', 'words']) =>
			transactions.withTransaction((context) =>
				repo.markSeen(
					which.map((id) => P + id),
					{ by, at: '2031-05-21T05:00:00.000Z' },
					context,
				),
			);
		// Two copies of the API at once: each line gets one mark.
		const both = await Promise.all([mark('adm_ca'), mark('adm_other')]);
		expect(both.flat().sort()).toEqual([`${P}stands`, `${P}words`]);
		const by = both[0]?.length ? 'adm_ca' : 'adm_other';
		expect(await mark('adm_third')).toEqual([]);
		expect(await mark('adm_third', ['words', 'nowhere'])).toEqual([`${P}nowhere`]);
		const seen = await ask({ search: '', chip: 'seen' });
		expect(seen.ids).toEqual(['nowhere', 'words', 'stands']);
		expect(seen.items.at(-1)).toMatchObject({ status: 'seen', seenBy: by, seenAt: '2031-05-21T05:00:00.000Z' });
		expect(await repo.countWaiting(scope)).toBe(before - 3);
		expect(await repo.countWaiting({ ...scope, places: { every: false, ids: [] } })).toBe(0);
		expect((await repo.waiting(scope)).map(({ id }) => id)).not.toContain(`${P}stands`);
	});

	it('marks nothing when the step it belongs to fails', async () => {
		await expect(
			transactions.withTransaction(async (context) => {
				await repo.markSeen([`${P}moved_books`], { by: null, at: '2031-05-21T05:00:00.000Z' }, context);
				throw new Error('undone on purpose');
			}),
		).rejects.toThrow('undone on purpose');
		expect(await KeyedLateMarkModel.countDocuments({ _id: `${P}moved_books` })).toBe(0);
	});

	it('is read through the index that holds only its lines', async () => {
		const plan = JSON.stringify(
			await AuditLogModel.find({
				'metadata.late': { $exists: true },
				'metadata.lateKind': { $in: ['money'] },
				createdAt: { $gte: new Date('2031-05-20') },
			}).explain('queryPlanner'),
		);
		expect(plan).toContain('metadata.lateKind_1_createdAt_-1__id_-1');
	});
});
