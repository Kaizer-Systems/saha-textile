import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';
import { BanksController } from './banks.controller';
import { BanksService } from './banks.service';
import { PayoutRowMatch } from './payout-row-match';
import { ReconcileService } from './reconcile.service';
import { SettlementsController } from './settlements.controller';
import { SettlementsService } from './settlements.service';
import { StatementLineRemovalController, StatementLineRemovalService } from './statement-line-removal';
import { StatementsService } from './statements.service';

/** Bank accounts (accounts brief BA). */
@Module({
	imports: [LedgerModule, AccountsTemplatesModule, DateRulesModule, LocationsModule],
	controllers: [BanksController, SettlementsController, StatementLineRemovalController],
	providers: [
		BanksService,
		StatementsService,
		ReconcileService,
		SettlementsService,
		PayoutRowMatch,
		StatementLineRemovalService,
	],
	exports: [BanksService],
})
export class BanksModule {}
