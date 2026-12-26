import { createHash } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import type { CountryListResponse } from '@saha-textile/contracts';
import { type GeoDataPort, type PhoneNumbersPort, countryLists } from '@saha-textile/core-domain';

import { GEO_DATA_PORT, PHONE_NUMBERS_PORT } from '../infra/tokens';
import { CountryOffer } from './country-offer';

/**
 * The one list behind every country and phone-code dropdown of the shop and the admin: the shop's country data minus
 * Settings › Countries we don't offer (owner, 24 Dec 2026).
 *
 * Made again for each request, which takes under a millisecond: the country data and `CountryOffer` are both in memory,
 * so this list is never older than they are. The version is a hash of the list, so every copy gives the same one for the
 * same data.
 */
@Injectable()
export class CountryListService {
	constructor(
		@Inject(GEO_DATA_PORT) private readonly geo: GeoDataPort,
		@Inject(PHONE_NUMBERS_PORT) private readonly phones: PhoneNumbersPort,
		@Inject(CountryOffer) private readonly offer: CountryOffer,
	) {}

	async list(): Promise<CountryListResponse> {
		const lists = countryLists(await this.geo.countries(), await this.offer.listed(), this.phones);
		const version = createHash('sha256').update(JSON.stringify(lists)).digest('hex').slice(0, 16);
		return { version, ...lists };
	}
}
