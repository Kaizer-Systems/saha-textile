import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { CashModule } from '../cash/cash.module';
import { CompanyModule } from '../company/company.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { DocumentsModule } from '../documents/documents.module';
import { STATEMENT_PRINTER } from '../documents/statement-printer';
import { InsightsModule } from '../insights/insights.module';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';

import { ReportBuilderController } from './report-builder.controller';
import { ReportBuilderService } from './report-builder.service';
import { BooksExportController, BooksExportService, TrialBalanceController } from './books-export';
import { CaroStockController, CaroStockService } from './caro-stock';
import { CashPaidOverLimitController, CashPaidOverLimitService } from './cash-paid-over-limit';
import { CustomerMoneyController } from './customer-money.controller';
import { CustomerMoneyService } from './customer-money.service';
import { TaxAuditQuantitiesController, TaxAuditQuantitiesService } from './tax-audit-quantities';
import { BooksReportsService } from './books-reports.service';
import { SmallSupplierDuesController, SmallSupplierDuesService } from './small-supplier-dues';
import { StatementFilesService } from './statement-files.service';
import { StatementsController } from './statements.controller';
import { StatementsService } from './statements.service';

/** Reports (accounts brief U, V): statements, and the report library and builder. */
@Module({
	imports: [
		LedgerModule,
		AccountsTemplatesModule,
		CashModule,
		CompanyModule,
		DateRulesModule,
		LocationsModule,
		InsightsModule,
		DocumentsModule,
	],
	controllers: [
		StatementsController,
		ReportBuilderController,
		BooksExportController,
		TrialBalanceController,
		CaroStockController,
		TaxAuditQuantitiesController,
		CashPaidOverLimitController,
		SmallSupplierDuesController,
		CustomerMoneyController,
	],
	providers: [
		StatementsService,
		StatementFilesService,
		// §9: the builder's preview of a statement's format draws the real statement.
		{ provide: STATEMENT_PRINTER, useExisting: StatementFilesService },
		ReportBuilderService,
		BooksReportsService,
		BooksExportService,
		CaroStockService,
		TaxAuditQuantitiesService,
		CashPaidOverLimitService,
		SmallSupplierDuesService,
		CustomerMoneyService,
	],
})
export class ReportsModule {}
