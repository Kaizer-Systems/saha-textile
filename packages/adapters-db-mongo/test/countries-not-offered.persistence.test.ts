import type { CountryNotOfferedRecord } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildMongoConfig } from '../src/config';
import { connectMongo, disconnectMongo, getMongoose } from '../src/connection';
import {
	COUNTRIES_NOT_ON_MSG91,
	NOT_ON_MSG91_NOTE,
	listCountriesNotOnMsg91,
} from '../src/migrations/countries-not-offered';
import { CountryNotOfferedModel, CustomerModel, OrderModel, SupplierModel } from '../src/models/index';
import {
	MongoCountryNotOfferedRepository,
	MongoCountryUseRepository,
} from '../src/repositories/country-not-offered.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Settings › Countries we don't offer against the replica set: the list, the first rows (release step 0109) and how
 * much saved data uses a listed country. The counts read whole collections, so this file works in a database of its
 * own (the test database's name plus `_countries`), dropped at the start and the end.
 */
describe.runIf(hasMongoEnv())('countries not offered (rs0)', () => {
	const countries = new MongoCountryNotOfferedRepository();
	const ownDatabase = `${buildMongoConfig().dbName}_countries`;
	const dropOwn = async () => {
		const db = getMongoose().connection.db;
		if (db?.databaseName !== ownDatabase) throw new Error(`refusing to drop ${db?.databaseName ?? 'nothing'}`);
		await db.dropDatabase();
	};
	const T1 = '2026-12-24T10:00:00.000Z';
	const T2 = '2026-12-25T10:00:00.000Z';
	const sanMarino: CountryNotOfferedRecord = {
		code: 'SM',
		name: 'San Marino',
		callingCode: '378',
		note: 'no SMS',
		addedAt: T1,
		addedBy: 'adm_1',
		changedAt: null,
		changedBy: null,
		removedAt: null,
		removedBy: null,
	};
	const codes = async () => (await countries.listed()).map((row) => row.code);

	beforeAll(async () => {
		await disconnectMongo();
		await connectMongo({ dbName: ownDatabase, autoIndex: false });
		await dropOwn();
		await CountryNotOfferedModel.createCollection();
	}, 120_000);

	beforeEach(async () => {
		await CountryNotOfferedModel.deleteMany({});
	});

	afterAll(async () => {
		await dropOwn();
		await disconnectMongo();
	});

	it('lists a country once, keeps its row when taken off, and lists it again', async () => {
		expect(await countries.add(sanMarino)).toBe(true);
		expect(await countries.add({ ...sanMarino, note: 'again' })).toBe(false);
		expect(await countries.listed()).toEqual([sanMarino]);

		expect(await countries.changeNote('SM', 'not on MSG91', 'adm_2', T2)).toBe(true);
		expect(await countries.listed()).toEqual([
			{ ...sanMarino, note: 'not on MSG91', changedBy: 'adm_2', changedAt: T2 },
		]);

		expect(await countries.remove('SM', 'adm_2', T2)).toBe(true);
		expect(await countries.listed()).toEqual([]);
		expect(await CountryNotOfferedModel.findById('SM').lean()).toMatchObject({ removedBy: 'adm_2' });
		// Off the list, nothing about it can change.
		expect(await countries.remove('SM', 'adm_2', T2)).toBe(false);
		expect(await countries.changeNote('SM', 'x', 'adm_2', T2)).toBe(false);

		expect(await countries.add({ ...sanMarino, addedAt: T2, addedBy: 'adm_3' })).toBe(true);
		expect(await countries.listed()).toEqual([{ ...sanMarino, addedAt: T2, addedBy: 'adm_3' }]);
		// A row whose day and person nobody knows is kept as such.
		expect(await countries.add({ ...sanMarino, code: 'KI', addedAt: null, addedBy: null })).toBe(true);
		expect((await countries.listed())[0]).toMatchObject({ code: 'KI', addedAt: null, addedBy: null });
	});

	it('lets one of two writers at once add a country', async () => {
		const answers = await Promise.all([countries.add(sanMarino), countries.add(sanMarino)]);
		expect([...answers].sort()).toEqual([false, true]);
	});

	it('passes on any other database error', async () => {
		const write = vi.spyOn(CountryNotOfferedModel, 'updateOne').mockReturnValueOnce({
			exec: () => Promise.reject(new Error('down')),
		} as never);
		await expect(countries.add(sanMarino)).rejects.toThrow('down');
		write.mockRestore();
	});

	it('changes one country for another together, or not at all', async () => {
		await countries.add(sanMarino);
		await countries.add({ ...sanMarino, code: 'CW', name: 'Curaçao', callingCode: '599' });
		const transactions = new MongoTransactionManager();
		await expect(
			transactions.withTransaction(async () => {
				await countries.remove('SM', 'adm_1', T2);
				if (!(await countries.add({ ...sanMarino, code: 'CW' }))) throw new Error('already listed');
			}),
		).rejects.toThrow('already listed');
		expect(await codes()).toEqual(['CW', 'SM']);

		await transactions.withTransaction(async () => {
			await countries.remove('SM', 'adm_1', T2);
			await countries.add({ ...sanMarino, code: 'TV', name: 'Tuvalu', callingCode: '688' });
		});
		expect(await codes()).toEqual(['CW', 'TV']);
	});

	it('writes the country data over the copies that differ', async () => {
		await countries.add(sanMarino);
		expect(await countries.refreshCopies([{ code: 'SM', name: 'San Marino', callingCode: '378' }])).toBe(0);
		expect(
			await countries.refreshCopies([{ code: 'SM', name: 'Republic of San Marino', callingCode: '379' }]),
		).toBe(1);
		expect(await countries.listed()).toEqual([
			{ ...sanMarino, name: 'Republic of San Marino', callingCode: '379' },
		]);
	});

	it('step 0109 writes the first 19 rows once, and never one the owner took off', async () => {
		expect(COUNTRIES_NOT_ON_MSG91).toHaveLength(19);
		expect(await listCountriesNotOnMsg91(() => new Date(T1))).toMatch(
			/^listed 19 countries we don’t offer: Ascension/,
		);
		const rows = await countries.listed();
		expect(rows).toHaveLength(19);
		expect(rows.find((row) => row.code === 'KP')).toEqual({
			code: 'KP',
			name: 'North Korea',
			callingCode: '850',
			note: NOT_ON_MSG91_NOTE,
			addedAt: T1,
			addedBy: null,
			changedAt: null,
			changedBy: null,
			removedAt: null,
			removedBy: null,
		});

		await countries.remove('LA', 'adm_1', T2);
		await countries.changeNote('KP', 'never', 'adm_1', T2);
		expect(await listCountriesNotOnMsg91()).toBe('every one of these countries has its row already');
		expect(await codes()).not.toContain('LA');
		expect((await countries.listed()).find((row) => row.code === 'KP')?.note).toBe('never');
	});

	describe('what uses a listed country', () => {
		const use = new MongoCountryUseRepository();
		const listed = [
			{ code: 'SM', name: 'San Marino', callingCode: '378' },
			{ code: 'CW', name: 'Curaçao', callingCode: '599' },
		];

		beforeAll(async () => {
			await insertRaw(CustomerModel, {
				_id: 'cus_1',
				status: 'active',
				phone: '+5999991234',
				deletedAt: null,
				addresses: [
					{ countryCode: 'SM', country: 'SM' },
					{ country: 'San Marino' },
					{ countryCode: 'IN', country: 'IN' },
				],
			});
			await insertRaw(CustomerModel, { _id: 'cus_2', status: 'blocked', phone: '+919830012345', addresses: [] });
			await insertRaw(CustomerModel, {
				_id: 'cus_3',
				status: 'deleted',
				deletedAt: new Date(T1),
				phone: '+3780549123456',
				addresses: [{ countryCode: 'SM', country: 'SM' }],
			});
			await insertRaw(SupplierModel, { _id: 'sup_1', abroad: { countryCode: 'CW', currency: 'USD' } });
			await insertRaw(SupplierModel, { _id: 'sup_2', addresses: [{ countryCode: 'CW', country: 'CW' }] });
			await insertRaw(OrderModel, {
				_id: 'ord_1',
				deliveryCountry: 'SM',
				addresses: {
					delivery: { countryCode: 'SM' },
					billing: { countryCode: 'CW' },
					invoice: { address: null },
				},
			});
			await insertRaw(OrderModel, { _id: 'ord_2', deliveryCountry: 'SM' });
			await insertRaw(OrderModel, {
				_id: 'ord_3',
				deliveryCountry: 'IN',
				addresses: { delivery: { countryCode: 'IN' }, billing: { countryCode: 'IN' } },
			});
		});

		it('counts live addresses, and each order once', async () => {
			const found = await use.inRecords(listed);
			expect(Object.fromEntries(found.addresses)).toEqual({ SM: 2, CW: 2 });
			expect(Object.fromEntries(found.orders)).toEqual({ SM: 2, CW: 1 });
			expect(found.ordersInAny).toBe(2);
			expect((await use.inRecords([])).ordersInAny).toBe(0);
		});

		it('reads the live accounts’ numbers of some calling codes', async () => {
			const read = async (callingCodes: string[]) => {
				const found: string[] = [];
				for await (const mobile of use.accountMobiles(callingCodes)) found.push(mobile);
				return found;
			};
			expect(await read(['378', '599'])).toEqual(['+5999991234']);
			expect(await read([])).toEqual([]);
		});
	});
});
