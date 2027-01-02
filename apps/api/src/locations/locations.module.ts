import { Module } from '@nestjs/common';

import { APP_CONFIG } from '../config/app-config';
import { DetailChangesModule } from '../details/detail-changes.module';
import { EMPLOYEE_REPOSITORY } from '../infra/tokens';
import { employeeStoreFor } from '../payroll/employee-store';
import { LaterDetailsJob } from './later-details.job';
import { LocationsController, MyLocationController } from './locations.controller';
import { LocationsService } from './locations.service';
import { PlacesModule } from './places.module';

/**
 * Locations and who works where (accounts brief K, L), with the resolvers the place guard asks for a record's location.
 * The employees' store is bound by its own module rather than for everyone, so it is bound here the same way.
 */
@Module({
	imports: [DetailChangesModule, PlacesModule],
	controllers: [LocationsController, MyLocationController],
	providers: [
		LocationsService,
		LaterDetailsJob,
		{ provide: EMPLOYEE_REPOSITORY, inject: [APP_CONFIG], useFactory: employeeStoreFor },
	],
	exports: [LocationsService, PlacesModule],
})
export class LocationsModule {}
