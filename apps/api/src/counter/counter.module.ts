import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { AdminOrdersModule } from '../admin-orders/admin-orders.module';
import { CashModule } from '../cash/cash.module';
import { CommissionModule } from '../commission/commission.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { DocumentsModule } from '../documents/documents.module';
import { EDocsModule } from '../edocs/edocs.module';
import { GstModule } from '../gst/gst.module';
import { InvoicingModule } from '../invoicing/invoicing.module';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { PurchasingModule } from '../purchasing/purchasing.module';
import { ReturnsModule } from '../returns/returns.module';
import { CounterController } from './counter.controller';
import { CounterDeskService } from './counter-desk.service';
import { CounterExchangeService } from './counter-exchange.service';
import { CounterPaperService } from './counter-paper.service';
import { CounterSummaryService } from './counter-summary.service';
import { CounterSalesService } from './counter-sales.service';

/** Counter mode (accounts brief P1–P4). */
@Module({
	imports: [
		AccountsTemplatesModule,
		AdminOrdersModule,
		CashModule,
		// Salesman and commission brief: every counter bill names its salesman and earns their commission.
		CommissionModule,
		DateRulesModule,
		DocumentsModule,
		// A business buyer's paper bill is refused while e-invoices must be registered.
		EDocsModule,
		// The GST return a paper bill goes into once its own month's is closed (`PaperMonths`).
		GstModule,
		InvoicingModule,
		LedgerModule,
		LocationsModule,
		OrdersSetupModule,
		// A paper bill's pieces that no place has come in as found, by a stock adjustment.
		PurchasingModule,
		ReturnsModule,
	],
	controllers: [CounterController],
	providers: [
		CounterSalesService,
		CounterDeskService,
		CounterExchangeService,
		CounterPaperService,
		CounterSummaryService,
	],
})
export class CounterModule {}
