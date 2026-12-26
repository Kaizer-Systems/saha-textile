import type { Employee } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectOneWinner } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { keepOneLoginPerEmployee } from '../src/migrations/employee-login-key';
import { EmployeeModel } from '../src/models/bank.model';
import { EMPLOYEE_LOGIN_KEY } from '../src/models/guarded-indexes';
import { MongoEmployeeRepository } from '../src/repositories/payroll.repository';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * One login is linked to at most one employee, with two saves or two copies of the API at the same moment:
 *  - release step 0069 names a login already linked to two employees and waits (unlinking nothing), and builds the key
 *    once there is none; run twice it changes nothing;
 *  - after it two new employees with one login keep one, and two employees taking the same login at once keep one;
 *    the loser is told the login is taken, and its record keeps the login it had;
 *  - employees with no login are never held to the key.
 * It builds and drops an index and reads every employee of the database, so run it on a test database of its own:
 *   node scripts/secrets/test-login.mjs run saha_textile_s13_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/employee-login-once.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('an employee’s login, linked once (integration, rs0)', () => {
	const scope = runPrefix('s13');
	const at = '2026-12-24T06:00:00.000Z';
	const taken = (error: unknown) => error instanceof Error && error.message === 'employee_login_taken';
	const person = (id: string, userId: string | null): Employee => ({
		id: `${scope}${id}`,
		name: `Person ${id}`,
		code: '',
		designation: '',
		department: '',
		userId,
		locationId: 'loc_kolkata',
		joinedOn: '2025-04-01',
		leftOn: null,
		pan: '',
		aadhaar: '',
		uan: '',
		esiNumber: '',
		ptState: '19',
		taxRegime: 'new',
		dateOfBirth: null,
		taxDeclarations: [],
		bankAccount: '',
		ifsc: '',
		pfOn: true,
		esiOn: true,
		structure: { basic: 10_000, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 },
		advanceDueINR: 0,
		advancePerMonthINR: 0,
		createdAt: at,
		updatedAt: at,
		version: 0,
	});
	const dropKey = () => EmployeeModel.collection.dropIndex(EMPLOYEE_LOGIN_KEY.name).catch(() => undefined);
	const linkedTo = (userId: string) => EmployeeModel.countDocuments({ userId });

	beforeAll(async () => {
		await connectMongo();
		await dropKey();
	});
	afterAll(async () => {
		await EmployeeModel.deleteMany({ _id: { $regex: `^${scope}` } });
		await dropKey();
		await disconnectMongo();
	});

	it('step 0069 names a login linked to two employees and waits, then builds the key, and a second run changes nothing', async () => {
		const login = `${scope}adm_twice`;
		// Saved before the rule was kept: straight to the collection, as the old code could leave them.
		await insertRaw(EmployeeModel, { _id: `${scope}old_a`, name: 'Asha Old', userId: login });
		await insertRaw(EmployeeModel, { _id: `${scope}old_b`, name: 'Bimal Old', userId: login });
		const waiting = await keepOneLoginPerEmployee();
		expect(waiting).toContain('FOR A PERSON');
		expect(waiting).toContain(`${login}: Asha Old, Bimal Old`);
		expect(await linkedTo(login)).toBe(2);
		// A person takes the login off the wrong one; the step is run again.
		await EmployeeModel.updateOne({ _id: `${scope}old_b` }, { $set: { userId: null } });
		expect(await keepOneLoginPerEmployee()).toBe('employee logins: the key was built');
		expect(await keepOneLoginPerEmployee()).toBe('employee logins: the key is in place');
		expect(await linkedTo(login)).toBe(1);
	});

	it('two new employees with one login at the same moment: one is added, the other is told the login is taken', async () => {
		const login = `${scope}adm_new`;
		// Each caller is its own copy of the API: its own repository.
		await expectOneWinner(
			2,
			async (index) => {
				await new MongoEmployeeRepository().insert(person(`new_${index}`, login));
				return true;
			},
			{ lost: taken },
		);
		expect(await linkedTo(login)).toBe(1);
	});

	it('two employees taking the same login at the same moment: one link, and the other keeps the login it had', async () => {
		const login = `${scope}adm_race`;
		const store = new MongoEmployeeRepository();
		await store.insert(person('race_0', null));
		await store.insert(person('race_1', `${scope}adm_own`));
		const { winner } = await expectOneWinner(
			2,
			async (index) => {
				const mine = (await new MongoEmployeeRepository().get(`${scope}race_${index}`)) as Employee;
				return new MongoEmployeeRepository().save({ ...mine, userId: login }, mine.version);
			},
			{ lost: taken },
		);
		expect(await linkedTo(login)).toBe(1);
		const loser = (await store.get(`${scope}race_${winner.index === 0 ? 1 : 0}`)) as Employee;
		// Refused whole: neither its login nor its version moved.
		expect([loser.userId, loser.version]).toEqual([winner.index === 0 ? `${scope}adm_own` : null, 0]);
	});

	it('employees with no login are never held to the key, and a version read too early is still told so', async () => {
		const store = new MongoEmployeeRepository();
		await store.insert(person('none_a', null));
		await store.insert(person('none_b', null));
		expect(await EmployeeModel.countDocuments({ _id: { $regex: `^${scope}none_` }, userId: null })).toBe(2);
		const one = (await store.get(`${scope}none_a`)) as Employee;
		await store.save({ ...one, name: 'Saved first' }, one.version);
		await expect(store.save({ ...one, name: 'Saved late' }, one.version)).rejects.toThrow('employee_changed');
	});
});
