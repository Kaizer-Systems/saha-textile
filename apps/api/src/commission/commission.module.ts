import { Module } from '@nestjs/common';

import { AdminOrdersModule } from '../admin-orders/admin-orders.module';
import { AuthModule } from '../auth/auth.module';
import { PickedCategories } from '../catalog/picked-categories';
import { APP_CONFIG } from '../config/app-config';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { DocumentsModule } from '../documents/documents.module';
import { EMPLOYEE_REPOSITORY } from '../infra/tokens';
import { InvoicingModule } from '../invoicing/invoicing.module';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';
import { employeeStoreFor } from '../payroll/employee-store';
import {
	AdminCommissionController,
	CounterCommissionController,
	OrderSalesmanController,
	PayrollCommissionController,
} from './commission.controller';
import { CommissionEntriesService } from './commission-entries.service';
import { CommissionPayrollService } from './commission-payroll.service';
import { CommissionRulesService } from './commission-rules.service';
import { CommissionStatementsService } from './commission-statements.service';

/**
 * Salesman and commission (brief decided by the owner on 23 Dec 2026): commission rule sets and where they apply, the
 * entries each counter bill earns, their take-backs, the statements, and what a payroll run pays. The counter, returns
 * and payroll import this module; it imports none of them.
 */
@Module({
	// DocumentsModule: a commission statement prints on its saved format (Settings › Document formats).
	imports: [
		AuthModule,
		LedgerModule,
		LocationsModule,
		AdminOrdersModule,
		InvoicingModule,
		DocumentsModule,
		DateRulesModule,
	],
	controllers: [
		AdminCommissionController,
		CounterCommissionController,
		OrderSalesmanController,
		PayrollCommissionController,
	],
	providers: [
		CommissionRulesService,
		PickedCategories,
		CommissionEntriesService,
		CommissionStatementsService,
		CommissionPayrollService,
		// The employee store, as payroll and the ledger provide it: the same collection, read for who works where.
		{ provide: EMPLOYEE_REPOSITORY, inject: [APP_CONFIG], useFactory: employeeStoreFor },
	],
	exports: [CommissionRulesService, CommissionEntriesService, CommissionPayrollService],
})
export class CommissionModule {}
