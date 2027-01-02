import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { DetailChangesModule } from '../details/detail-changes.module';
import { CompanyController } from './company.controller';
import { CompanyService } from './company.service';
import { HomeStateSuppliers } from '../purchasing/home-state-suppliers';
import { OpeningStockDays } from '../purchasing/opening-stock-days';

/** Settings › Company, Registrations and Features (accounts brief J, CT, G1–G2). */
@Module({
	imports: [AccountsTemplatesModule, DateRulesModule, DetailChangesModule],
	controllers: [CompanyController],
	providers: [CompanyService, HomeStateSuppliers, OpeningStockDays],
	exports: [CompanyService, HomeStateSuppliers, OpeningStockDays],
})
export class CompanyModule {}
