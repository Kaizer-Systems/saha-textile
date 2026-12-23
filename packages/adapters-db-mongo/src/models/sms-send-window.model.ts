import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';

/**
 * The offer SMS sending window's data (owner, 24 Dec 2026): each country's IANA time zones, the sending hours as dated
 * rule data, and each country's public holidays. All are data, never code: the zones are loaded from the tz data Node
 * ships and reloaded when its version changes; the hours start from the rule data in core and are read at every send;
 * the holidays are empty until they are entered.
 */

/** One country's zones (`countryTimeZones`), keyed by its ISO code. */
export interface CountryTimeZonesDoc {
	_id: string;
	zones: string[];
	/** `tz` (loaded from the tz data, replaced by a newer version) or `added` (kept as it is by every refresh). */
	origin: string;
	tzVersion: string | null;
	source: string;
	refreshedAt: Date;
}

const CountryTimeZonesSchema = new Schema<CountryTimeZonesDoc>(
	{
		_id: { type: String, required: true },
		zones: { type: [String], required: true },
		origin: { type: String, enum: ['tz', 'added'], required: true },
		tzVersion: { type: String, default: null },
		source: { type: String, required: true },
		refreshedAt: { type: Date, required: true },
	},
	{ collection: COLLECTION_NAMES.CountryTimeZones, versionKey: false },
);

export const CountryTimeZonesModel: Model<CountryTimeZonesDoc> =
	(models.CountryTimeZones as Model<CountryTimeZonesDoc>) ??
	model<CountryTimeZonesDoc>('CountryTimeZones', CountryTimeZonesSchema);

/** One entry of the sending hours (`promotionalSmsHours`), keyed by the entry's own key. Dates are local dates. */
export interface PromotionalSmsHoursDoc {
	_id: string;
	country: string | null;
	from: string;
	to: string | null;
	windows: { days: number[]; startMinute: number; endMinute: number }[];
	noPublicHolidays: boolean;
	uncertain: boolean;
	note: string;
	source: string;
	createdAt: Date;
}

const PromotionalSmsHoursSchema = new Schema<PromotionalSmsHoursDoc>(
	{
		_id: { type: String, required: true },
		country: { type: String, default: null },
		from: { type: String, required: true },
		to: { type: String, default: null },
		windows: {
			type: [
				new Schema(
					{
						days: { type: [Number], required: true },
						startMinute: { type: Number, required: true },
						endMinute: { type: Number, required: true },
					},
					{ _id: false },
				),
			],
			required: true,
		},
		noPublicHolidays: { type: Boolean, default: false },
		uncertain: { type: Boolean, default: false },
		note: { type: String, default: '' },
		source: { type: String, required: true },
		createdAt: { type: Date, required: true },
	},
	{ collection: COLLECTION_NAMES.PromotionalSmsHours, versionKey: false },
);

export const PromotionalSmsHoursModel: Model<PromotionalSmsHoursDoc> =
	(models.PromotionalSmsHours as Model<PromotionalSmsHoursDoc>) ??
	model<PromotionalSmsHoursDoc>('PromotionalSmsHours', PromotionalSmsHoursSchema);

/** One public holiday of a country (`countryHolidays`), keyed `<country>:<date>`, so a date is listed once. */
export interface CountryHolidayDoc {
	_id: string;
	country: string;
	date: string;
	name: string;
	source: string;
}

const CountryHolidaySchema = new Schema<CountryHolidayDoc>(
	{
		_id: { type: String, required: true },
		country: { type: String, required: true },
		date: { type: String, required: true },
		name: { type: String, required: true },
		source: { type: String, required: true },
	},
	{ collection: COLLECTION_NAMES.CountryHoliday, versionKey: false },
);
/** The read: one country's holidays in date order. */
CountryHolidaySchema.index({ country: 1, date: 1 });

export const CountryHolidayModel: Model<CountryHolidayDoc> =
	(models.CountryHoliday as Model<CountryHolidayDoc>) ??
	model<CountryHolidayDoc>('CountryHoliday', CountryHolidaySchema);
