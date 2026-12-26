import { SmsHoursBasis } from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';

/**
 * The offer SMS sending window's data (owner, 24 Dec 2026): each country's IANA time zones, the sending hours as dated
 * rule data, and each country's public holidays. All are data, never code: the zones are loaded from the tz data Node
 * ships and reloaded when its version changes; the hours and the holiday lists start from the rule data in core and are
 * read at every send; Settings › Offer SMS hours shows them and adds new hours.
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

interface SendingWindowDoc {
	days: number[];
	startMinute: number;
	endMinute: number;
}

/**
 * One entry of the sending hours (`promotionalSmsHours`), keyed by the entry's own key. Dates are local dates. `windows`
 * is a copy, kept as issued on purpose: what we sent by the entry on the day it was written (`allowed` cut to the default
 * of that day). The send works it out again from `allowed`; the release before `allowed` reads `windows`.
 */
export interface PromotionalSmsHoursDoc {
	_id: string;
	country: string | null;
	from: string;
	to: string | null;
	windows: SendingWindowDoc[];
	/** What the country's own rules allow; absent on entries written before 24 Dec 2026's page. */
	allowed?: SendingWindowDoc[] | null;
	noPublicHolidays: boolean;
	uncertain: boolean;
	note: string;
	source: string;
	basis?: string | null;
	ruleSince?: string | null;
	sourceTitle?: string | null;
	sourceDate?: string | null;
	sourceLink?: string | null;
	/** Hours for these dates only, over the year-round entry; its name, or empty. */
	season?: string | null;
	/** Set by law: only the Administrator role adds an entry for this country. */
	locked?: boolean;
	/** At most this many promotional SMS a number in 24 hours. */
	dailyLimit?: number | null;
	createdAt: Date;
	/** The admin who added it; null for the starting data. */
	addedBy?: string | null;
}

const sendingWindows = () => [
	new Schema<SendingWindowDoc>(
		{
			days: { type: [Number], required: true },
			startMinute: { type: Number, required: true },
			endMinute: { type: Number, required: true },
		},
		{ _id: false },
	),
];

const PromotionalSmsHoursSchema = new Schema<PromotionalSmsHoursDoc>(
	{
		_id: { type: String, required: true },
		country: { type: String, default: null },
		from: { type: String, required: true },
		to: { type: String, default: null },
		windows: { type: sendingWindows(), required: true },
		allowed: { type: sendingWindows(), default: null },
		noPublicHolidays: { type: Boolean, default: false },
		uncertain: { type: Boolean, default: false },
		note: { type: String, default: '' },
		source: { type: String, required: true },
		basis: { type: String, enum: [...SmsHoursBasis.options, null], default: null },
		ruleSince: { type: String, default: null },
		sourceTitle: { type: String, default: null },
		sourceDate: { type: String, default: null },
		sourceLink: { type: String, default: null },
		season: { type: String, default: null },
		locked: { type: Boolean, default: false },
		dailyLimit: { type: Number, default: null },
		createdAt: { type: Date, required: true },
		addedBy: { type: String, default: null },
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
	/** Depends on the moon: may move by a day. */
	expected?: boolean;
}

const CountryHolidaySchema = new Schema<CountryHolidayDoc>(
	{
		_id: { type: String, required: true },
		country: { type: String, required: true },
		date: { type: String, required: true },
		name: { type: String, required: true },
		source: { type: String, required: true },
		expected: { type: Boolean, default: false },
	},
	{ collection: COLLECTION_NAMES.CountryHoliday, versionKey: false },
);
/** The read: one country's holidays in date order. */
CountryHolidaySchema.index({ country: 1, date: 1 });

export const CountryHolidayModel: Model<CountryHolidayDoc> =
	(models.CountryHoliday as Model<CountryHolidayDoc>) ??
	model<CountryHolidayDoc>('CountryHoliday', CountryHolidaySchema);

/**
 * The promotional SMS one number was sent in the last 24 hours (`promotionalSmsCounts`), for the countries that limit
 * them (Vietnam, Bangladesh). Keyed by a one-way hash of the number, as the message outbox keeps it: never the number
 * itself. A row is gone a day after its last SMS.
 */
export interface PromotionalSmsCountDoc {
	_id: string;
	/** Each SMS counted: the send's own key (once each) and when. */
	sends: { key: string; at: Date }[];
	expiresAt: Date;
}

const PromotionalSmsCountSchema = new Schema<PromotionalSmsCountDoc>(
	{
		_id: { type: String, required: true },
		sends: {
			type: [
				new Schema(
					{ key: { type: String, required: true }, at: { type: Date, required: true } },
					{ _id: false },
				),
			],
			required: true,
		},
		expiresAt: { type: Date, required: true },
	},
	{ collection: COLLECTION_NAMES.PromotionalSmsCount, versionKey: false },
);
PromotionalSmsCountSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const PromotionalSmsCountModel: Model<PromotionalSmsCountDoc> =
	(models.PromotionalSmsCount as Model<PromotionalSmsCountDoc>) ??
	model<PromotionalSmsCountDoc>('PromotionalSmsCount', PromotionalSmsCountSchema);
