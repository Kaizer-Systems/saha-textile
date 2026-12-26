import type { PhoneCountryPort, TimeZoneDataPort } from '@saha-textile/core-domain';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

/**
 * The country of a mobile number, from libphonenumber's full data (owner, 24 Dec 2026: offer SMS go to each number in
 * its own country's sending window).
 *
 * A calling code several countries share is told apart by the number's own digits: +1 by its area code (the USA, Canada
 * and each Caribbean country), +44 (the UK, Guernsey, Jersey, the Isle of Man), +7 (Russia, Kazakhstan). A number whose
 * digits fit no country of its code (not a real number) counts as the code's main country in that data (the USA for
 * +1, the UK for +44, Russia for +7), so it still gets a window rather than none. A non-geographic code (+800) has no
 * country.
 */
export class LibphonenumberPhoneCountry implements PhoneCountryPort {
	countryOf(mobile: string): string | null {
		const parsed = parsePhoneNumberFromString(mobile.replace(/[\s-]/g, ''));
		if (!parsed) return null;
		return parsed.country ?? parsed.getPossibleCountries()[0] ?? null;
	}
}

/**
 * `Intl.Locale` with the time zones of its region (Node 24's ICU; not yet in TypeScript's ES2023 library). It answers
 * undefined only for a locale with no region; every locale asked here has one, so it is always a list.
 */
interface LocaleWithZones {
	readonly region?: string;
	getTimeZones(): string[];
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** What the running Node ships: its tz data and ICU versions. */
export interface TimeZoneVersions {
	tz?: string;
	icu?: string;
	node?: string;
}

/**
 * Every country and its IANA time zones, from the tz data inside Node's ICU (the same data `Intl` reads at the send, so
 * daylight saving and the zone list always agree). Each two-letter region ICU knows as a current country is asked for
 * its zones; old codes it maps to another (UK → GB, SU → RU) and regions with no zone are left out. The version is the
 * tz data's own (`2026b`), so the table is reloaded when Node brings newer data.
 */
export class IntlTimeZoneData implements TimeZoneDataPort {
	constructor(private readonly versions: TimeZoneVersions = process.versions) {}

	countryZones(): ReturnType<TimeZoneDataPort['countryZones']> {
		const countries: { country: string; zones: string[] }[] = [];
		for (const first of LETTERS) {
			for (const second of LETTERS) {
				const code = `${first}${second}`;
				const locale = new Intl.Locale(`und-${code}`) as unknown as LocaleWithZones;
				const zones = locale.getTimeZones();
				if (locale.region === code && zones.length) countries.push({ country: code, zones });
			}
		}
		const version = this.versions.tz ?? `icu-${this.versions.icu ?? 'unknown'}`;
		return {
			version,
			source: `IANA tz data ${version} in ICU ${this.versions.icu ?? 'unknown'} (Node ${this.versions.node ?? 'unknown'})`,
			countries,
		};
	}
}
