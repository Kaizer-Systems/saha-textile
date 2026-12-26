import { Module } from '@nestjs/common';

import { GeoModule } from '../geo/geo.module';
import { CountriesNotOfferedController } from './countries-not-offered.controller';
import { CountriesNotOfferedService } from './countries-not-offered.service';
import { CountryNamesJob } from './country-names.job';

/**
 * Settings › Countries we don't offer. The list as the checks read it (`CountryOffer`) lives with the persistence
 * bindings, so every module asks it; the lists the dropdowns read come from the geo module (`GET /geo/countries`).
 */
@Module({
	imports: [GeoModule],
	controllers: [CountriesNotOfferedController],
	providers: [CountriesNotOfferedService, CountryNamesJob],
})
export class CountriesModule {}
