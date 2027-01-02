import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { CashModule } from '../cash/cash.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { GstModule } from '../gst/gst.module';
import { LedgerModule } from '../ledger/ledger.module';

import { AssetUndoService } from './asset-undo.service';
import { AssetsController } from './assets.controller';
import { AssetsService } from './assets.service';
import { RecurringService } from './recurring.service';

/** Fixed assets and depreciation (accounts brief R1–R4), and rent and recurring entries (R5). */
@Module({
	// The GST registration of an asset's location and the rates in force, for the tax on its sale, and the check of the
	// number typed for its invoice. CashModule: whose cash box an asset bought here is paid from (`CashPayments`).
	imports: [LedgerModule, GstModule, AccountsTemplatesModule, DateRulesModule, CashModule],
	controllers: [AssetsController],
	providers: [AssetsService, AssetUndoService, RecurringService],
	// Revision 10, H5: expense bills add their asset lines to the register.
	exports: [AssetsService],
})
export class AssetsModule {}
