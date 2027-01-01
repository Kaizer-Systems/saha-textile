import { CompanyProfile, GstRegistration, Location } from '@saha-textile/contracts';
import { istDay } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { CompanyProfileModel, GstRegistrationModel } from '../src/models/company.model';
import { LocationModel, LocationVersionModel } from '../src/models/locations.model';
import { MongoCompanyRepository } from '../src/repositories/company.repository';
import { MongoLocationRepository, nameOfLocation } from '../src/repositories/location.repository';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Names and addresses by the day they hold from ("When a detail changes", approved 31 Dec 2026) against the real replica
 * set: every read shows today's, a row for a later day takes over by itself, and a location is read as of a paper's day.
 */
const P = runPrefix('dated');
const id = (name: string) => `${P}${name}`;
const DAY = 86_400_000;
const daysFromNow = (days: number) => istDay(new Date(Date.now() + days * DAY));
const NOW = new Date().toISOString();
const row = (kind: 'first' | 'day' | 'slip', from: string | null, recordedAt: string) => ({
	id: `${kind}_${from}`,
	from,
	recordedAt,
	recordedBy: null,
	kind,
	reason: null,
});
const MADE = '2026-04-01T05:00:00.000Z';

describe.skipIf(!hasMongoEnv())('details by the day they hold from (integration, rs0)', () => {
	const company = new MongoCompanyRepository();
	const locations = new MongoLocationRepository();
	const wipe = () =>
		Promise.all([
			CompanyProfileModel.deleteMany({}),
			GstRegistrationModel.deleteMany({ _id: new RegExp(`^${P}`) }),
			LocationModel.deleteMany({ _id: new RegExp(`^${P}`) }),
			LocationVersionModel.deleteMany({ locationId: new RegExp(`^${P}`) }),
		]);

	beforeAll(async () => {
		await connectMongo();
		await wipe();
	}, 120_000);
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	}, 120_000);

	it('reads the company and its registrations with the names that hold today, whatever the record said when saved', async () => {
		const names = (next: string) => [
			{ ...row('first', null, MADE), legalName: 'Old Name', tradeName: 'Shop', pan: null },
			{ ...row('day', next, MADE), legalName: 'New Name', tradeName: 'Shop', pan: 'AABCS1234K' },
		];
		const profile = (from: string) =>
			CompanyProfile.parse({ legalName: 'Old Name', tradeName: 'Shop', names: names(from), updatedAt: NOW });
		await company.saveProfile(profile(daysFromNow(1)), null);
		expect(await company.getProfile()).toMatchObject({ legalName: 'Old Name', pan: null });
		// Its day has come, and nobody saved anything: the same record with a day that is over.
		await CompanyProfileModel.updateOne({ _id: 'company' }, { $set: { 'names.1.from': daysFromNow(-1) } });
		expect(await company.getProfile()).toMatchObject({ legalName: 'New Name', pan: 'AABCS1234K' });

		const registration = GstRegistration.parse({
			id: id('reg'),
			gstin: '19AABCS1234K1ZD',
			stateCode: '19',
			legalName: 'Old Name',
			names: names(daysFromNow(-1)).map(({ pan: _pan, ...rest }) => rest),
			terms: [{ from: '2026-04-01', kind: 'regular', scheme: 'monthly' }],
			createdAt: MADE,
			updatedAt: MADE,
		});
		await company.saveRegistration(registration, null);
		const read = [
			await company.getRegistration(id('reg')),
			await company.findRegistrationByGstin('19AABCS1234K1ZD'),
			(await company.listRegistrations()).find((one) => one.id === id('reg')),
		];
		expect(read.map((one) => one?.legalName)).toEqual(['New Name', 'New Name', 'New Name']);
	});

	it('reads a location as it is today, and as it was on a paper’s own day', async () => {
		const place = { city: 'Kolkata', stateCode: '19', gstRegistrationId: null };
		const old = { ...place, name: 'Hatibagan store', address: '12 Example Street', pin: '700004' };
		const moved = { ...place, name: 'Hatibagan store', address: '9 Example Lane', pin: '700006' };
		const base = { id: id('hat'), shortCode: 'DTDH', createdAt: MADE, updatedAt: MADE };
		// Opened elsewhere, and moved once before days were written down: the versions alone know it.
		await locations.save(Location.parse({ ...base, ...old, address: '1 First Road' }), null);
		const second = '2026-06-01T05:00:00.000Z';
		await locations.save(Location.parse({ ...base, ...old, updatedAt: second }), MADE);
		expect((await locations.versionAt(id('hat'), '2026-05-01T05:00:00.000Z'))?.address).toBe('1 First Road');
		expect(await locations.versionAt(id('none'), NOW)).toBeNull();
		// It moved on 1 December; written down on the 10th, with its new phone.
		const third = '2026-12-10T05:00:00.000Z';
		const places = [
			{ ...row('first', null, second), ...old },
			{ ...row('day', '2026-12-01', third), ...moved },
		];
		await locations.save(
			Location.parse({ ...base, ...moved, phone: '9000000001', places, updatedAt: third }),
			second,
		);
		const at = async (day: string, when?: { day: string; known: string; paper?: string }) => {
			const found = await locations.versionAt(id('hat'), `${day}T05:00:00.000Z`, when);
			return [found?.address, found?.phone];
		};
		expect(await at('2026-05-01')).toEqual(['1 First Road', '']);
		expect(await at('2026-11-30')).toEqual(['12 Example Street', '']);
		// Issued on the 5th, before anybody had written the move down.
		expect(await at('2026-12-05')).toEqual(['12 Example Street', '']);
		expect(await at('2026-12-11')).toEqual(['9 Example Lane', '9000000001']);
		// A leaf of the 5th typed in on the 12th: the address of its day, the phone its version had.
		const typed = { day: '2026-12-05', known: '2026-12-12T05:00:00.000Z' };
		expect(await at('2026-12-05', typed)).toEqual(['9 Example Lane', '']);
		// Older than every version that was kept: the first row that is known.
		expect(await at('2026-01-05')).toEqual(['12 Example Street', '9000000001']);

		// A move still to come: today's address until its day, without anybody saving.
		const [first, last] = [await locations.get(id('hat')), daysFromNow(1)];
		const next = { ...row('day', last, NOW), ...moved, name: 'Shyambazar store', address: '2 Next Street' };
		await locations.save(Location.parse({ ...first, places: [...places, next], updatedAt: NOW }), third);
		const shown = async () => {
			const listed = (await locations.list()).find((one) => one.id === id('hat'));
			const one = await locations.get(id('hat'));
			const named = await LocationModel.findById(id('hat')).lean<{ _id: string; shortCode: string }>().exec();
			return [listed?.address, one?.address, named && nameOfLocation(named)];
		};
		expect(await shown()).toEqual(['9 Example Lane', '9 Example Lane', 'Hatibagan store']);
		await LocationModel.updateOne({ _id: id('hat') }, { $set: { 'places.2.from': daysFromNow(0) } });
		expect(await shown()).toEqual(['2 Next Street', '2 Next Street', 'Shyambazar store']);
		expect(nameOfLocation({ _id: 'x', shortCode: 'HAT' })).toBe('HAT');
	});
});
