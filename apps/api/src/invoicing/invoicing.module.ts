import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { DocumentsModule } from '../documents/documents.module';
import { EDocsModule } from '../edocs/edocs.module';
import { LedgerModule } from '../ledger/ledger.module';
import { OrdersModule } from '../orders/orders.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { AccountHoldService } from './account-hold.service';
import { BooksDocumentsService } from './books-documents.service';
import { InvoicePdfService } from './invoice-pdf.service';
import { AccountsInvoicesController, InvoicesController, ShopInvoicesController } from './invoices.controller';
import { InvoicesService } from './invoices.service';

/** Tax invoices issued at dispatch (accounts brief D1), and the debit note for an extra charge on one (30 Nov). */
@Module({
	// AccountsTemplatesModule: each line's GST rate from RS-HSN-RATES (owner lock 12 Dec 2026). OrdersModule: the
	// shopper's own-order check for the buyer's invoice download (Order to Invoice brief, pictures 6 and 10).
	imports: [LedgerModule, OrdersSetupModule, DocumentsModule, EDocsModule, AccountsTemplatesModule, OrdersModule],
	controllers: [InvoicesController, AccountsInvoicesController, ShopInvoicesController],
	providers: [InvoicesService, BooksDocumentsService, AccountHoldService, InvoicePdfService],
	// InvoicePdfService: the payment reminder email attaches the invoice (admin orders' CreditRemindersService).
	exports: [InvoicesService, BooksDocumentsService, AccountHoldService, InvoicePdfService],
})
export class InvoicingModule {}
