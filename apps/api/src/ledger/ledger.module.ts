import { Module } from '@nestjs/common';
import { MongoKeyedLateRepository, MongoPayrollAdvanceRepository } from '@saha-textile/adapters-db-mongo';

import { APP_CONFIG } from '../config/app-config';
import { EMPLOYEE_REPOSITORY, KEYED_LATE_REPOSITORY, PAYROLL_ADVANCE_REPOSITORY } from '../infra/tokens';
import { employeeStoreFor } from '../payroll/employee-store';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { CompanyModule } from '../company/company.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { DocumentsModule } from '../documents/documents.module';
import { GstModule } from '../gst/gst.module';
import { LocationsModule } from '../locations/locations.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { AccountsListsController, AccountsListsService } from './accounts-lists';
import { AccountsOverviewController, AccountsOverviewService } from './accounts-overview';
import { AccountsPrints } from './accounts-prints';
import { BooksCatchUpController, BooksCatchUpService } from './books-catch-up';
import { BooksPostingService } from './books-posting';
import { ClosedUpTo } from './closed-up-to';
import { CompanyWithBooksController, CompanyWithBooksService } from './company-with-books';
import { DocumentLockAsksController, EditLogService } from './edit-log';
import { DocumentLocksController, LedgerController } from './ledger.controller';
import { LedgerService } from './ledger.service';
import { OldDaysController, OldDaysService } from './old-days';
import { VoucherReversalsService } from './voucher-reversals';
import { KeyedLateController, KeyedLateService } from './keyed-late';
import { MoneyLandingController, MoneyLandingService } from './money-landing';
import { ReportPreviewController, ReportPreviewService } from './report-preview';
import { RolesController, RolesService } from './roles';
import { TemplateUpdatesController, TemplateUpdatesService } from './template-updates';
import { BooksImportController, BooksImportService } from './books-import';
import { TdsController } from './tds.controller';
import { TdsFilingService } from './tds-filing.service';
import { TdsService } from './tds.service';
import { YearCloseController, YearCloseService } from './year-close';
import { YearEndStockService } from './year-end-stock';
import { AdminPaymentMethodsController } from '../payment-methods/payment-methods.controller';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service';

/** The general ledger (accounts brief Q, T, D10): later documents post through LedgerService.post. */
@Module({
	// GstModule: every line is stamped with the GST registration its location falls under (`GstLocations`, NB-16).
	imports: [
		AccountsTemplatesModule,
		CompanyModule,
		DateRulesModule,
		LocationsModule,
		OrdersSetupModule,
		DocumentsModule,
		GstModule,
	],
	controllers: [
		LedgerController,
		CompanyWithBooksController,
		DocumentLocksController,
		DocumentLockAsksController,
		MoneyLandingController,
		BooksCatchUpController,
		RolesController,
		ReportPreviewController,
		TemplateUpdatesController,
		AccountsListsController,
		KeyedLateController,
		AccountsOverviewController,
		YearCloseController,
		BooksImportController,
		TdsController,
		OldDaysController,
		AdminPaymentMethodsController,
	],
	providers: [
		LedgerService,
		CompanyWithBooksService,
		ClosedUpTo,
		VoucherReversalsService,
		EditLogService,
		MoneyLandingService,
		BooksPostingService,
		BooksCatchUpService,
		RolesService,
		ReportPreviewService,
		TemplateUpdatesService,
		AccountsListsService,
		KeyedLateService,
		{ provide: KEYED_LATE_REPOSITORY, useClass: MongoKeyedLateRepository },
		AccountsPrints,
		AccountsOverviewService,
		YearCloseService,
		YearEndStockService,
		// B13 note 5: the year close asks who was employed in March (the same store payroll provides).
		{ provide: EMPLOYEE_REPOSITORY, inject: [APP_CONFIG], useFactory: employeeStoreFor },
		// A cash shortage taken from a staff member is an advance: its entry is not reversed or edited by itself.
		{ provide: PAYROLL_ADVANCE_REPOSITORY, useClass: MongoPayrollAdvanceRepository },
		BooksImportService,
		TdsService,
		TdsFilingService,
		OldDaysService,
		PaymentMethodsService,
	],
	exports: [
		LedgerService,
		ClosedUpTo,
		EditLogService,
		MoneyLandingService,
		BooksPostingService,
		TdsService,
		PaymentMethodsService,
		YearEndStockService,
	],
})
export class LedgerModule {}
