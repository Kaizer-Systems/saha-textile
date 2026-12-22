import { Module } from '@nestjs/common';

import { AdminOrdersModule } from '../admin-orders/admin-orders.module';
import { DocumentsModule } from '../documents/documents.module';
import { InvoicingModule } from '../invoicing/invoicing.module';
import { LocationsModule } from '../locations/locations.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { StockOutNotesController } from './stock-out-notes.controller';
import { NoteInvoiceService } from './note-invoice.service';
import { StockOutNotesService } from './stock-out-notes.service';

/** Stock-out notes on the order page (Order to Invoice brief). */
@Module({
	imports: [AdminOrdersModule, DocumentsModule, InvoicingModule, LocationsModule, OrdersSetupModule],
	controllers: [StockOutNotesController],
	providers: [StockOutNotesService, NoteInvoiceService],
	exports: [StockOutNotesService, NoteInvoiceService],
})
export class StockOutNotesModule {}
