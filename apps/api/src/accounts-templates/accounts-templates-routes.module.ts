import { Module } from '@nestjs/common';

import { DateRulesModule } from '../date-rules/date-rules.module';
import { AccountsTemplatesController } from './accounts-templates.controller';
import { AccountsTemplatesModule } from './accounts-templates.module';
import { RuleDataDays } from './rule-data-days';

/**
 * The library's routes, apart from the library itself (`AccountsTemplatesModule`): the date rules read the law's days
 * from the library, and the routes ask the date rules about the days of a template they are sent.
 */
@Module({
	imports: [AccountsTemplatesModule, DateRulesModule],
	controllers: [AccountsTemplatesController],
	providers: [RuleDataDays],
})
export class AccountsTemplatesRoutesModule {}
