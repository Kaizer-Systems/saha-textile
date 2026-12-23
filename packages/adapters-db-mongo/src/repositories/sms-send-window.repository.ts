import { CountryHoliday, CountryTimeZones, PromotionalSmsHoursRule } from '@saha-textile/contracts';
import type {
	AddedCountryTimeZones,
	CountryHolidaysRepository,
	CountryTimeZonesRepository,
	PromotionalSmsHoursRepository,
} from '@saha-textile/core-domain';

import {
	CountryHolidayModel,
	type CountryHolidayDoc,
	CountryTimeZonesModel,
	type CountryTimeZonesDoc,
	PromotionalSmsHoursModel,
	type PromotionalSmsHoursDoc,
} from '../models/index';

const toZones = (doc: CountryTimeZonesDoc): CountryTimeZones =>
	CountryTimeZones.parse({
		country: doc._id,
		zones: doc.zones,
		origin: doc.origin,
		tzVersion: doc.tzVersion,
		source: doc.source,
		refreshedAt: doc.refreshedAt.toISOString(),
	});

/**
 * Each country's IANA time zones. Loading the tz data writes only what is missing or older, so every copy may load it at
 * every start: a second load, or a copy with older tz data, changes nothing.
 */
export class MongoCountryTimeZonesRepository implements CountryTimeZonesRepository {
	async zonesOf(countries: readonly string[]): Promise<CountryTimeZones[]> {
		if (!countries.length) return [];
		const docs = await CountryTimeZonesModel.find({ _id: { $in: [...countries] } })
			.sort({ _id: 1 })
			.lean<CountryTimeZonesDoc[]>()
			.exec();
		return docs.map(toZones);
	}

	async refreshFromTz(
		version: string,
		source: string,
		countries: readonly { country: string; zones: string[] }[],
		now: string,
	): Promise<number> {
		// No country at all means the tz data could not be read: keep the table as it is rather than empty it.
		if (!countries.length) return 0;
		const values = (zones: string[]) => ({
			zones,
			origin: 'tz',
			tzVersion: version,
			source,
			refreshedAt: new Date(now),
		});
		const written = await CountryTimeZonesModel.bulkWrite(
			countries.flatMap(({ country, zones }) => [
				// A country with no row gets one (the server retries an upsert that meets the key in a race).
				{ updateOne: { filter: { _id: country }, update: { $setOnInsert: values(zones) }, upsert: true } },
				// A tz row of an older version is replaced; an added row, or one as new or newer, is left as it is.
				{
					updateOne: {
						filter: { _id: country, origin: 'tz', tzVersion: { $lt: version } },
						update: { $set: values(zones) },
					},
				},
			]),
			{ ordered: false },
		);
		const removed = await CountryTimeZonesModel.deleteMany({
			origin: 'tz',
			tzVersion: { $lt: version },
			_id: { $nin: countries.map((row) => row.country) },
		}).exec();
		return written.upsertedCount + written.modifiedCount + removed.deletedCount;
	}

	async addMissing(rows: readonly AddedCountryTimeZones[], now: string): Promise<number> {
		if (!rows.length) return 0;
		const written = await CountryTimeZonesModel.bulkWrite(
			rows.map((row) => ({
				updateOne: {
					filter: { _id: row.country },
					update: {
						$setOnInsert: {
							zones: row.zones,
							origin: 'added',
							tzVersion: null,
							source: row.source,
							refreshedAt: new Date(now),
						},
					},
					upsert: true,
				},
			})),
			{ ordered: false },
		);
		return written.upsertedCount;
	}
}

const toRule = (doc: PromotionalSmsHoursDoc): PromotionalSmsHoursRule =>
	PromotionalSmsHoursRule.parse({
		key: doc._id,
		country: doc.country,
		from: doc.from,
		to: doc.to,
		windows: doc.windows,
		noPublicHolidays: doc.noPublicHolidays,
		uncertain: doc.uncertain,
		note: doc.note,
		source: doc.source,
	});

/**
 * The offer SMS sending hours, as dated rule data. The starting entries are added at start-up where their key is not
 * stored yet; a stored entry is never overwritten, so an edit made here stays. Every entry is checked as it is read: a
 * damaged one stops the read (nothing is sent) rather than let another entry's hours apply in its place.
 */
export class MongoPromotionalSmsHoursRepository implements PromotionalSmsHoursRepository {
	async list(): Promise<PromotionalSmsHoursRule[]> {
		const docs = await PromotionalSmsHoursModel.find().sort({ _id: 1 }).lean<PromotionalSmsHoursDoc[]>().exec();
		return docs.map(toRule);
	}

	async seed(rules: readonly PromotionalSmsHoursRule[]): Promise<number> {
		if (!rules.length) return 0;
		const createdAt = new Date();
		const written = await PromotionalSmsHoursModel.bulkWrite(
			rules.map(({ key, ...rule }) => ({
				updateOne: { filter: { _id: key }, update: { $setOnInsert: { ...rule, createdAt } }, upsert: true },
			})),
			{ ordered: false },
		);
		return written.upsertedCount;
	}
}

/** Each country's public holidays, read for the entries that allow nothing on them; empty until entered. */
export class MongoCountryHolidaysRepository implements CountryHolidaysRepository {
	async holidaysOf(country: string): Promise<CountryHoliday[]> {
		const docs = await CountryHolidayModel.find({ country }).sort({ date: 1 }).lean<CountryHolidayDoc[]>().exec();
		return docs.map((doc) =>
			CountryHoliday.parse({ country: doc.country, date: doc.date, name: doc.name, source: doc.source }),
		);
	}
}
