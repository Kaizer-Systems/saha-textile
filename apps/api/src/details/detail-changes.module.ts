import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { GstLocations } from '../gst/gst-locations';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { DetailChangesController } from './detail-changes.controller';
import { DetailChangesService } from './detail-changes.service';
import { PartyWorkService } from './party-work.service';

/**
 * What a save of a name, an address or a number that papers carry must answer, and the window that asks it. The module of
 * the document numbers imports this one, for a business's details, so the numbers' service is provided here as well: it
 * keeps nothing of its own.
 */
@Module({
	imports: [AccountsTemplatesModule, DateRulesModule],
	controllers: [DetailChangesController],
	providers: [DetailChangesService, DocumentNumbersService, GstLocations, PartyWorkService],
	exports: [DetailChangesService],
})
export class DetailChangesModule {}
