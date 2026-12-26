import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { CompanyController } from './company.controller';
import { CompanyService } from './company.service';

/** Settings › Company, Registrations and Features (accounts brief J, CT, G1–G2). */
@Module({
	imports: [AccountsTemplatesModule, DateRulesModule],
	controllers: [CompanyController],
	providers: [CompanyService],
	exports: [CompanyService],
})
export class CompanyModule {}
