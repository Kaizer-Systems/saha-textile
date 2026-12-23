import { Module } from '@nestjs/common';

import { AdminOrdersModule } from '../admin-orders/admin-orders.module';
import { DocumentsModule } from '../documents/documents.module';
import { GiftCardsModule } from '../gift-cards/gift-cards.module';
import { InvoicingModule } from '../invoicing/invoicing.module';
import { LocationsModule } from '../locations/locations.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { StockOutNotesController } from './stock-out-notes.controller';
import { NoteInvoiceService } from './note-invoice.service';
import { StockOutNotesService } from './stock-out-notes.service';

/** Stock-out notes on the order page (Order to Invoice brief). */
@Module({
	// GiftCardsModule: the promotional share of pieces left out goes back to its cards with the note (OS-18).
	imports: [AdminOrdersModule, DocumentsModule, GiftCardsModule, InvoicingModule, LocationsModule, OrdersSetupModule],
	controllers: [StockOutNotesController],
	providers: [StockOutNotesService, NoteInvoiceService],
	exports: [StockOutNotesService, NoteInvoiceService],
})
export class StockOutNotesModule {}
