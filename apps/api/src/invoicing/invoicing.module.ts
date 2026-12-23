import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { DocumentsModule } from '../documents/documents.module';
import { EDocsModule } from '../edocs/edocs.module';
import { LedgerModule } from '../ledger/ledger.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { AccountHoldService } from './account-hold.service';
import { BooksDocumentsService } from './books-documents.service';
import { AccountsInvoicesController, InvoicesController } from './invoices.controller';
import { InvoicesService } from './invoices.service';

/** Tax invoices issued at dispatch (accounts brief D1), and the debit note for an extra charge on one (30 Nov). */
@Module({
	// AccountsTemplatesModule: each line's GST rate from RS-HSN-RATES (owner lock 12 Dec 2026).
	imports: [LedgerModule, OrdersSetupModule, DocumentsModule, EDocsModule, AccountsTemplatesModule],
	controllers: [InvoicesController, AccountsInvoicesController],
	providers: [InvoicesService, BooksDocumentsService, AccountHoldService],
	exports: [InvoicesService, BooksDocumentsService, AccountHoldService],
})
export class InvoicingModule {}
