import { Module } from '@nestjs/common';

import { DateRulesModule } from '../date-rules/date-rules.module';
import { DetailChangesController } from './detail-changes.controller';
import { DetailChangesService } from './detail-changes.service';
import { PartyWorkService } from './party-work.service';

/** What a save of a name, an address or a number that papers carry must answer, and the window that asks it. */
@Module({
	imports: [DateRulesModule],
	controllers: [DetailChangesController],
	providers: [DetailChangesService, PartyWorkService],
	exports: [DetailChangesService],
})
export class DetailChangesModule {}
