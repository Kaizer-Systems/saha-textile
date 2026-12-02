import { PenaltyMonth } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { COLLECTION_NAMES } from '../src/collection-names';
import { connectMongo, disconnectMongo } from '../src/connection';
import { PenaltyMonthModel } from '../src/models/bank.model';
import { MongoPenaltyMonthRepository } from '../src/repositories/payroll.repository';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Penalty months (brief 26 PN3): one person's month of corrections and what the lock took, saved over the version read:
 *   MONGODB_DB_NAME=saha_textile_test node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/penalty-months.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('penalty months store (integration, rs0)', () => {
	const P = runPrefix('pen_month');
	const priya = `${P}emp_priya`;
	const rahul = `${P}emp_rahul`;
	const kolkata = `${P}loc_kolkata`;
	const siliguri = `${P}loc_siliguri`;
	const repo = new MongoPenaltyMonthRepository();
	const correction = (id: string, status: 'applied' | 'waiting' | 'turned_down') => ({
		id,
		change: { kind: 'cancel' as const, penaltyId: 'pen_1', reason: 'Bus strike that day' },
		askedBy: 'adm_manager',
		askedAt: '2098-02-27T06:00:00.000Z',
		status,
		decidedBy: null,
		decidedAt: null,
	});
	const monthOf = (employeeId: string, month: string, over: Partial<PenaltyMonth> = {}) =>
		PenaltyMonth.parse({ id: `${employeeId}_${month}`, employeeId, month, locationId: kolkata, ...over });
	const ids = (rows: readonly PenaltyMonth[]) => rows.filter((r) => r.id.startsWith(P)).map((r) => r.id);

	beforeAll(async () => {
		await connectMongo();
		await repo.save(monthOf(priya, '2098-01'), null);
		await repo.save(monthOf(priya, '2098-02', { corrections: [correction('c1', 'waiting')] }), null);
		await repo.save(monthOf(priya, '2098-04'), null);
		await repo.save(
			monthOf(rahul, '2098-02', {
				locationId: siliguri,
				corrections: [correction('c2', 'applied'), correction('c3', 'waiting')],
			}),
			null,
		);
		await repo.save(
			monthOf(rahul, '2098-03', { locationId: siliguri, corrections: [correction('c4', 'turned_down')] }),
			null,
		);
	});
	afterAll(async () => {
		await PenaltyMonthModel.deleteMany({ _id: { $regex: `^${P}` } }).exec();
		await disconnectMongo();
	});

	it('keeps penalty months in their own collection', () => {
		expect(COLLECTION_NAMES.PenaltyMonth).toBe('attendancePenalties');
		expect(PenaltyMonthModel.collection.collectionName).toBe('attendancePenalties');
	});

	it('reads a person’s month by person and month, and none for a month not kept', async () => {
		expect(await repo.get(priya, '2098-03')).toBeNull();
		expect(await repo.get(priya, '2098-01')).toEqual(monthOf(priya, '2098-01'));
		expect((await repo.get(priya, '2098-02'))?.corrections.map((c) => [c.id, c.status, c.decidedBy])).toEqual([
			['c1', 'waiting', null],
		]);
	});

	it('reads a month for some people or for everyone, by person', async () => {
		expect(ids(await repo.month('2098-02', [priya, rahul]))).toEqual([`${priya}_2098-02`, `${rahul}_2098-02`]);
		expect(ids(await repo.month('2098-02', [rahul]))).toEqual([`${rahul}_2098-02`]);
		expect(ids(await repo.month('2098-02'))).toEqual([`${priya}_2098-02`, `${rahul}_2098-02`]);
		expect(await repo.month('2098-02', [])).toEqual([]);
	});

	it('lists the months with a correction waiting, at some stores or at every store', async () => {
		expect(ids(await repo.waiting([kolkata]))).toEqual([`${priya}_2098-02`]);
		expect(ids(await repo.waiting([siliguri]))).toEqual([`${rahul}_2098-02`]);
		expect(ids(await repo.waiting(null))).toEqual([`${priya}_2098-02`, `${rahul}_2098-02`]);
		expect(await repo.waiting([])).toEqual([]);
	});

	it('reads a person’s months from one to another, both counted, in order', async () => {
		expect(ids(await repo.range(priya, '2098-01', '2098-04'))).toEqual([
			`${priya}_2098-01`,
			`${priya}_2098-02`,
			`${priya}_2098-04`,
		]);
		expect(ids(await repo.range(priya, '2098-02', '2098-03'))).toEqual([`${priya}_2098-02`]);
		expect(await repo.range(rahul, '2098-04', '2098-12')).toEqual([]);
	});

	it('makes a month once at version 0, then saves only over the version read', async () => {
		const may = monthOf(priya, '2098-05');
		expect((await repo.save(may, null)).version).toBe(0);
		await expect(repo.save(may, null)).rejects.toThrow('penalty_month_changed');
		const locked = { ...may, taken: { leaveByType: { CL: 0.5 }, withoutPay: 1 } };
		expect(await repo.save(locked, 0)).toEqual({ ...locked, version: 1 });
		expect(await repo.get(priya, '2098-05')).toMatchObject({
			taken: { leaveByType: { CL: 0.5 }, withoutPay: 1 },
			version: 1,
		});
		await expect(repo.save({ ...locked, taken: null }, 0)).rejects.toThrow('penalty_month_changed');
		await expect(repo.save(monthOf(rahul, '2098-05'), 4)).rejects.toThrow('penalty_month_changed');
	});

	it('keeps an empty leave-by-type record made at a lock, and reads one saved without it as empty (payfix bug 1)', async () => {
		// A lock that gave a compensatory off but took no leave makes the month with nothing taken by type.
		const made = monthOf(rahul, '2098-07', { taken: { leaveByType: {}, withoutPay: 0 }, credited: { CO: 1 } });
		await repo.save(made, null);
		expect(await repo.get(rahul, '2098-07')).toEqual({ ...made, version: 0 });
		const raw = await PenaltyMonthModel.findById(`${rahul}_2098-07`).lean().exec();
		expect(raw).toMatchObject({ taken: { leaveByType: {} } });
		// A month saved before the empty record was kept still reads.
		await PenaltyMonthModel.updateOne({ _id: `${rahul}_2098-07` }, { $unset: { 'taken.leaveByType': 1 } }).exec();
		expect((await repo.get(rahul, '2098-07'))?.taken).toEqual({ leaveByType: {}, withoutPay: 0 });
	});

	it('passes on a failure to make a month that is not a second save', async () => {
		const nameless = { ...monthOf(priya, '2098-06'), id: undefined } as unknown as PenaltyMonth;
		const failure = await repo.save(nameless, null).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(Error);
		expect((failure as Error).message).not.toBe('penalty_month_changed');
	});
});
