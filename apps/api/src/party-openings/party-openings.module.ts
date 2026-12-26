import { Module } from '@nestjs/common';

import { AdminOrdersModule } from '../admin-orders/admin-orders.module';
import { AuthModule } from '../auth/auth.module';
import { CashModule } from '../cash/cash.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { ExpenseBillsModule } from '../expense-bills/expense-bills';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { BillRegisterModule } from '../purchasing/bill-register';
import { AdvanceUsesService } from './advance-uses.service';
import { AdvanceUsesController, PartyOpeningsController } from './party-openings.controller';
import { PartyOpeningsService } from './party-openings.service';

/** Opening balances of customers and suppliers, and money paid ahead put on what it pays. */
@Module({
	imports: [
		AuthModule,
		AdminOrdersModule,
		BillRegisterModule,
		CashModule,
		DateRulesModule,
		ExpenseBillsModule,
		LedgerModule,
		LocationsModule,
		OrdersSetupModule,
	],
	controllers: [PartyOpeningsController, AdvanceUsesController],
	providers: [PartyOpeningsService, AdvanceUsesService],
})
export class PartyOpeningsModule {}
