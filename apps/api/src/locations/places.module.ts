import { Module } from '@nestjs/common';
import { MongoEDocRepository } from '@saha-textile/adapters-db-mongo';

import { APP_CONFIG } from '../config/app-config';
import { EDOC_REPOSITORY, EMPLOYEE_REPOSITORY } from '../infra/tokens';
import { employeeStoreFor } from '../payroll/employee-store';
import { PlaceResolvers } from './place-resolvers';

/**
 * The resolvers the place guard and the date rules ask for a record's location. They stand on a module apart from
 * `LocationsModule`, whose saves ask the date rules about a day. Two of the stores they read are bound by their own
 * modules rather than for everyone (e-documents, employees), so they are bound here the same way those modules bind them.
 */
@Module({
	providers: [
		PlaceResolvers,
		{ provide: EDOC_REPOSITORY, useClass: MongoEDocRepository },
		{ provide: EMPLOYEE_REPOSITORY, inject: [APP_CONFIG], useFactory: employeeStoreFor },
	],
	exports: [PlaceResolvers],
})
export class PlacesModule {}
