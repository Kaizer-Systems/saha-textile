import { PromotionalSmsHoursRule } from '@saha-textile/contracts';
import {
	COUNTRY_HOLIDAYS,
	DATE_FIELDS,
	PROMOTIONAL_SMS_HOURS,
	StaleRevisionError,
	dateBounds,
	planSmsHours,
} from '@saha-textile/core-domain';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { settleOfferSmsHours, smsHoursFingerprint } from '../src/migrations/offer-sms-hours-settled';
import {
	CountryHolidayModel,
	CountryTimeZonesModel,
	PromotionalSmsCountModel,
	PromotionalSmsHoursModel,
} from '../src/models/index';
import {
	MongoCountryHolidaysRepository,
	MongoCountryTimeZonesRepository,
	MongoPromotionalSmsCountRepository,
	MongoPromotionalSmsHoursRepository,
} from '../src/repositories/sms-send-window.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/** Codes no country will ever have (ISO's user-assigned range), and tz versions older than any real one. */
const MINE = ['QM', 'QN', 'QO', 'QP'];
const NOW = '2026-12-24T00:00:00.000Z';
const P = runPrefix('sms-hours');
/** The limits of the two typed days on 24 December 2026, as the API reads them from the date rules. */
const FACTS = {
	now: NOW,
	booksStartOn: null,
	yearStartMonth: 4,
	years: [],
	locks: [],
	filedGst: [],
	settings: {
		horizonMonths: 12,
		claimBackDays: 90,
		staffBackDays: 7,
		attendanceStaffBackDays: 7,
		attendanceManagerBackDays: 30,
	},
	accountant: false,
	mayPostWhenClosed: false,
	recordsKeptFrom: null,
};
const DAYS = {
	from: dateBounds(DATE_FIELDS['smsHours.from'], FACTS),
	to: dateBounds(DATE_FIELDS['smsHours.to'], FACTS),
};

/**
 * The offer SMS sending window's data on the replica set: the zone table loads only what is missing or older and never
 * touches an added row; the sending hours start a country with none and never overwrite an edit; new hours are saved as a
 * whole or not at all; a number's count is one for every copy. The hours and holidays are this suite's alone.
 */
