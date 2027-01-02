import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { markCustomersWhoFinished } from '../src/migrations/customers-who-finished';
import { AuthIdentityModel, CustomerModel, PasswordCredentialModel, TermsAcceptanceModel } from '../src/models/index';
import { MongoCustomerRepository } from '../src/repositories/customer.repository';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Migration 0160 on a real replica set: the customers from before the moment they finished was kept. It reads every
 * customer there is, so it runs on a database of its own beside the test database.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/customers-who-finished.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_finished`;

const day = (number: number) => new Date(`2026-12-${String(number).padStart(2, '0')}T06:00:00.000Z`);
const SAVED = { createdAt: day(1), updatedAt: day(20) };

describe.skipIf(!hasMongoEnv() || !ownDatabase)('migration 0160: the customers who finished signing up (rs0)', () => {
	const put = (id: string, row: Record<string, unknown>) =>
		insertRaw(CustomerModel, { _id: id, email: `${id}@example.test`, ...SAVED, ...row });
	const password = (subjectId: string, createdAt: Date, subjectType = 'customer') =>
		insertRaw(PasswordCredentialModel, {
			_id: `pwd_${subjectType}_${subjectId}`,
			...{ subjectType, subjectId, createdAt, passwordHash: 'argon' },
		});
	const provider = (subjectId: string, name: string, linkedAt: Date) =>
		insertRaw(AuthIdentityModel, {
			_id: `idn_${name}_${subjectId}`,
			...{ subjectType: 'customer', subjectId, provider: name, providerSubject: subjectId, linkedAt },
		});
	const terms = (customerId: string, at: Date, requestKey: string) =>
		insertRaw(TermsAcceptanceModel, {
			_id: `trm_${requestKey}`,
			...{ customerId, at: at.toISOString(), termsVersion: 1, privacyVersion: 1, source: 'signup', requestKey },
		});
	const moments = async () =>
		Object.fromEntries(
			(await CustomerModel.find().sort({ _id: 1 }).lean().exec()).map((row) => [row._id, row.activatedAt]),
		);

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
	});
	beforeEach(async () => {
		await mongoose.connection.db?.dropDatabase();
	});
	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it('takes the moment from the first proof there is, and says how many of each kind it found', async () => {
		// The answer to the terms goes before everything else, the first one of three.
		await put('terms', { status: 'disabled', lastLoginAt: day(9) });
		await terms('terms', day(6), 'k2');
		await terms('terms', day(5), 'k1');
		await terms('terms', day(7), 'k3');
		await password('terms', day(2));
		await put('password', { status: 'locked', lastLoginAt: day(9) });
		await password('password', day(3));
		await put('google', { status: 'pending' });
		await provider('google', 'facebook', day(8));
		await provider('google', 'google', day(7));
		await put('signed_in', { status: 'disabled', lastLoginAt: day(9) });
		// No proof, and active: nobody who can sign in today is locked out. So is one that went to the Trash active.
		await put('active', { status: 'active' });
		await put('deleted', { status: 'deleted', statusBeforeDelete: 'active' });
		const before = Date.now();
		await put('no_day', { status: 'active', createdAt: undefined });
		// None of these is a proof: another person's password, the link to the email alone, an address proved.
		await put('waits', { status: 'pending', emailVerified: true });
		await password('waits', day(2), 'admin_user');
		await provider('waits', 'password', day(2));
		await put('blocked', { status: 'disabled' });
		await put('deleted_waiting', { status: 'deleted', statusBeforeDelete: 'pending' });
		// Written by the registration since.
		await put('new', { status: 'active', activatedAt: day(12), lastLoginAt: day(13) });

		expect(await markCustomersWhoFinished()).toBe(
			'Customers whose sign-up is marked as finished now: 7 (accepted the terms: 1, set a password: 1, came with Google or Facebook: 1, signed in: 1, active, with no other proof: 3). Never finished: 3',
		);
		const { no_day, ...rest } = await moments();
		expect(rest).toEqual({
			...{ active: day(1), deleted: day(1), terms: day(5), password: day(3), google: day(7), signed_in: day(9) },
			new: day(12),
		});
		expect(Number(no_day)).toBeGreaterThanOrEqual(before);

		// Nothing else of an account changes: a form somebody has open saves as before.
		const row = await CustomerModel.findById('terms').lean().exec();
		expect(row).toMatchObject({ status: 'disabled', updatedAt: day(20), createdAt: day(1), lastLoginAt: day(9) });
		expect(await new MongoCustomerRepository().findById('terms')).toMatchObject({
			activatedAt: day(5).toISOString(),
		});

		// Run again, by two at once: only who never finished is left.
		const again = 'Customers whose sign-up is marked as finished now: 0. Never finished: 3';
		expect(await Promise.all([markCustomersWhoFinished(), markCustomersWhoFinished()])).toEqual([again, again]);
		expect(await moments()).toEqual({ ...rest, no_day });
	});

	it('goes through more customers than it reads at once', async () => {
		await CustomerModel.collection.insertMany(
			Array.from({ length: 501 }, (_, at) => ({
				_id: `c${String(at).padStart(3, '0')}`,
				...{ status: at % 2 ? 'pending' : 'active', ...SAVED },
			})) as never,
		);
		expect(await markCustomersWhoFinished()).toBe(
			'Customers whose sign-up is marked as finished now: 251 (active, with no other proof: 251). Never finished: 250',
		);
		expect(await CustomerModel.countDocuments({ status: 'active', activatedAt: null })).toBe(0);
	});
});
