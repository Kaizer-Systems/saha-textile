import { Module } from '@nestjs/common';

import { AddressesModule } from '../addresses/addresses.module';
import { APP_CONFIG } from '../config/app-config';
import { EMPLOYEE_REPOSITORY } from '../infra/tokens';
import { employeeStoreFor } from '../payroll/employee-store';
import { AdminBellController } from './admin-bell.controller';
import { AdminCustomersController } from './admin-customers.controller';
import { AdminCustomersService } from './admin-customers.service';
import { AdminNotificationsController } from './admin-notifications.controller';
import { AdminNotificationsService } from './admin-notifications.service';
import { NotificationPlanRound } from './notification-plan-round';
import { AdminUsersController } from './admin-users.controller';
import { AdminUsersService } from './admin-users.service';
import { AuditLogsController } from './audit-logs.controller';
import { AuditLogsService } from './audit-logs.service';
import { AdminDashboardController } from './admin-dashboard.controller';
import { AdminDashboardService } from './admin-dashboard.service';
import { CustomerLifecycleService } from './customer-lifecycle.service';
import { PermissionsController } from './permissions.controller';
import { RolesController } from './roles.controller';
import { RolesService } from './roles.service';

/**
 * Administrative surfaces that manage authority itself and Customer CRM.
 *
 * Kept apart from `AuthModule`, which owns session lifecycle. Signing in and deciding who may
 * grant a permission are different concerns with different blast radii, and putting the
 * privilege-editing routes beside the login routes would blur that.
 */
@Module({
	// The address book's checks, for the older add and change routes of `admin/customers/:customerId/addresses`.
	imports: [AddressesModule],
	controllers: [
		RolesController,
		AdminBellController,
		AdminUsersController,
		AdminCustomersController,
		AdminNotificationsController,
		PermissionsController,
		AuditLogsController,
		AdminDashboardController,
	],
	providers: [
		RolesService,
		AdminUsersService,
		AdminCustomersService,
		CustomerLifecycleService,
		AdminNotificationsService,
		NotificationPlanRound,
		AuditLogsService,
		// Payfix (REQUEST-24): the audit trail names the employees its records are about (the store payroll provides).
		{ provide: EMPLOYEE_REPOSITORY, inject: [APP_CONFIG], useFactory: employeeStoreFor },
		AdminDashboardService,
	],
	exports: [RolesService, AdminUsersService, AdminCustomersService, AdminNotificationsService, AuditLogsService],
})
export class AdminModule {}
