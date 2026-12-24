import { Controller, Get, Header, Inject, NotFoundException, Param, UseInterceptors } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CountryListResponse, type GeoCountryDetail, type PinLookup } from '@saha-textile/contracts';
import type { GeoDataPort } from '@saha-textile/core-domain';

import { Public } from '../auth/session.guard';
import { CatalogEtagInterceptor } from '../catalog/catalog-etag.interceptor';
import { Returns } from '../common/returns.decorator';
import { CountryListService } from '../countries/country-list.service';
import { GEO_DATA_PORT } from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';

/**
 * Country, State and phone data for every address form (shop account, admin customer page, both
 * checkouts; owner decision `DEC-ADDRESS`). Public: it is the same for everyone and holds nothing personal. One
 * country and a PIN are reference data, so they are cacheable for a day, and answer for a country not offered too: a
 * saved address there still shows its State.
 */
@ApiTags(API_TAGS.checkout)
@Controller('geo')
export class GeoController {
	constructor(
		@Inject(GEO_DATA_PORT) private readonly geo: GeoDataPort,
		@Inject(CountryListService) private readonly lists: CountryListService,
	) {}

	/**
	 * The one list every country and phone-code dropdown reads. The browser asks again on each page load and gets a 304
	 * while nothing changed, so a change on Settings › Countries we don't offer shows on the next page load.
	 */
	@Get('countries')
	@Public()
	@Header('Cache-Control', 'no-cache')
	@UseInterceptors(CatalogEtagInterceptor)
	@Returns(CountryListResponse)
	@ApiOperation({
		operationId: 'listGeoCountries',
		summary: 'The countries the shop offers with their phone codes, those it does not, and the list’s version',
	})
	countries(): Promise<CountryListResponse> {
		return this.lists.list();
	}

	@Get('countries/:code')
	@Public()
	@Header('Cache-Control', 'public, max-age=86400')
	@ApiOperation({ operationId: 'getGeoCountry', summary: 'One country with its States or regions' })
	async country(@Param('code') code: string): Promise<GeoCountryDetail> {
		const country = await this.geo.country(code);
		if (!country) throw new NotFoundException('Unknown country');
		return country;
	}

	@Get('pin/:pin')
	@Public()
	@Header('Cache-Control', 'public, max-age=86400')
	@ApiOperation({
		operationId: 'lookupPin',
		summary: 'What an Indian PIN code tells an address form (null until the PIN directory is loaded)',
	})
	pin(@Param('pin') pin: string): Promise<PinLookup | null> {
		return this.geo.pin(pin);
	}
}
