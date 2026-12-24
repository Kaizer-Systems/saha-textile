import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { BillRegisterModule } from '../purchasing/bill-register';
import { CashMovesService } from './cash-moves.service';
import { CashPayments } from './cash-payments';
import { CashReceiptLimit } from './cash-receipt-limit';
import { CashController } from './cash.controller';
import { CashService } from './cash.service';
import { ClaimsService } from './claims.service';
import { PettyService } from './petty.service';

/** Cash boxes, sheets, petty expenses and staff claims (accounts brief O). */
@Module({
	imports: [AccountsTemplatesModule, LedgerModule, LocationsModule, OrdersSetupModule, BillRegisterModule],
	controllers: [CashController],
	providers: [CashService, PettyService, ClaimsService, CashMovesService, CashPayments, CashReceiptLimit],
	exports: [CashService, ClaimsService, CashMovesService, CashPayments, CashReceiptLimit],
})
export class CashModule {}
