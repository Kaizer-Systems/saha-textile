import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { CashModule } from '../cash/cash.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { DocumentsModule } from '../documents/documents.module';
import { EDocsModule } from '../edocs/edocs.module';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { TransferClaimsService } from './transfer-claims.service';
import { TransfersController } from './transfers.controller';
import { TransfersService } from './transfers.service';

/** Stock transfers between locations (accounts brief N). */
@Module({
	// AccountsTemplatesModule: branch invoice and transit loss rates from RS-HSN-RATES (owner lock 12 Dec 2026).
	// CashModule: cash a carrier pays goes through the limit on cash from one person.
	imports: [
		DateRulesModule,
		DocumentsModule,
		EDocsModule,
		LedgerModule,
		LocationsModule,
		OrdersSetupModule,
		AccountsTemplatesModule,
		CashModule,
	],
	controllers: [TransfersController],
	providers: [TransfersService, TransferClaimsService],
	exports: [TransfersService],
})
export class TransfersModule {}
