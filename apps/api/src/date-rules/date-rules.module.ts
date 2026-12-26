import { Module } from '@nestjs/common';
import { MongoEDocRepository, MongoPayrollAdvanceRepository } from '@saha-textile/adapters-db-mongo';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { AuthModule } from '../auth/auth.module';
import { BooksStartReader } from '../company/books-start';
import { APP_CONFIG } from '../config/app-config';
import { GstLocations } from '../gst/gst-locations';
import { EDOC_REPOSITORY, EMPLOYEE_REPOSITORY, PAYROLL_ADVANCE_REPOSITORY } from '../infra/tokens';
import { LocationsModule } from '../locations/locations.module';
import { employeeStoreFor } from '../payroll/employee-store';
import { BooksViewDays } from './books-view-days';
import { DateFactsReader } from './date-facts';
import { DateRecords } from './date-records';
import { DateRulesController, DateRulesSettingsController, EmployeeDayRulesController } from './date-rules.controller';
import { DateRulesSettingsService } from './date-rules-settings.service';
import { DateRulesService } from './date-rules.service';
import { PersonDaysCheck } from './person-days';
import { AttendanceDateRecords } from './records-attendance';
import { BooksDateRecords } from './records-books';
import { BusinessDateRecords } from './records-business';
import { CompanyDateRecords } from './records-company';
import { GiftCardDateRecords } from './records-gift-cards';
import { MoneyDateRecords } from './records-money';
import { OrderPaperDateRecords } from './records-order-papers';
import { OrderDateRecords } from './records-orders';
import { PayrollDateRecords } from './records-payroll';
import { PeopleDateRecords } from './records-people';
import { SaleEventDateRecords } from './records-sale-events';
import { TransferDateRecords } from './records-transfers';
import { ShopPlanDateRecords } from './records-shop-plans';

/**
 * The date rules (Part 9): which days a date may hold, for the calendars and for every route that saves one. The
 * modules that take dates import it, so it imports none of them: what it needs of the company and of GST is read from
 * the stores by a reader of its own here. The accounts templates' library is read for the law's days; its routes, which
 * ask about a template's own days, stand on a module apart.
 */
@Module({
	imports: [AuthModule, AccountsTemplatesModule, LocationsModule],
	controllers: [DateRulesController, DateRulesSettingsController, EmployeeDayRulesController],
	providers: [
		// The e-way bills' own days are read; EDocsModule takes dates, so it can't be imported here.
		{ provide: EDOC_REPOSITORY, useClass: MongoEDocRepository },
		BooksDateRecords,
		BooksStartReader,
		BooksViewDays,
		BusinessDateRecords,
		CompanyDateRecords,
		DateFactsReader,
		DateRecords,
		DateRulesService,
		DateRulesSettingsService,
		GstLocations,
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
		OrderPaperDateRecords,
		TransferDateRecords,
		GiftCardDateRecords,
	],
	exports: [BooksViewDays, DateRulesService, PersonDaysCheck],
})
export class DateRulesModule {}
