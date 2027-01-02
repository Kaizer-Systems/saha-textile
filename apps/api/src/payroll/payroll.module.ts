import { Module } from '@nestjs/common';
import {
	MongoAttendanceDayRepository,
	MongoPenaltyMonthRepository,
	MongoCalendarDayRepository,
	MongoIssuedDocumentRepository,
	MongoIncrementPlanRepository,
	MongoAttendanceRepository,
	MongoPayrollAdvanceRepository,
	MongoPayrollRulesRepository,
	MongoSalaryTemplateRepository,
	MongoStatutoryFilingRepository,
	MongoWageNoticeRepository,
} from '@saha-textile/adapters-db-mongo';

import { APP_CONFIG } from '../config/app-config';
import {
	ATTENDANCE_DAY_REPOSITORY,
	PENALTY_MONTH_REPOSITORY,
	CALENDAR_DAY_REPOSITORY,
	ISSUED_DOCUMENT_REPOSITORY,
	INCREMENT_PLAN_REPOSITORY,
	ATTENDANCE_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	PAYROLL_ADVANCE_REPOSITORY,
	PAYROLL_RULES_REPOSITORY,
	SALARY_TEMPLATE_REPOSITORY,
	STATUTORY_FILING_REPOSITORY,
	WAGE_NOTICE_REPOSITORY,
} from '../infra/tokens';
import { CashModule } from '../cash/cash.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CommissionModule } from '../commission/commission.module';
import { StuckPhotoWork } from '../media/stuck-photo-work';
import { MoneyHeldModule } from '../admin-orders/money-held.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { DetailChangesModule } from '../details/detail-changes.module';
import { DisputesModule } from '../disputes/disputes.module';
import { DocumentsModule } from '../documents/documents.module';
import { TransfersModule } from '../transfers/transfers.module';
import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { GstModule } from '../gst/gst.module';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';
import { PageBuilderModule } from '../page-builder/page-builder.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';

import { AttendanceCalendarsController, AttendanceCalendarsService } from './attendance-calendars';
import { AttendanceDaysController, AttendanceDaysService } from './attendance-days';
import { LeaveRequestsController, LeaveRequestsService } from './leave-requests';
import { PayrollAdvancesService } from './payroll-advances.service';
import { PayrollReturnsService } from './payroll-returns.service';
import { PayrollRulesService } from './payroll-rules.service';
import { PayrollSetupController } from './payroll-setup.controller';
import { PayrollController } from './payroll.controller';
import { PayrollService } from './payroll.service';
import { IncrementsController, IncrementsService } from './increments';
import { OpeningPayController, OpeningPayService } from './opening-pay';
import { PayrollDraftsService } from './payroll-drafts';
import { PayslipEditsController, PayslipEditsService } from './payslip-edits';
import { SetupChecksService } from './setup-checks';
import {
	StatutoryDuesController,
	StatutoryDuesService,
	StatutoryPaymentsController,
	StatutoryPaymentsService,
} from './statutory-payments';
import { WageNoticesController, WageNoticesService } from './wage-notices';
import { WorklistController, WorklistService } from './worklist';
import { PenaltiesService } from './penalties';
import { Form16Controller, Form16Service } from './form16';
import { SalaryRevisionsController, SalaryRevisionsService } from './salary-revisions';
import { SalaryTemplatesService } from './salary-templates.service';
import { EmployeeLoginsController, EmployeeLoginsService } from './employee-logins';
import { employeeStoreFor } from './employee-store';

/** Employees' store, sealing personal numbers with PAYROLL_PII_KEY when it is set (D29); also provided to the ledger. */
export { employeeStoreFor };

/** Payroll (accounts brief S). */
@Module({
	imports: [
		LedgerModule,
		LocationsModule,
		PageBuilderModule,
		DocumentsModule,
		OrdersSetupModule,
		TransfersModule,
		CashModule,
		// Salesman and commission brief: the run's Sales commission earning, its claim on approval, its posting.
		CommissionModule,
		// Wallet brief W20: the worklist's dispute and write-off rows.
		DisputesModule,
		// Audit fix V-20 (12 Dec 2026): the GST calendar joins the statutory dues; the TDS due-date rules (RS-TDS-DUE).
		GstModule,
		AccountsTemplatesModule,
		// Order to Invoice round 4: the worklist's Orders rows (money held, orders waiting for a manager).
		MoneyHeldModule,
		// The worklist's live products whose HSN gives no GST rate.
		CatalogModule,
		// The date rules: the day money left, for every payment here.
		DateRulesModule,
		// What a new name of an employee must answer once payslips carry the old one.
		DetailChangesModule,
	],
	controllers: [
		PayrollController,
		EmployeeLoginsController,
		OpeningPayController,
		PayrollSetupController,
		AttendanceDaysController,
		AttendanceCalendarsController,
		LeaveRequestsController,
		SalaryRevisionsController,
		Form16Controller,
		IncrementsController,
		WageNoticesController,
		PayslipEditsController,
		WorklistController,
		StatutoryPaymentsController,
		StatutoryDuesController,
	],
	providers: [
		PayrollService,
		OpeningPayService,
		PayrollRulesService,
		SalaryTemplatesService,
		PayrollReturnsService,
		PayrollAdvancesService,
		AttendanceDaysService,
		AttendanceCalendarsService,
		LeaveRequestsService,
		SalaryRevisionsService,
		Form16Service,
		PenaltiesService,
		IncrementsService,
		WageNoticesService,
		PayslipEditsService,
		EmployeeLoginsService,
		PayrollDraftsService,
		WorklistService,
		// The worklist's work on photos that failed as often as it is tried.
		StuckPhotoWork,
		SetupChecksService,
		StatutoryPaymentsService,
		StatutoryDuesService,
		{ provide: PAYROLL_RULES_REPOSITORY, useClass: MongoPayrollRulesRepository },
		{ provide: WAGE_NOTICE_REPOSITORY, useClass: MongoWageNoticeRepository },
		{ provide: SALARY_TEMPLATE_REPOSITORY, useClass: MongoSalaryTemplateRepository },
		{ provide: STATUTORY_FILING_REPOSITORY, useClass: MongoStatutoryFilingRepository },
		{ provide: PAYROLL_ADVANCE_REPOSITORY, useClass: MongoPayrollAdvanceRepository },
		{ provide: EMPLOYEE_REPOSITORY, inject: [APP_CONFIG], useFactory: employeeStoreFor },
		{ provide: ATTENDANCE_REPOSITORY, useClass: MongoAttendanceRepository },
		{ provide: ATTENDANCE_DAY_REPOSITORY, useClass: MongoAttendanceDayRepository },
		{ provide: PENALTY_MONTH_REPOSITORY, useClass: MongoPenaltyMonthRepository },
		{ provide: CALENDAR_DAY_REPOSITORY, useClass: MongoCalendarDayRepository },
		{ provide: ISSUED_DOCUMENT_REPOSITORY, useClass: MongoIssuedDocumentRepository },
		// Brief 26 SR3: increment plans.
		{ provide: INCREMENT_PLAN_REPOSITORY, useClass: MongoIncrementPlanRepository },
	],
})
export class PayrollModule {}
