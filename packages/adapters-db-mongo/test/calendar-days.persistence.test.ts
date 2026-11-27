import { CalendarDay } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { COLLECTION_NAMES, NON_GRAPH_COLLECTIONS } from '../src/collection-names';
import { connectMongo, disconnectMongo } from '../src/connection';
import { CalendarDayModel } from '../src/models/bank.model';
import { MongoCalendarDayRepository } from '../src/repositories/payroll.repository';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Days marked on a location's calendar (brief 26 N6, N7): extra working days and closures, keyed by location and day:
 *   MONGODB_DB_NAME=saha_textile_test node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/calendar-days.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('calendar days store (integration, rs0)', () => {
	const P = runPrefix('cal_day');
	const kolkata = `${P}loc_kolkata`;
	const siliguri = `${P}loc_siliguri`;
	const repo = new MongoCalendarDayRepository();
	const dayOf = (locationId: string, day: string, over: Partial<CalendarDay> = {}) =>
		CalendarDay.parse({
			id: `${locationId}_${day}`,
			locationId,
			day,
			kind: 'closed',
			reason: 'Waterlogging',
			at: `${day}T04:00:00.000Z`,
			...over,
		});
	const extra = (locationId: string, day: string) =>
		dayOf(locationId, day, {
			kind: 'extra',
			reason: 'Diwali week',
			rules: [{ pay: { kind: 'multiple', times: 2 }, who: 'all', employeeIds: [] }],
			by: 'adm_owner',
		});
	const ids = (rows: readonly CalendarDay[]) => rows.filter((r) => r.id.startsWith(P)).map((r) => r.id);

	beforeAll(async () => {
		await connectMongo();
		await repo.save(dayOf(kolkata, '2098-11-11'), null);
		await repo.save(extra(kolkata, '2098-11-15'), null);
		await repo.save(dayOf(siliguri, '2098-11-11', { paid: false }), null);
		await repo.save(dayOf(kolkata, '2098-10-31'), null);
		await repo.save(dayOf(kolkata, '2098-12-01'), null);
	});
	afterAll(async () => {
		await CalendarDayModel.deleteMany({ _id: { $regex: `^${P}` } }).exec();
		await disconnectMongo();
	});

	it('keeps marked days in their own collection, one the schema graph has yet to catch up with', () => {
		expect(COLLECTION_NAMES.CalendarDay).toBe('attendanceCalendar');
		expect(CalendarDayModel.collection.collectionName).toBe('attendanceCalendar');
		expect(NON_GRAPH_COLLECTIONS).toContain('attendanceCalendar');
	});

	it('reads a month’s marked days by day then location, for some locations or every one, nothing either side', async () => {
		expect(ids(await repo.month('2098-11'))).toEqual([
			`${kolkata}_2098-11-11`,
			`${siliguri}_2098-11-11`,
			`${kolkata}_2098-11-15`,
		]);
		expect(ids(await repo.month('2098-11', null))).toHaveLength(3);
		expect(ids(await repo.month('2098-11', [kolkata]))).toEqual([`${kolkata}_2098-11-11`, `${kolkata}_2098-11-15`]);
		expect(await repo.month('2098-11', [])).toEqual([]);
	});

	it('reads a location’s day, its rules and who marked it, and none for a day not marked', async () => {
		expect(await repo.get(kolkata, '2098-11-15')).toEqual({ ...extra(kolkata, '2098-11-15'), version: 0 });
		expect((await repo.get(siliguri, '2098-11-11'))?.paid).toBe(false);
		expect(await repo.get(kolkata, '2098-11-12')).toBeNull();
	});

	it('marks a day once at version 0, saves only over the version read, and unmarks it', async () => {
		const day = dayOf(kolkata, '2098-11-20', { reason: 'Power cut' });
		expect((await repo.save(day, null)).version).toBe(0);
		await expect(repo.save(day, null)).rejects.toThrow('calendar_day_changed');
		const unpaid = { ...day, paid: false };
		expect(await repo.save(unpaid, 0)).toEqual({ ...unpaid, version: 1 });
		expect(await repo.get(kolkata, '2098-11-20')).toMatchObject({ paid: false, version: 1 });
		await expect(repo.save({ ...unpaid, reason: 'Too late' }, 0)).rejects.toThrow('calendar_day_changed');
		await expect(repo.save(dayOf(siliguri, '2098-11-20'), 1)).rejects.toThrow('calendar_day_changed');
		await repo.remove(kolkata, '2098-11-20');
		expect(await repo.get(kolkata, '2098-11-20')).toBeNull();
		await expect(repo.remove(kolkata, '2098-11-20')).resolves.toBeUndefined();
	});

	it('passes on a failure to mark a day that is not a second save', async () => {
		const nameless = { ...dayOf(kolkata, '2098-11-21'), id: undefined } as unknown as CalendarDay;
		const failure = await repo.save(nameless, null).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(Error);
		expect((failure as Error).message).not.toBe('calendar_day_changed');
	});
});
