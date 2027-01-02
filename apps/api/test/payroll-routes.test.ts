import { randomBytes } from 'node:crypto';

import { Reflector } from '@nestjs/core';
import {
	MongoAttendanceDayRepository,
	MongoPenaltyMonthRepository,
	MongoCalendarDayRepository,
	MongoIssuedDocumentRepository,
	MongoIncrementPlanRepository,
	MongoAttendanceRepository,
	MongoEmployeeRepository,
	MongoPayrollAdvanceRepository,
	MongoPayrollRulesRepository,
	MongoPayrollRunRepository,
	MongoSalaryTemplateRepository,
	MongoStatutoryFilingRepository,
	MongoWageNoticeRepository,
} from '@saha-textile/adapters-db-mongo';
import { describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { APP_CONFIG, loadConfig } from '../src/config/app-config';
import { PersistenceModule } from '../src/infra/persistence.module';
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
	PAYROLL_RUN_REPOSITORY,
	SALARY_TEMPLATE_REPOSITORY,
	STATUTORY_FILING_REPOSITORY,
	WAGE_NOTICE_REPOSITORY,
} from '../src/infra/tokens';
import { AccountsTemplatesModule } from '../src/accounts-templates/accounts-templates.module';
import { MoneyHeldModule } from '../src/admin-orders/money-held.module';
import { CatalogModule } from '../src/catalog/catalog.module';
import { DateRulesModule } from '../src/date-rules/date-rules.module';
import { DetailChangesModule } from '../src/details/detail-changes.module';
import { DocumentsModule } from '../src/documents/documents.module';
import { GstModule } from '../src/gst/gst.module';
import { LedgerModule } from '../src/ledger/ledger.module';
import { LocationsModule } from '../src/locations/locations.module';
import { PageBuilderModule } from '../src/page-builder/page-builder.module';
import { OrdersSetupModule } from '../src/orders-setup/orders-setup.module';
import { AttendanceCalendarsController, AttendanceCalendarsService } from '../src/payroll/attendance-calendars';
import { LeaveRequestsController, LeaveRequestsService } from '../src/payroll/leave-requests';
import { AttendanceDaysController, AttendanceDaysService } from '../src/payroll/attendance-days';
import {
	StatutoryDuesController,
	StatutoryDuesService,
	StatutoryPaymentsController,
	StatutoryPaymentsService,
} from '../src/payroll/statutory-payments';
import { IncrementsController, IncrementsService } from '../src/payroll/increments';
import { WageNoticesController, WageNoticesService } from '../src/payroll/wage-notices';
import { PayrollDraftsService } from '../src/payroll/payroll-drafts';
import { PayslipEditsController, PayslipEditsService } from '../src/payroll/payslip-edits';
import { SetupChecksService } from '../src/payroll/setup-checks';
import { WorklistController, WorklistService } from '../src/payroll/worklist';
import { StuckPhotoWork } from '../src/media/stuck-photo-work';
import { CashModule } from '../src/cash/cash.module';
import { CommissionModule } from '../src/commission/commission.module';
import { DisputesModule } from '../src/disputes/disputes.module';
import { TransfersModule } from '../src/transfers/transfers.module';
import { EmployeeLoginsController, EmployeeLoginsService } from '../src/payroll/employee-logins';
import { OpeningPayController, OpeningPayService } from '../src/payroll/opening-pay';
import { PenaltiesService } from '../src/payroll/penalties';
import { Form16Controller, Form16Service } from '../src/payroll/form16';
import { SalaryRevisionsController, SalaryRevisionsService } from '../src/payroll/salary-revisions';
import { PayrollAdvancesService } from '../src/payroll/payroll-advances.service';
import { PayrollReturnsService } from '../src/payroll/payroll-returns.service';
import { PayrollRulesService } from '../src/payroll/payroll-rules.service';
import { PayrollSetupController } from '../src/payroll/payroll-setup.controller';
import { PayrollController } from '../src/payroll/payroll.controller';
import { PayrollModule, employeeStoreFor } from '../src/payroll/payroll.module';
import { PayrollService } from '../src/payroll/payroll.service';
import { SalaryTemplatesService } from '../src/payroll/salary-templates.service';

/** Payroll's routes, its module and the key that seals employees' personal numbers (accounts brief S, D29). */

const owner = { userId: 'adm_ca', permissions: ['accounts.lock'] } as never;
const baseEnv = { JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32) };
const load = (overrides: Record<string, string | undefined> = {}) =>
	loadConfig({ ...baseEnv, ...overrides } as NodeJS.ProcessEnv);

