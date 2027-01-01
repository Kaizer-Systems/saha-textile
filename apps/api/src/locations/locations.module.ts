import { Module } from '@nestjs/common';
import { MongoEDocRepository } from '@saha-textile/adapters-db-mongo';

import { APP_CONFIG } from '../config/app-config';
import { DetailChangesModule } from '../details/detail-changes.module';
import { EDOC_REPOSITORY, EMPLOYEE_REPOSITORY } from '../infra/tokens';
import { employeeStoreFor } from '../payroll/employee-store';
import { LocationsController, MyLocationController } from './locations.controller';
import { LocationsService } from './locations.service';
import { PlaceResolvers } from './place-resolvers';

/**
 * Locations and who works where (accounts brief K, L), and the resolvers the place guard asks for a record's
 * location. Two of the stores the resolvers read are bound by their own modules rather than for everyone (e-documents,
 * employees), so they are bound here the same way those modules bind them.
 */
@Module({
	imports: [DetailChangesModule],
	controllers: [LocationsController, MyLocationController],
	providers: [
		LocationsService,
		PlaceResolvers,
		{ provide: EDOC_REPOSITORY, useClass: MongoEDocRepository },
		{ provide: EMPLOYEE_REPOSITORY, inject: [APP_CONFIG], useFactory: employeeStoreFor },
	],
	exports: [LocationsService, PlaceResolvers],
})
export class LocationsModule {}
