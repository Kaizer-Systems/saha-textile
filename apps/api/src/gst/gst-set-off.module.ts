import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { LedgerModule } from '../ledger/ledger.module';

import { GstLapsedCreditController } from './gst-lapsed-credit.controller';
import { GstLapsedCreditService } from './gst-lapsed-credit.service';
import { GstOpeningController } from './gst-opening.controller';
import { GstOpeningService } from './gst-opening.service';
import { GstSetOffController } from './gst-set-off.controller';
import { GstSetOffService } from './gst-set-off.service';
import { GstModule } from './gst.module';

/**
 * GST postings through the general ledger: Q7 Post the set-off (GSTR-3B's journal and challan payment; accounts brief
 * G6, Q7) and the write-off of credit lost under s.16(4) (audit 2 C-07); and the credit a GSTIN's first return here
 * starts from (audit V-01), whose record goes into the ledger's edit log.
 */
@Module({
	imports: [GstModule, LedgerModule, AccountsTemplatesModule, DateRulesModule],
	controllers: [GstSetOffController, GstLapsedCreditController, GstOpeningController],
	providers: [GstSetOffService, GstLapsedCreditService, GstOpeningService],
})
export class GstSetOffModule {}
