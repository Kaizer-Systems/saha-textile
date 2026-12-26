import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { GovCorrectionsController } from './gov-corrections.controller';
import { GovCorrectionsService } from './gov-corrections.service';

/** Accounts › Government corrections (brief "Refunds, fees and draft entries" round 3, E7/E9/E10). */
@Module({
	imports: [AccountsTemplatesModule, DateRulesModule, LedgerModule, LocationsModule, OrdersSetupModule],
	controllers: [GovCorrectionsController],
	providers: [GovCorrectionsService],
})
export class GovCorrectionsModule {}
