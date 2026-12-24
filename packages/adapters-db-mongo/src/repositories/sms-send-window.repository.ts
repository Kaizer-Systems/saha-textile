import { createHash } from 'node:crypto';

import { CountryHoliday, CountryTimeZones, PromotionalSmsHoursRule } from '@saha-textile/contracts';
import {
	type AddedCountryTimeZones,
	type CountryHolidaysRepository,
	type CountryTimeZonesRepository,
	type PromotionalSmsCountRepository,
	type PromotionalSmsHoursRepository,
	type PromotionalSmsTake,
	type SmsHoursPlan,
	StaleRevisionError,
	type StoredSmsHours,
	type TransactionContext,
} from '@saha-textile/core-domain';

import {
	CountryHolidayModel,
	type CountryHolidayDoc,
	CountryTimeZonesModel,
	type CountryTimeZonesDoc,
	PromotionalSmsCountModel,
	type PromotionalSmsCountDoc,
	PromotionalSmsHoursModel,
	type PromotionalSmsHoursDoc,
} from '../models/index';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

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

	async setAdded(row: AddedCountryTimeZones, now: string, context?: TransactionContext): Promise<boolean> {
		const values = { zones: row.zones, source: row.source, refreshedAt: new Date(now) };
		const session = sessionFrom(context);
		const written = await CountryTimeZonesModel.updateOne(
			{ _id: row.country, origin: 'added' },
			{ $set: values },
			{ session },
		).exec();
		if (written.matchedCount) return true;
		if (await CountryTimeZonesModel.exists({ _id: row.country }).session(session ?? null)) return false;
		await CountryTimeZonesModel.create([{ _id: row.country, ...values, origin: 'added', tzVersion: null }], {
			session,
		});
		return true;
	}
}

const toRule = (doc: PromotionalSmsHoursDoc): PromotionalSmsHoursRule =>
	PromotionalSmsHoursRule.parse({ ...doc, key: doc._id });

/**
 * The offer SMS sending hours, as dated rule data. The starting entries are added at start-up for a country with none
 * stored; a stored entry is never overwritten, so what was changed on the page stays. Every entry is checked as it is
 * read: a damaged one stops the read (nothing is sent) rather than let another entry's hours apply in its place.
 */
export class MongoPromotionalSmsHoursRepository implements PromotionalSmsHoursRepository {
	async list(): Promise<PromotionalSmsHoursRule[]> {
		return (await this.docs()).map(toRule);
	}

	async stored(): Promise<StoredSmsHours[]> {
		return (await this.docs()).map((doc) => ({
			rule: toRule(doc),
			addedAt: doc.createdAt.toISOString(),
			addedBy: doc.addedBy ?? null,
		}));
	}

	private docs(): Promise<PromotionalSmsHoursDoc[]> {
		return PromotionalSmsHoursModel.find().sort({ _id: 1 }).lean<PromotionalSmsHoursDoc[]>().exec();
	}

	async seed(rules: readonly PromotionalSmsHoursRule[]): Promise<number> {
		// Read and written in one transaction: two copies starting together add a country's entries once, and never only
		// some of them.
		return new MongoTransactionManager().withTransaction(async (context) => {
			const session = sessionFrom(context);
			const held = await PromotionalSmsHoursModel.find({}, { country: 1 }, { session }).lean().exec();
			const countries = new Set(held.map((doc) => doc.country));
			const missing = rules.filter((rule) => !countries.has(rule.country));
			const createdAt = new Date();
			await PromotionalSmsHoursModel.insertMany(
				missing.map(({ key, ...rule }) => ({ ...rule, _id: key, createdAt, addedBy: null })),
				{ session },
			);
			return missing.length;
		});
	}

