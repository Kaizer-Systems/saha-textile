import { BadRequestException } from '@nestjs/common';
import { COUNTRY_NOT_OFFERED, type CountryNotOfferedRecord } from '@saha-textile/contracts';
import {
	type AddressCountries,
	type AddressCountryRefusal,
	type CountryNotOfferedRepository,
	type MobileCountryCheck,
	type NotOfferedCountry,
	type PhoneNumbersPort,
	addressCountriesNotOffered,
	countryNotOfferedOf,
} from '@saha-textile/core-domain';

import type { CodedRefusalIssue } from '../common/coded-refusal';
import { type ChangeSignals, type SignalledCache, SignalledValue } from '../infra/cluster/change-signals';

/** The change record every API copy follows for Settings › Countries we don't offer. */
export const COUNTRIES_NOT_OFFERED_TOPIC = 'countries-not-offered';
/** The longest a copy (or the worker) keeps an old list, even if every change signal were lost. */
export const COUNTRIES_NOT_OFFERED_MAX_AGE_MS = 30_000;

/** "We don't offer <country>." on the box that names it. Each screen puts the country's name in its own language. */
export const notOfferedIssue = (country: NotOfferedCountry, path: string): CodedRefusalIssue => ({
	path,
	message: `We don’t offer ${country.name}.`,
	code: COUNTRY_NOT_OFFERED,
	params: { country: country.name, countryCode: country.code },
});

/**
 * The countries we don't offer (Settings, owner 24 Dec 2026) as the server's checks read them: sign-up, profile, Add
 * customer, addresses, checkout, gift cards, suppliers and every SMS. Kept in memory: a change saved in one API copy
 * raises the change record `countries-not-offered` and every copy reads the list again; the worker, which follows no
 * signals, reads it again after `COUNTRIES_NOT_OFFERED_MAX_AGE_MS`. A read that fails is passed on: nothing is let through
 * unchecked, and what asks needs the same database anyway.
 *
 * Bound in the persistence module by a factory, and injected everywhere by this class.
 */
export class CountryOffer implements MobileCountryCheck {
	private readonly rows: SignalledCache<CountryNotOfferedRecord[]>;

	constructor(
		repository: Pick<CountryNotOfferedRepository, 'listed'>,
		private readonly phones: PhoneNumbersPort,
		signals: ChangeSignals | null = null,
	) {
		const read = () => repository.listed();
		this.rows = signals
			? signals.cache(COUNTRIES_NOT_OFFERED_TOPIC, read, { maxAgeMs: COUNTRIES_NOT_OFFERED_MAX_AGE_MS })
			: new SignalledValue(read, COUNTRIES_NOT_OFFERED_MAX_AGE_MS);
	}

	/** The listed countries. */
	listed(): Promise<readonly CountryNotOfferedRecord[]> {
		return this.rows.get();
	}

	async notOfferedCountryOf(mobile: string): Promise<NotOfferedCountry | null> {
		return countryNotOfferedOf(mobile, await this.listed(), this.phones);
	}

	/** Refuses a mobile number of a listed country, unless it is the country the record already has (`saved`). */
	async refuseMobile(mobile: string, path: string, saved: string | null = null): Promise<void> {
		const country = await this.notOfferedCountryOf(mobile);
		if (!country) return;
		if (saved && (await this.notOfferedCountryOf(saved))?.code === country.code) return;
		throw notOffered([notOfferedIssue(country, path)]);
	}

	/** Refuses a listed country picked for something new, unless it is the one the record already has. */
	async refuseCountry(code: string | undefined, path: string, saved?: string): Promise<void> {
		if (!code || code === saved) return;
		const country = (await this.listed()).find((row) => row.code === code);
		if (country) throw notOffered([notOfferedIssue(country, path)]);
	}

	/** Refuses an address naming a listed country; `kept` is what an order's address already says. */
	async refuseAddress(address: AddressCountries, kept: AddressCountries | null = null): Promise<void> {
		const refusals: AddressCountryRefusal[] = addressCountriesNotOffered(
			address,
			kept,
			await this.listed(),
			this.phones,
		);
		if (refusals.length) throw notOffered(refusals.map(({ country, field }) => notOfferedIssue(country, field)));
	}
}

const notOffered = (issues: CodedRefusalIssue[]) => new BadRequestException({ message: 'Validation failed', issues });
