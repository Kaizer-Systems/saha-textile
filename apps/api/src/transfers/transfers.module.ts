import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { DocumentsModule } from '../documents/documents.module';
import { EDocsModule } from '../edocs/edocs.module';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { TransfersController } from './transfers.controller';
import { TransfersService } from './transfers.service';

/** Stock transfers between locations (accounts brief N). */
@Module({
	// AccountsTemplatesModule: branch invoice and transit loss rates from RS-HSN-RATES (owner lock 12 Dec 2026).
	imports: [DocumentsModule, EDocsModule, LedgerModule, LocationsModule, OrdersSetupModule, AccountsTemplatesModule],
	controllers: [TransfersController],
	providers: [TransfersService],
	exports: [TransfersService],
})
export class TransfersModule {}
