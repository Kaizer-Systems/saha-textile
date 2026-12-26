import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { AuthModule } from '../auth/auth.module';
import { CompanyModule } from '../company/company.module';
import { GstModule } from '../gst/gst.module';
import { LocationsModule } from '../locations/locations.module';
import { DateFactsReader } from './date-facts';
import { DateRecords } from './date-records';
import { DateRulesController } from './date-rules.controller';
import { DateRulesService } from './date-rules.service';
import { OrderDateRecords } from './records-orders';
import { SaleEventDateRecords } from './records-sale-events';

/**
 * The date rules (Part 9): which days a date may hold, for the calendars and for every route that saves one. It imports
 * no module that takes dates, so any of them may import it.
 */
@Module({
	imports: [AuthModule, AccountsTemplatesModule, CompanyModule, GstModule, LocationsModule],
	controllers: [DateRulesController],
	providers: [DateFactsReader, DateRecords, DateRulesService, OrderDateRecords, SaleEventDateRecords],
	exports: [DateRulesService],
})
export class DateRulesModule {}
