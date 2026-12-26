import { Module } from '@nestjs/common';
import { MongoPayrollAdvanceRepository } from '@saha-textile/adapters-db-mongo';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { APP_CONFIG } from '../config/app-config';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { EMPLOYEE_REPOSITORY, PAYROLL_ADVANCE_REPOSITORY } from '../infra/tokens';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { employeeStoreFor } from '../payroll/employee-store';
import { BillRegisterModule } from '../purchasing/bill-register';
import { CashMovesService } from './cash-moves.service';
import { CashPayments } from './cash-payments';
import { CashReceiptLimit } from './cash-receipt-limit';
import { CashController } from './cash.controller';
import { CashService } from './cash.service';
import { ClaimsService } from './claims.service';
import { LateCashEntries } from './late-cash-entries';
import { PettyService } from './petty.service';
import { StaffOwed } from './staff-owed';

/** Cash boxes, sheets, petty expenses and staff claims (accounts brief O). */
@Module({
	imports: [
		AccountsTemplatesModule,
		DateRulesModule,
		LedgerModule,
		LocationsModule,
		OrdersSetupModule,
		BillRegisterModule,
	],
	controllers: [CashController],
	providers: [
		CashService,
		PettyService,
		ClaimsService,
		CashMovesService,
		CashPayments,
		CashReceiptLimit,
		LateCashEntries,
		StaffOwed,
		{ provide: EMPLOYEE_REPOSITORY, inject: [APP_CONFIG], useFactory: employeeStoreFor },
		{ provide: PAYROLL_ADVANCE_REPOSITORY, useClass: MongoPayrollAdvanceRepository },
	],
	exports: [CashService, ClaimsService, CashMovesService, CashPayments, CashReceiptLimit],
})
export class CashModule {}
