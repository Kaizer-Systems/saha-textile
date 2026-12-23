import { Global, Module } from '@nestjs/common';
import {
	MongoAdminUserExtraPermissionRepository,
	MongoStaffIdReservationRepository,
} from '@saha-textile/adapters-db-mongo';

import { AccessService } from './access.service';
import { EXTRA_PERMISSION_REPOSITORY, STAFF_ID_RESERVATION_REPOSITORY } from './access.tokens';
import { PeoplePlacesService } from './people-places.service';
import { StaffIdService } from './staff-id.service';

/**
 * Who may do what, worked out in one place (Users and Roles, 23 Dec 2026). Global, because the session guard reads
 * it for every admin request and every module's "is this person an Administrator" belongs here. It also binds the
 * two stores the build added to their Mongo implementations.
 */
@Global()
@Module({
	providers: [
		{ provide: EXTRA_PERMISSION_REPOSITORY, useClass: MongoAdminUserExtraPermissionRepository },
		{ provide: STAFF_ID_RESERVATION_REPOSITORY, useClass: MongoStaffIdReservationRepository },
		AccessService,
		StaffIdService,
		PeoplePlacesService,
	],
	exports: [
		EXTRA_PERMISSION_REPOSITORY,
		STAFF_ID_RESERVATION_REPOSITORY,
		AccessService,
		StaffIdService,
		PeoplePlacesService,
	],
})
export class AccessModule {}
