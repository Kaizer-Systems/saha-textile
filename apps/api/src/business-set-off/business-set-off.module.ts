import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { AdminOrdersModule } from '../admin-orders/admin-orders.module';
import { AuthModule } from '../auth/auth.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { LedgerModule } from '../ledger/ledger.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { BillTaxDay } from '../self-invoices/reverse-charge-tax-day';
import { AdminBusinessSetOffController } from './business-set-off.controller';
import { BusinessSetOffService } from './business-set-off.service';
import { SetOffBills } from './set-off-bills';
import { SetOffOrders } from './set-off-orders';

/**
 * Set-off between a business's customer account and its supplier account (Settings › Features, off until an Administrator
 * turns it on). It joins the two sides, so it is a module of its own: orders, bills and the ledger know nothing of it.
 */
@Module({
	imports: [AuthModule, AccountsTemplatesModule, DateRulesModule, LedgerModule, OrdersSetupModule, AdminOrdersModule],
	controllers: [AdminBusinessSetOffController],
	providers: [BusinessSetOffService, SetOffBills, SetOffOrders, BillTaxDay],
})
export class BusinessSetOffModule {}
