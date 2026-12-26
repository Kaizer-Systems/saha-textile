import { Module } from '@nestjs/common';
import { MongoPayrollAdvanceRepository } from '@saha-textile/adapters-db-mongo';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { AuthModule } from '../auth/auth.module';
import { CompanyModule } from '../company/company.module';
import { APP_CONFIG } from '../config/app-config';
import { GstModule } from '../gst/gst.module';
import { EMPLOYEE_REPOSITORY, PAYROLL_ADVANCE_REPOSITORY } from '../infra/tokens';
import { LocationsModule } from '../locations/locations.module';
import { employeeStoreFor } from '../payroll/employee-store';
import { DateFactsReader } from './date-facts';
import { DateRecords } from './date-records';
import { DateRulesController, DateRulesSettingsController, EmployeeDayRulesController } from './date-rules.controller';
import { DateRulesSettingsService } from './date-rules-settings.service';
import { DateRulesService } from './date-rules.service';
import { PersonDaysCheck } from './person-days';
import { AttendanceDateRecords } from './records-attendance';
import { BooksDateRecords } from './records-books';
import { BusinessDateRecords } from './records-business';
import { MoneyDateRecords } from './records-money';
import { OrderDateRecords } from './records-orders';
import { PayrollDateRecords } from './records-payroll';
import { PeopleDateRecords } from './records-people';
import { SaleEventDateRecords } from './records-sale-events';
import { ShopPlanDateRecords } from './records-shop-plans';

/**
 * The date rules (Part 9): which days a date may hold, for the calendars and for every route that saves one. It imports
 * no module that takes dates, so any of them may import it.
 */
@Module({
	imports: [AuthModule, AccountsTemplatesModule, CompanyModule, GstModule, LocationsModule],
	controllers: [DateRulesController, DateRulesSettingsController, EmployeeDayRulesController],
	providers: [
		BooksDateRecords,
		BusinessDateRecords,
		DateFactsReader,
		DateRecords,
		DateRulesService,
		DateRulesSettingsService,
		OrderDateRecords,
		SaleEventDateRecords,
		MoneyDateRecords,
		PayrollDateRecords,
		PeopleDateRecords,
		AttendanceDateRecords,
		ShopPlanDateRecords,
		PersonDaysCheck,
		{ provide: EMPLOYEE_REPOSITORY, inject: [APP_CONFIG], useFactory: employeeStoreFor },
		{ provide: PAYROLL_ADVANCE_REPOSITORY, useClass: MongoPayrollAdvanceRepository },
	],
	exports: [DateRulesService, PersonDaysCheck],
})
export class DateRulesModule {}