describe.runIf(hasMongoEnv())('country time zones and sending hours (rs0)', () => {
	const zones = new MongoCountryTimeZonesRepository();
	const hours = new MongoPromotionalSmsHoursRepository();
	const mine = { _id: { $in: MINE } };
	const tx = new MongoTransactionManager();

	beforeAll(async () => {
		await connectMongo();
		await CountryTimeZonesModel.deleteMany(mine).exec();
		await PromotionalSmsHoursModel.deleteMany({}).exec();
		await CountryHolidayModel.deleteMany({}).exec();
	});

	afterAll(async () => {
		await CountryHolidayModel.deleteMany({}).exec();
		await CountryTimeZonesModel.deleteMany(mine).exec();
		await PromotionalSmsHoursModel.deleteMany({}).exec();
		await PromotionalSmsCountModel.deleteMany({}).exec();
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

	it('sets the zone of an added country, or of one with no row, and never one the tz data brought', async () => {
		const later = '2026-12-26T00:00:00.000Z';
		const set = (country: string) =>
			tx.withTransaction((context) =>
				zones.setAdded({ country, zones: ['Europe/Skopje'], source: 'set on the page' }, later, context),
			);
		expect(await set('QO')).toBe(true);
		expect(await zones.setAdded({ country: 'QN', zones: ['Asia/Tokyo'], source: 'new' }, later)).toBe(true);
		expect(await set('QM')).toBe(false);
		expect(await zones.setAdded({ country: 'QM', zones: ['Asia/Tokyo'], source: 'new' }, later)).toBe(false);
		expect((await zones.zonesOf(MINE)).map((row) => [row.country, row.zones, row.origin])).toEqual([
			['QM', ['Europe/Paris'], 'tz'],
			['QN', ['Asia/Tokyo'], 'added'],
			['QO', ['Europe/Skopje'], 'added'],
			['QP', ['Asia/Tokyo'], 'tz'],
		]);
	});

	const rule = (key: string, country: string | null) =>
		PromotionalSmsHoursRule.parse({
			key: `${P}${key}`,
			country,
			from: '2026-12-24',
			windows: [{ days: [1, 2, 3, 4, 5, 6], startMinute: 540, endMinute: 1140 }],
			noPublicHolidays: country !== null,
			source: 'test',
		});

	it('starts a country with no hours, whatever copies start together, and never undoes a change', async () => {
		expect(await hours.seed([])).toBe(0);
		const starting = [rule('a', 'QM'), rule('a2', 'QM'), rule('b', null)];
		const added = await Promise.all([hours.seed(starting), hours.seed(starting), hours.seed(starting)]);
		expect(added.sort()).toEqual([0, 0, 3]);
		// One of the country's entries was taken away and another edited: neither comes back.
		await PromotionalSmsHoursModel.deleteOne({ _id: `${P}a2` }).exec();
		await PromotionalSmsHoursModel.updateOne({ _id: `${P}a` }, { $set: { 'windows.0.startMinute': 600 } }).exec();
		expect(await hours.seed(starting)).toBe(0);
		expect(await hours.list()).toEqual([
			{ ...rule('a', 'QM'), windows: [{ days: [1, 2, 3, 4, 5, 6], startMinute: 600, endMinute: 1140 }] },
			rule('b', null),
		]);
	});

	it('reads an entry of this morning’s shape, and stops at a damaged one', async () => {
		const first = {
			_id: `${P}c`,
			country: 'QN',
			from: '2026-12-24',
			to: null,
			windows: [{ days: [1], startMinute: 540, endMinute: 1260 }],
			noPublicHolidays: false,
			uncertain: false,
			note: '',
			source: 'first shape',
			createdAt: new Date(NOW),
		};
		await insertRaw(PromotionalSmsHoursModel, first);
		const stored = await hours.stored();
		expect(stored.find((one) => one.rule.key === `${P}c`)).toMatchObject({
			rule: { allowed: null, basis: null, season: null, locked: false, dailyLimit: null },
			addedAt: NOW,
			addedBy: null,
		});
		// A damaged entry stops the read: nothing is sent rather than another entry's hours used in its place.
		await PromotionalSmsHoursModel.updateOne({ _id: `${P}c` }, { $set: { 'windows.0.endMinute': 60 } }).exec();
		await expect(hours.list()).rejects.toThrow();
		await PromotionalSmsHoursModel.deleteOne({ _id: `${P}c` }).exec();
	});

	it('saves new hours with the ends of the entries around them, or nothing at all', async () => {
		const typed = {
			country: 'QM',
			from: '2027-02-01',
			to: null,
			windows: [{ days: [1], startMinute: 480, endMinute: 1080 }],
			noPublicHolidays: false,
			changes: null,
			basis: 'law' as const,
			source: 'A law',
			link: 'https://example.org/law',
		};
		const save = async (plan: ReturnType<typeof planSmsHours>) =>
			tx.withTransaction((context) => hours.save(plan, 'admin-1', NOW, context));
		const plan = planSmsHours(typed, await hours.list(), '2026-12-24', false, DAYS);
		await save(plan);
		const dates = async () =>
			(await hours.list()).filter((one) => one.country === 'QM').map((one) => [one.key, one.from, one.to]);
		expect(await dates()).toEqual([
			['QM-2027-02-01', '2027-02-01', null],
			[`${P}a`, '2026-12-24', '2027-01-31'],
		]);
		const added = (await hours.stored()).find((one) => one.rule.key === 'QM-2027-02-01');
		expect(added).toEqual({ rule: plan.rule, addedAt: NOW, addedBy: 'admin-1' });
		// The same plan again: the entry before it no longer ends where it did when the plan was made.
		await expect(save(plan)).rejects.toBeInstanceOf(StaleRevisionError);
		await expect(save({ ...plan, ends: [] })).rejects.toBeInstanceOf(StaleRevisionError);
		// Moved before it starts: the old one goes, in the same write.
		const rules = await hours.list();
		const moved = planSmsHours(
			{ ...typed, from: '2027-03-01', changes: 'QM-2027-02-01' },
			rules,
			'2026-12-24',
			false,
			DAYS,
		);
		await save(moved);
		expect(await dates()).toEqual([
			['QM-2027-03-01', '2027-03-01', null],
			[`${P}a`, '2026-12-24', '2027-02-28'],
		]);
		await expect(save(moved)).rejects.toBeInstanceOf(StaleRevisionError);
		expect(await dates()).toHaveLength(2);
	});

	it('starts a country’s holidays a year at a time, leaves a year with any date alone, and reads them in order', async () => {
		const holidays = new MongoCountryHolidaysRepository();
		const day = (country: string, date: string, expected = false) => ({
			country,
			date,
			name: `Holiday ${date}`,
			source: 'test',
			expected,
		});
		expect(await holidays.holidaysOf('QM')).toEqual([]);
		const list = [day('QM', '2026-12-26'), day('QM', '2026-12-25'), day('QN', '2027-03-09', true)];
		const added = await Promise.all([holidays.seed(list), holidays.seed(list)]);
		expect(added.sort()).toEqual([0, 3]);
		await CountryHolidayModel.deleteOne({ _id: 'QM:2026-12-26' }).exec();
		expect(await holidays.seed([...list, day('QM', '2027-01-01')])).toBe(1);
		expect(await holidays.holidaysOf('QM')).toEqual([day('QM', '2026-12-25'), day('QM', '2027-01-01')]);
		expect(await holidays.holidaysIn(['QN', 'QM'])).toEqual([
			day('QM', '2026-12-25'),
			day('QM', '2027-01-01'),
			day('QN', '2027-03-09', true),
		]);
	});

	it('counts a number’s promotional SMS in 24 hours once each, for every copy together', async () => {
		const counts = new MongoPromotionalSmsCountRepository();
		const take = (key: string, iso: string, limit = 3) =>
			counts.take({ mobile: '+84901234567', key, limit, at: new Date(iso) });
		// Five copies ask for the three places at once.
		const asked = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((key) => take(key, '2026-12-24T03:00:00.000Z')));
		expect(asked.filter((one) => one.taken)).toHaveLength(3);
		expect(asked.filter((one) => !one.taken)).toEqual([
			{ taken: false, freeAt: '2026-12-25T03:00:00.000Z' },
			{ taken: false, freeAt: '2026-12-25T03:00:00.000Z' },
		]);
		const counted = ['a', 'b', 'c', 'd', 'e'].filter((_, index) => asked[index]?.taken);
		// A send tried again is the same SMS.
		expect(await take(counted[0] as string, '2026-12-24T10:00:00.000Z')).toEqual({ taken: true });
		// Another number has its own count, and the number itself is not kept.
		expect(await counts.take({ mobile: '+84907654321', key: 'x', limit: 3, at: new Date(NOW) })).toEqual({
			taken: true,
		});
		const [row] = await PromotionalSmsCountModel.find({ 'sends.2': { $exists: true } })
			.lean()
			.exec();
		expect(JSON.stringify(row)).not.toContain('4901234567');
		// A day later the places are free again; a lower limit waits for as many as it takes.
		expect(await take('f', '2026-12-25T03:00:00.000Z')).toEqual({ taken: true });
		expect(await take('g', '2026-12-25T05:00:00.000Z')).toEqual({ taken: true });
		expect(await take('h', '2026-12-25T06:00:00.000Z', 1)).toEqual({
			taken: false,
			freeAt: '2026-12-26T05:00:00.000Z',
		});
	});
});

describe.runIf(hasMongoEnv())('release step 0110: the offer SMS hours settled (rs0)', () => {
	const hours = new MongoPromotionalSmsHoursRepository();
	/** The entries as they were first put in, word for word. */
	const first = JSON.parse(readFileSync(join(__dirname, 'fixtures/first-offer-sms-hours.json'), 'utf8')) as (Omit<
		PromotionalSmsHoursRule,
		'key'
	> & { _id: string })[];
	const start = async (change: (rows: typeof first) => typeof first = (rows) => rows) => {
		await PromotionalSmsHoursModel.deleteMany({}).exec();
		await CountryHolidayModel.deleteMany({}).exec();
		for (const row of change(structuredClone(first)))
			await insertRaw(PromotionalSmsHoursModel, { ...row, createdAt: new Date(NOW) });
	};
	const byKey = (rules: PromotionalSmsHoursRule[]) => [...rules].sort((a, b) => (a.key < b.key ? -1 : 1));

	beforeAll(async () => {
		await connectMongo();
	});

	afterAll(async () => {
		await PromotionalSmsHoursModel.deleteMany({}).exec();
		await CountryHolidayModel.deleteMany({}).exec();
		await disconnectMongo();
	});

	it('brings the first entries to exactly what a new database starts with, and a second run changes nothing', async () => {
		await start();
		expect(await settleOfferSmsHours()).toBe(
			'29 entries brought up to date; added after them: IN-2026-12-25, SA-2027-ramadan, LK-2026-12-25; 4 starting entries and 123 public holidays added',
		);
		expect(byKey(await hours.list())).toEqual(byKey([...PROMOTIONAL_SMS_HOURS]));
		expect(await CountryHolidayModel.countDocuments({}).exec()).toBe(COUNTRY_HOLIDAYS.length);
		const before = await PromotionalSmsHoursModel.find({}).lean().exec();
		expect(await settleOfferSmsHours()).toBe(
			'0 entries brought up to date; none added after them; 0 starting entries and 0 public holidays added',
		);
		expect(await PromotionalSmsHoursModel.find({}).lean().exec()).toEqual(before);
	});

	it('leaves an entry a person changed as it is, with its country, and names it', async () => {
		await start((rows) =>
			rows
				.filter((row) => row._id !== 'KH-2026-12-24')
				.map((row) => (row._id === 'IN-2018-07-19' ? { ...row, note: 'Checked with MSG91' } : row)),
		);
		expect(await settleOfferSmsHours()).toBe(
			'27 entries brought up to date; added after them: SA-2027-ramadan, LK-2026-12-25; 5 starting entries and 123 public holidays added; left as a person changed them: IN-2018-07-19',
		);
		const rules = await hours.list();
		expect(rules.filter((one) => one.country === 'IN')).toMatchObject([
			{ key: 'IN-2018-07-19', to: null, note: 'Checked with MSG91', uncertain: true, basis: null },
		]);
		expect(smsHoursFingerprint({ ...(first[0] as PromotionalSmsHoursRule & { _id: string }) })).toHaveLength(16);
	});
});
