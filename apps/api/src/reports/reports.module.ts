import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { InsightsModule } from '../insights/insights.module';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';

import { ReportBuilderController } from './report-builder.controller';
import { ReportBuilderService } from './report-builder.service';
import { BooksExportController, BooksExportService } from './books-export';
import { CaroStockController, CaroStockService } from './caro-stock';
import { BooksReportsService } from './books-reports.service';
import { StatementsController } from './statements.controller';
import { StatementsService } from './statements.service';

/** Reports (accounts brief U, V): statements, and the report library and builder. */
@Module({
	imports: [LedgerModule, AccountsTemplatesModule, LocationsModule, InsightsModule],
	controllers: [StatementsController, ReportBuilderController, BooksExportController, CaroStockController],
	providers: [StatementsService, ReportBuilderService, BooksReportsService, BooksExportService, CaroStockService],
})
export class ReportsModule {}
