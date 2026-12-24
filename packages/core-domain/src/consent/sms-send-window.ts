import type { HeldOfferSmsDrop, PromotionalSmsHoursRule, SmsPlace } from '@saha-textile/contracts';

import type {
	AddedCountryTimeZones,
	CountryHolidaysRepository,
	CountryTimeZonesRepository,
	PhoneCountryPort,
	PromotionalSmsHoursRepository,
} from '../ports/sms-send-window.port';
import {
	type PromotionalWindowOpening,
	ZoneClocks,
	nextPromotionalWindow,
	promotionalHoursOn,
	promotionalWindowOpen,
} from '../templates/promotional-hours';

/**
 * Countries the tz data has no zone row for, with the zone their clocks keep (IANA `zone.tab` / `zone1970.tab`
 * comments). Copied into `countryTimeZones` at start-up as `added` rows, which no refresh of the tz data overwrites;
 * a country the tz data later lists keeps the row it already has. Settings › Offer SMS hours shows such a zone and can
 * change it (owner, 24 Dec 2026, on Kosovo: "set it to some defaults based on research via your built page").
 */
export const COUNTRY_TIME_ZONE_ADDITIONS: readonly AddedCountryTimeZones[] = [
	{
		country: 'XK',
		zones: ['Europe/Belgrade'],
		source: 'IANA tz data has no zone row for Kosovo; it keeps Central European time with daylight saving, as Serbia does (Europe/Belgrade).',
	},
	{
		country: 'AC',
		zones: ['Atlantic/St_Helena'],
		source: 'IANA zone.tab: Atlantic/St_Helena covers St Helena, Ascension and Tristan da Cunha (UTC all year).',
	},
	{
		country: 'TA',
		zones: ['Atlantic/St_Helena'],
		source: 'IANA zone.tab: Atlantic/St_Helena covers St Helena, Ascension and Tristan da Cunha (UTC all year).',
	},
];

/** Where an offer SMS goes in a batch: due at a moment (now, when the window is open), or dropped with the reason. */
export type OfferSmsBatch =
	| { dueAt: Date; skippedDays: string[] }
	| { drop: Extract<HeldOfferSmsDrop, 'no_time_zone' | 'no_promotional_hours'> };

/** What a round reads besides the hours: the country of a number, its zones, its holidays. */
export interface SmsWindowSources {
	phones: PhoneCountryPort;
	zones: Pick<CountryTimeZonesRepository, 'zonesOf'>;
	holidays: Pick<CountryHolidaysRepository, 'holidaysOf'>;
}

/**
 * One piece of work's view of the sending window (a Publish, one run of the held-offer-sms job): the hours read once,
 * each country's zones and holidays read once, each zone's clock made once. Short-lived: a new piece of work starts a
 * new round, so an edit of the hours, zones or holidays applies from the next one.
 */
export class SmsWindowRound {
	private readonly places = new Map<string, SmsPlace>();
	private readonly holidays = new Map<string, ReadonlySet<string>>();
	private readonly openings = new Map<string, PromotionalWindowOpening>();
	private readonly clocks = new ZoneClocks();

	constructor(
		private readonly sources: SmsWindowSources,
		readonly rules: readonly PromotionalSmsHoursRule[],
	) {}

	/**
	 * The country of a mobile, from its calling code (and its area code where a code is shared: +1 tells the USA, Canada
	 * and each Caribbean country apart), and that country's zones from the table. No country or no zones: an empty place,
	 * which is never open.
	 */
	async placeOf(mobile: string): Promise<SmsPlace> {
		const country = this.sources.phones.countryOf(mobile);
		if (!country) return { country: null, timeZones: [] };
		const known = this.places.get(country);
		if (known) return known;
		const [[row], holidays] = await Promise.all([
			this.sources.zones.zonesOf([country]),
			this.sources.holidays.holidaysOf(country),
		]);
		const place = { country, timeZones: row?.zones ?? [] };
		this.places.set(country, place);
		this.holidays.set(country, new Set(holidays.map((holiday) => holiday.date)));
		return place;
	}

	/** The holidays of a place's country, as read for this round (none for a place this round did not find). */
	private holidaysOf(place: SmsPlace): ReadonlySet<string> | undefined {
		return place.country === null ? undefined : this.holidays.get(place.country);
	}

	/** Whether an offer SMS to this place may go at `at`. */
	isOpen(place: SmsPlace, at: Date): boolean {
		return promotionalWindowOpen(place, at, this.rules, this.clocks, this.holidaysOf(place));
	}

	/** When an offer SMS to this place may next go: `at` itself when open, else its window's next opening. */
	nextOpening(place: SmsPlace, at: Date): PromotionalWindowOpening {
		const key = `${place.country}|${place.timeZones.join(',')}|${at.getTime()}`;
		const known = this.openings.get(key);
		if (known) return known;
		const opening = nextPromotionalWindow(place, at, this.rules, this.clocks, this.holidaysOf(place));
		this.openings.set(key, opening);
		return opening;
	}

	/**
	 * How many promotional SMS a number of this place may get in 24 hours at `at` (Vietnam, Bangladesh: 3), by the hours
	 * in force there that day; null: no limit.
	 */
	dailyLimit(place: SmsPlace, at: Date): number | null {
		const [zone] = place.timeZones;
		const local = zone ? this.clocks.read(at, zone) : null;
		return local ? (promotionalHoursOn(place.country, local.date, this.rules)?.dailyLimit ?? null) : null;
	}

	/**
	 * The batch an offer SMS to this place goes in at `at`: due at once when its window is open, else at its next
	 * opening; dropped when no zone is known for it, or its window opens on no day searched.
	 */
	batchFor(place: SmsPlace, at: Date): OfferSmsBatch {
		if (!place.timeZones.length) return { drop: 'no_time_zone' };
		const opening = this.nextOpening(place, at);
		return opening.at ? { dueAt: opening.at, skippedDays: opening.skippedDays } : { drop: 'no_promotional_hours' };
	}
}

/**
 * The offer SMS sending window (owner, 24 Dec 2026): each country's own hours and weekdays cut to the default, India's
 * as set by law, every other country's by the default, all from the dated rule data in `promotionalSmsHours`; a country
 * with several zones only while it is inside the hours in all of them; the zones from `countryTimeZones`, daylight
 * saving from the tz data; the public holidays of an entry that allows nothing on them from `countryHolidays`.
 */
export class SmsSendWindow {
	constructor(
		private readonly sources: SmsWindowSources,
		private readonly hours: Pick<PromotionalSmsHoursRepository, 'list'>,
	) {}

	/** A new round: the hours read now. */
	async round(): Promise<SmsWindowRound> {
		return new SmsWindowRound(this.sources, await this.hours.list());
	}

	/** The provider's last check: whether an offer SMS to this mobile may be delivered at `at`. */
	async openFor(mobile: string, at: Date): Promise<boolean> {
		const round = await this.round();
		return round.isOpen(await round.placeOf(mobile), at);
	}
}
