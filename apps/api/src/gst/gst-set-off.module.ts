import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { LedgerModule } from '../ledger/ledger.module';

import { GstLapsedCreditController } from './gst-lapsed-credit.controller';
import { GstLapsedCreditService } from './gst-lapsed-credit.service';
import { GstSetOffController } from './gst-set-off.controller';
import { GstSetOffService } from './gst-set-off.service';
import { GstModule } from './gst.module';

/**
 * GST postings through the general ledger: Q7 Post the set-off (GSTR-3B's journal and challan payment; accounts brief
 * G6, Q7) and the write-off of credit lost under s.16(4) (audit 2 C-07).
 */
@Module({
	imports: [GstModule, LedgerModule, AccountsTemplatesModule],
	controllers: [GstSetOffController, GstLapsedCreditController],
	providers: [GstSetOffService, GstLapsedCreditService],
})
export class GstSetOffModule {}