describe('the payroll routes', () => {
	it('hand each call to the service: reading needs payroll.index, changing payroll.edit, a step either of its two', () => {
		const payroll = new Proxy(
			{},
			{
				get:
					(_t, name: string) =>
					(...args: unknown[]) => [name, ...args],
			},
		);
		const c = new PayrollController(payroll as never);
		const employee = { name: 'Meera' } as never;
		const edit = { name: 'Meera', version: 1 } as never;
		const attendance = { rows: [], lock: true, version: 0 };
		const step = { to: 'approved', version: 0, bankLedgerId: null, paidOn: null } as const;
		expect([
			c.employees(owner),
			c.employees(),
			c.createEmployee(employee, owner),
			c.updateEmployee('emp_1', edit, owner),
			c.attendance('2026-11'),
			c.saveAttendance('2026-11', attendance, owner),
			c.saveAttendance('2026-11', attendance),
			c.runs(),
			c.run('2026-11', owner),
			c.prepare('2026-11'),
			c.step('2026-11', step, owner),
			c.step('2026-11', step),
		]).toEqual([
			['listEmployees', owner],
			['listEmployees', undefined],
			['createEmployee', employee, expect.any(Date), owner],
			['updateEmployee', 'emp_1', edit, expect.any(Date), owner],
			['getAttendance', '2026-11'],
			['saveAttendance', '2026-11', attendance, owner],
			['saveAttendance', '2026-11', attendance, undefined],
			['listRuns'],
			['getRun', '2026-11', owner],
			['prepare', '2026-11'],
			['step', '2026-11', step, owner],
			['step', '2026-11', step, undefined],
		]);
		const routes = [
			'employees',
			'createEmployee',
			'updateEmployee',
			'attendance',
			'saveAttendance',
			'runs',
			'run',
			'prepare',
			'step',
		] as const;
		const perm = (m: (typeof routes)[number]) =>
			new Reflector().get(PERMISSIONS_KEY, PayrollController.prototype[m]);
		expect(routes.map(perm)).toEqual([
			['payroll.index'],
			['payroll.edit'],
			['payroll.edit'],
			['payroll.index'],
			['payroll.edit'],
			['payroll.index'],
			['payroll.index'],
			['payroll.edit'],
			[['payroll.approve', 'payroll.post']],
		]);
	});
});

describe('the payroll module', () => {
	it('builds the employees’ store with the sealing key when it is set, and without it when it isn’t', () => {
		const key = randomBytes(32);
		const sealed = employeeStoreFor({ payroll: { piiKey: key.toString('base64') } });
		expect(sealed).toBeInstanceOf(MongoEmployeeRepository);
		expect((sealed as unknown as { key: Buffer | null }).key?.equals(key)).toBe(true);
		const plain = employeeStoreFor({ payroll: {} });
		expect((plain as unknown as { key: Buffer | null }).key).toBeNull();
	});

	it('provides the service and its stores, needs the ledger, and is wired into the app', () => {
		expect(Reflect.getMetadata('imports', PayrollModule)).toEqual([
			LedgerModule,
			LocationsModule,
			PageBuilderModule,
			DocumentsModule,
			OrdersSetupModule,
			TransfersModule,
			CashModule,
			CommissionModule,
			DisputesModule,
			// Audit fixes V-20, F-19 (12 Dec 2026): the GST calendar joins the statutory dues; the TDS due-date rules.
			GstModule,
			AccountsTemplatesModule,
			MoneyHeldModule,
			// The worklist's live products whose HSN gives no GST rate.
			CatalogModule,
			DateRulesModule,
			DetailChangesModule,
		]);
		expect(Reflect.getMetadata('controllers', PayrollModule)).toEqual([
			PayrollController,
			EmployeeLoginsController,
			OpeningPayController,
			PayrollSetupController,
			AttendanceDaysController,
			// K A (section 14): the attendance calendars.
			AttendanceCalendarsController,
			// L A (section 15): the leave forms.
			LeaveRequestsController,
			SalaryRevisionsController,
			// Revision 6, C6: Form 16 Part B.
			Form16Controller,
			IncrementsController,
			WageNoticesController,
			PayslipEditsController,
			WorklistController,
			StatutoryPaymentsController,
			StatutoryDuesController,
		]);
		expect(Reflect.getMetadata('providers', PayrollModule)).toEqual([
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
			// Brief 26 AT: attendance day by day.
			{ provide: ATTENDANCE_DAY_REPOSITORY, useClass: MongoAttendanceDayRepository },
			{ provide: PENALTY_MONTH_REPOSITORY, useClass: MongoPenaltyMonthRepository },
			{ provide: CALENDAR_DAY_REPOSITORY, useClass: MongoCalendarDayRepository },
			{ provide: ISSUED_DOCUMENT_REPOSITORY, useClass: MongoIssuedDocumentRepository },
			// Brief 26 SR3: increment plans.
			{ provide: INCREMENT_PLAN_REPOSITORY, useClass: MongoIncrementPlanRepository },
		]);
		// The run store is shared app-wide now: the ledger's month checks read it too.
		const persistence = Reflect.getMetadata('providers', PersistenceModule) as {
			provide?: unknown;
			useClass?: unknown;
		}[];
		expect(persistence).toContainEqual({ provide: PAYROLL_RUN_REPOSITORY, useClass: MongoPayrollRunRepository });
		expect(Reflect.getMetadata('exports', PersistenceModule)).toContain(PAYROLL_RUN_REPOSITORY);
		expect(AppModule.forRoot({} as never).imports).toContain(PayrollModule);
	});
});

describe('the payroll key in the configuration', () => {
	it('takes a 32-byte base64 key, and is optional', () => {
		const key = randomBytes(32).toString('base64');
		expect(load({ PAYROLL_PII_KEY: key }).payroll).toEqual({ piiKey: key });
		expect(load().payroll.piiKey).toBeUndefined();
		expect(load({ PAYROLL_PII_KEY: '' }).payroll.piiKey).toBeUndefined();
	});

	it('refuses a key of any other length', () => {
		expect(() => load({ PAYROLL_PII_KEY: randomBytes(16).toString('base64') })).toThrow(
			/PAYROLL_PII_KEY must be 32 bytes, base64/,
		);
	});
});
