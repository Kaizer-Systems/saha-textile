import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { AuthModule } from '../auth/auth.module';
import { CashModule } from '../cash/cash.module';
import { CompanyModule } from '../company/company.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { MailboxesModule } from '../mailboxes/mailboxes.module';
import { MediaModule } from '../media/media.module';
import { BillRegisterModule } from './bill-register';
import { FoundPieces } from './found-pieces.service';
import { InventorySettingsService } from './inventory-settings.service';
import { ShopDetailsService } from './shop-details.service';
import { CountAgainController, LateReceipts } from './late-receipts';
import { OpeningStockBooks } from './opening-stock-books';
import { OpeningStockService } from './opening-stock.service';
import {
	PurchaseEntriesController,
	PurchaseItemsController,
	PurchasePlacesController,
} from './purchase-entries.controller';
import { PurchaseEntriesService } from './purchase-entries.service';
import { PurchaseEntryBuilder } from './purchase-entry-builder';
import { PurchaseItemsService } from './purchase-items.service';
import { PurchaseLocations } from './purchase-locations';
import { PurchaseTwoPlacesReader } from './purchase-two-places';
import { DetailChangesModule } from '../details/detail-changes.module';
import { DocumentsModule } from '../documents/documents.module';
import { GstModule } from '../gst/gst.module';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { StockAdjustmentBooks } from './stock-adjustment-books';
import { StockAdjustmentPages, StockAdjustmentPagesController } from './stock-adjustment-pages';
import { PurchaseOrderDocument } from './purchase-order-document';
import { PurchaseOrdersController } from './purchase-orders.controller';
import { PurchaseOrdersService } from './purchase-orders.service';
import { PurchaseReturnUndoController } from './purchase-return-undo.controller';
import { PurchaseReturnUndoService } from './purchase-return-undo.service';
import { PurchaseReturnWriteOffController } from './purchase-return-write-off.controller';
import { PurchaseReturnWriteOffService } from './purchase-return-write-off.service';
import { PurchaseReturnsController } from './purchase-returns.controller';
import { PurchaseReturnsService } from './purchase-returns.service';
import { PurchasingPrints } from './purchasing-prints';
import { StockPrints } from './stock-prints';
import { PurchasingPrintsController } from './purchasing-prints.controller';
import { PurchasingSupport } from './purchasing-support';
import { StockApprovalsService } from './stock-approvals.service';
import { StockCountUndoController, StockCountUndoService } from './stock-count-undo.service';
import { StockCountsService } from './stock-counts.service';
import { StockReportsService } from './stock-reports.service';
import { StockWriter } from './stock-writer';
import { SupplierBills } from './supplier-bills';
import {
	InventorySettingsController,
	OpeningStockController,
	StockController,
	StockCountsController,
	ShopDetailsController,
	StockReportsController,
} from './stock.controller';
import { StockService } from './stock.service';
import { SuppliersController } from './suppliers.controller';
import { SuppliersService } from './suppliers.service';

/**
 * Purchases and stock (brief revision 2, accepted 2026-11-15): suppliers, purchase orders,
 * purchase entries, payments, returns and debit notes, stock with holds and approvals, counts,
 * opening stock, reorder and reports. Admin only.
 */
@Module({
	imports: [
		// The GST rates a purchase line can carry (RS-GST, owner lock 12 Dec 2026).
		AccountsTemplatesModule,
		AuthModule,
		MailboxesModule,
		MediaModule,
		DocumentsModule,
		LedgerModule,
		LocationsModule,
		OrdersSetupModule,
		// What a supplier's new name, GSTIN or address does to the papers that carry it.
		DetailChangesModule,
		// The one register of supplier papers, shared with expense bills, petty cash and claims.
		BillRegisterModule,
		// The cash a payment leaves, and the limit on cash to one person in a day.
		CashModule,
		// The day opening stock stands on follows the books' start, and a supplier's tax type the home State.
		CompanyModule,
		DateRulesModule,
		// The return that claimed a bill's credit (`CreditReturns`).
		GstModule,
	],
	controllers: [
		SuppliersController,
		PurchaseItemsController,
		PurchasePlacesController,
		PurchaseEntriesController,
		PurchaseOrdersController,
		PurchaseReturnsController,
		PurchaseReturnUndoController,
		PurchaseReturnWriteOffController,
		PurchasingPrintsController,
		StockController,
		StockAdjustmentPagesController,
		StockCountsController,
		StockCountUndoController,
		CountAgainController,
		OpeningStockController,
		StockReportsController,
		InventorySettingsController,
		ShopDetailsController,
	],
	providers: [
		StockAdjustmentBooks,
		StockAdjustmentPages,
		PurchasingSupport,
		SuppliersService,
		PurchaseItemsService,
		PurchaseLocations,
		PurchaseTwoPlacesReader,
		SupplierBills,
		PurchaseEntryBuilder,
		PurchaseEntriesService,
		PurchaseOrderDocument,
		PurchaseOrdersService,
		PurchaseReturnsService,
		PurchaseReturnUndoService,
		PurchaseReturnWriteOffService,
		PurchasingPrints,
		StockPrints,
		StockWriter,
		FoundPieces,
		StockService,
		StockCountsService,
		StockCountUndoService,
		LateReceipts,
		StockApprovalsService,
		OpeningStockService,
		OpeningStockBooks,
		StockReportsService,
		InventorySettingsService,
		ShopDetailsService,
	],
	exports: [ShopDetailsService, PurchaseEntriesService, FoundPieces],
})
export class PurchasingModule {}