	async save(
		{ rule, ends, removes }: Omit<SmsHoursPlan, 'problems'>,
		by: string,
		now: string,
		context: TransactionContext,
	): Promise<void> {
		const session = sessionFrom(context);
		const { key, ...values } = rule;
		const stale = () => new StaleRevisionError('offer SMS hours', key);
		if (removes) {
			const { deletedCount } = await PromotionalSmsHoursModel.deleteOne({ _id: removes }, { session }).exec();
			if (!deletedCount) throw stale();
		}
		for (const end of ends) {
			const { matchedCount } = await PromotionalSmsHoursModel.updateOne(
				{ _id: end.key, to: end.was },
				{ $set: { to: end.to } },
				{ session },
			).exec();
			if (!matchedCount) throw stale();
		}
		if (await PromotionalSmsHoursModel.countDocuments({ _id: key }, { session }).exec()) throw stale();
		await PromotionalSmsHoursModel.create([{ ...values, _id: key, createdAt: new Date(now), addedBy: by }], {
			session,
		});
	}
}

const toHoliday = (doc: CountryHolidayDoc): CountryHoliday => CountryHoliday.parse(doc);

/** Each country's public holidays, read for the entries that allow nothing on them. */
export class MongoCountryHolidaysRepository implements CountryHolidaysRepository {
	async holidaysOf(country: string): Promise<CountryHoliday[]> {
		return this.holidaysIn([country]);
	}

	async holidaysIn(countries: readonly string[]): Promise<CountryHoliday[]> {
		const docs = await CountryHolidayModel.find({ country: { $in: [...countries] } })
			.sort({ country: 1, date: 1 })
			.lean<CountryHolidayDoc[]>()
			.exec();
		return docs.map(toHoliday);
	}

	async seed(holidays: readonly CountryHoliday[]): Promise<number> {
		const yearOf = (one: Pick<CountryHoliday, 'country' | 'date'>) => `${one.country}:${one.date.slice(0, 4)}`;
		// In one transaction, so a year is never left with only some of its dates (it would then be left alone).
		return new MongoTransactionManager().withTransaction(async (context) => {
			const session = sessionFrom(context);
			const countries = [...new Set(holidays.map((one) => one.country))];
			const held = await CountryHolidayModel.find(
				{ country: { $in: countries } },
				{ country: 1, date: 1 },
				{ session },
			)
				.lean()
				.exec();
			const years = new Set(held.map(yearOf));
			const missing = holidays.filter((one) => !years.has(yearOf(one)));
			await CountryHolidayModel.insertMany(
				missing.map((one) => ({ ...one, _id: `${one.country}:${one.date}` })),
				{ session },
			);
			return missing.length;
		});
	}
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Promotional SMS counted per number, for the countries that limit them in 24 hours. */
export class MongoPromotionalSmsCountRepository implements PromotionalSmsCountRepository {
	async take(sms: { mobile: string; key: string; limit: number; at: Date }): Promise<PromotionalSmsTake> {
		const { key, limit, at } = sms;
		// One write on one row: two copies taking the last place at the same moment are put one after the other.
		const row = await PromotionalSmsCountModel.findOneAndUpdate(
			{ _id: createHash('sha256').update(sms.mobile).digest('hex') },
			[
				{
					$set: {
						sends: {
							$filter: {
								input: { $ifNull: ['$sends', []] },
								cond: { $gt: ['$$this.at', new Date(at.getTime() - DAY_MS)] },
							},
						},
						expiresAt: new Date(at.getTime() + DAY_MS),
					},
				},
				{
					$set: {
						sends: {
							$cond: [
								{
									$or: [
										{ $in: [{ $literal: key }, '$sends.key'] },
										{ $gte: [{ $size: '$sends' }, limit] },
									],
								},
								'$sends',
								{ $concatArrays: ['$sends', [{ key: { $literal: key }, at }]] },
							],
						},
					},
				},
			],
			{ upsert: true, returnDocument: 'after', updatePipeline: true },
		)
			.lean<PromotionalSmsCountDoc>()
			.exec();
		const sends = row.sends;
		if (sends.some((send) => send.key === key)) return { taken: true };
		// The place that comes free first: the oldest SMS that still counts against the limit.
		const times = sends.map((send) => send.at.getTime()).sort((a, b) => a - b);
		return { taken: false, freeAt: new Date((times[times.length - limit] as number) + DAY_MS).toISOString() };
	}
}
