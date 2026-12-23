import { PromotionalSmsHoursRule } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { CountryHolidayModel, CountryTimeZonesModel, PromotionalSmsHoursModel } from '../src/models/index';
import {
	MongoCountryHolidaysRepository,
	MongoCountryTimeZonesRepository,
	MongoPromotionalSmsHoursRepository,
} from '../src/repositories/sms-send-window.repository';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/** Codes no country will ever have (ISO's user-assigned range), and tz versions older than any real one. */
const MINE = ['QM', 'QN', 'QO', 'QP'];
const NOW = '2026-12-24T00:00:00.000Z';
const P = runPrefix('sms-hours');

/**
 * The offer SMS sending window's data on the replica set: the zone table loads only what is missing or older and never
 * touches an added row; the sending hours add only entries not stored yet and never overwrite an edit. Only this suite's
 * rows are touched, and they are removed afterwards.
 */
describe.runIf(hasMongoEnv())('country time zones and sending hours (rs0)', () => {
	const zones = new MongoCountryTimeZonesRepository();
	const hours = new MongoPromotionalSmsHoursRepository();
	const mine = { _id: { $in: MINE } };
	const myHours = { _id: { $regex: `^${P}` } };

	beforeAll(async () => {
		await connectMongo();
		await CountryTimeZonesModel.deleteMany(mine).exec();
		await PromotionalSmsHoursModel.deleteMany(myHours).exec();
	});

	afterAll(async () => {
		await CountryHolidayModel.deleteMany({ country: { $in: MINE } }).exec();
		await CountryTimeZonesModel.deleteMany(mine).exec();
		await PromotionalSmsHoursModel.deleteMany(myHours).exec();
		await disconnectMongo();
	});

	it('loads the tz data’s rows once, however often it is loaded', async () => {
		expect(await zones.zonesOf([])).toEqual([]);
		const rows = [
			{ country: 'QM', zones: ['Europe/London'] },
			{ country: 'QN', zones: ['Asia/Calcutta'] },
		];
		expect(await zones.refreshFromTz('0000a', 'tz 0000a', rows, NOW)).toBe(2);
		expect(await zones.refreshFromTz('0000a', 'tz 0000a', rows, NOW)).toBe(0);
		expect(await zones.zonesOf(['QN', 'QM', 'QO'])).toEqual([
			{
				country: 'QM',
				zones: ['Europe/London'],
				origin: 'tz',
				tzVersion: '0000a',
				source: 'tz 0000a',
				refreshedAt: NOW,
			},
			{
				country: 'QN',
				zones: ['Asia/Calcutta'],
				origin: 'tz',
				tzVersion: '0000a',
				source: 'tz 0000a',
				refreshedAt: NOW,
			},
		]);
	});

	it('adds a row for a country with none, and leaves a country that has one as it is', async () => {
		expect(await zones.addMissing([], NOW)).toBe(0);
		const added = [
			{ country: 'QO', zones: ['Etc/GMT'], source: 'added by hand' },
			{ country: 'QM', zones: ['Etc/GMT'], source: 'added by hand' },
		];
		expect(await zones.addMissing(added, NOW)).toBe(1);
		expect(await zones.addMissing(added, NOW)).toBe(0);
		expect((await zones.zonesOf(['QM']))[0]?.zones).toEqual(['Europe/London']);
	});

	it('replaces older tz rows with newer data, removes countries it no longer lists, and keeps added rows', async () => {
		const later = '2026-12-25T00:00:00.000Z';
		expect(
			await zones.refreshFromTz('0000b', 'tz 0000b', [{ country: 'QM', zones: ['Europe/Paris'] }], later),
		).toBe(2);
		expect((await zones.zonesOf(MINE)).map((row) => [row.country, row.zones, row.origin, row.tzVersion])).toEqual([
			['QM', ['Europe/Paris'], 'tz', '0000b'],
			['QO', ['Etc/GMT'], 'added', null],
		]);
		// A copy with older tz data changes no newer row, and only adds a country with no row at all.
		const older = [
			{ country: 'QM', zones: ['Europe/London'] },
			{ country: 'QP', zones: ['Asia/Tokyo'] },
		];
		expect(await zones.refreshFromTz('0000a', 'tz 0000a', older, NOW)).toBe(1);
		expect((await zones.zonesOf(['QM']))[0]?.zones).toEqual(['Europe/Paris']);
		// Tz data that lists nothing could not be read: the table is kept.
		expect(await zones.refreshFromTz('0000c', 'tz 0000c', [], NOW)).toBe(0);
		expect(await zones.zonesOf(MINE)).toHaveLength(3);
	});

	it('adds the starting hours whose key is not stored, never overwriting an edit, and reads each entry checked', async () => {
		const rule = (key: string, country: string | null) =>
			PromotionalSmsHoursRule.parse({
				key: `${P}${key}`,
				country,
				from: '2026-12-24',
				windows: [{ days: [1, 2, 3, 4, 5, 6], startMinute: 540, endMinute: 1140 }],
				noPublicHolidays: country !== null,
				uncertain: country !== null,
				note: country ? 'stricter reading' : '',
				source: 'test',
			});
		expect(await hours.seed([])).toBe(0);
		expect(await hours.seed([rule('a', 'QM'), rule('b', null)])).toBe(2);
		await PromotionalSmsHoursModel.updateOne({ _id: `${P}a` }, { $set: { 'windows.0.startMinute': 600 } }).exec();
		expect(await hours.seed([rule('a', 'QM'), rule('b', null)])).toBe(0);
		const stored = (await hours.list()).filter((one) => one.key.startsWith(P));
		expect(stored).toEqual([
			{ ...rule('a', 'QM'), windows: [{ days: [1, 2, 3, 4, 5, 6], startMinute: 600, endMinute: 1140 }] },
			rule('b', null),
		]);
		// A damaged entry stops the read: nothing is sent rather than another entry's hours used in its place.
		await insertRaw(PromotionalSmsHoursModel, {
			_id: `${P}c`,
			country: 'QM',
			from: '2026-12-24',
			to: null,
			windows: [{ days: [1], startMinute: 1260, endMinute: 540 }],
			noPublicHolidays: false,
			uncertain: false,
			note: '',
			source: 'damaged',
			createdAt: new Date(),
		});
		await expect(hours.list()).rejects.toThrow();
		await PromotionalSmsHoursModel.deleteOne({ _id: `${P}c` }).exec();
	});

	it('reads a country’s public holidays in date order, and none for a country with none entered', async () => {
		const holidays = new MongoCountryHolidaysRepository();
		expect(await holidays.holidaysOf('QM')).toEqual([]);
		await CountryHolidayModel.insertMany([
			{ _id: 'QM:2026-12-26', country: 'QM', date: '2026-12-26', name: 'Second day', source: 'test' },
			{ _id: 'QM:2026-12-25', country: 'QM', date: '2026-12-25', name: 'First day', source: 'test' },
		]);
		expect((await holidays.holidaysOf('QM')).map((one) => [one.date, one.name])).toEqual([
			['2026-12-25', 'First day'],
			['2026-12-26', 'Second day'],
		]);
	});
});
