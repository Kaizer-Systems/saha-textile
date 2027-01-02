import { Module } from '@nestjs/common';

import { AddressesModule } from '../addresses/addresses.module';

import { AuthModule } from '../auth/auth.module';
import { CashModule } from '../cash/cash.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CurrencyModule } from '../currency/currency.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { EDocsOrderBridge, eInvoicePortFrom, eWayBillPortFrom } from '../edocs/edocs-order-bridge';
import { EDocsModule } from '../edocs/edocs.module';
import { GeoModule } from '../geo/geo.module';
import { APP_CONFIG } from '../config/app-config';
import { buildCheckoutGateways, buildPaymentRequestPorts } from '../infra/payment-gateway-factory';
import { ProviderSignIns } from '../infra/provider-sign-ins';
import {
	CHECKOUT_GATEWAYS,
	EINVOICE_PORT,
	EWAYBILL_PORT,
	INR_PAYMENT_GATEWAY,
	PAYMENT_REQUEST_PORTS,
} from '../infra/tokens';
import { ShippingModule } from '../shipping/shipping.module';
import { WalletModule } from '../wallet/wallet.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { OrderPictures } from '../orders/order-pictures';
import { ReturnableAtSale } from '../orders/returnable-at-sale';
import { AdminCartService } from './admin-cart.service';
import { AdminOrderCreateService } from './admin-order-create.service';
import {
	AdminBusinessAddressesController,
	AdminBusinessReceiptsController,
	AdminCouponTryController,
	AdminOrdersController,
} from './admin-orders.controller';
import { AdminOrdersService } from './admin-orders.service';
import { AccountMoneyService } from '../party-openings/account-money.service';
import { ParcelEndStatesController } from './parcel-end-states.controller';
import { ParcelEndStatesService } from './parcel-end-states.service';
import { BusinessAddressesService } from './business-addresses.service';
import { BusinessReceiptEmail } from './business-receipt-email';
import { BusinessReceiptsService } from './business-receipts.service';
import { BusinessReceiptUndoController, OrderPaymentUndoController } from './receipt-undo.controller';
import { ReceiptUndoService } from './receipt-undo.service';
import { LateOrderNotices } from './late-order-notices';
import { OrderNoticesService } from './order-notices.service';
import { InvoicingModule } from '../invoicing/invoicing.module';
import { LedgerModule } from '../ledger/ledger.module';
import { OrderRoutingModule } from '../routing/order-routing.module';
import { FxModule } from '../fx/fx.module';
import { GiftCardsModule } from '../gift-cards/gift-cards.module';
import { GstModule } from '../gst/gst.module';
import { LocationsModule } from '../locations/locations.module';
import { OrderStock } from './order-stock';
import { PieceHolds } from './piece-holds';
import { ParcelChallansService } from './parcel-challans.service';
import { OpenOrdersService } from './open-orders.service';
import { PayPageController } from './pay-page.controller';
import { PaymentRequestSweep } from './payment-request-sweep';
import { CreditReminderRound } from './credit-reminder-round';
import { CreditRemindersService } from './credit-reminders.service';
import { PaymentRequestsService } from './payment-requests.service';
import { RupeeOrderController } from './rupee-order.controller';
import { RupeeOrderService } from './rupee-order.service';

/** The admin ordering system (orders and checkout brief, approved 2026-11-20). */
@Module({
	imports: [
		EDocsModule,
		// GeoModule: OrderStock reads PIN districts to send an order from a place near the buyer (Order to Invoice brief).
		GeoModule,
		OrderRoutingModule,
		InvoicingModule,
		LedgerModule,
		AuthModule,
		CatalogModule,
		CurrencyModule,
		OrdersSetupModule,
		AddressesModule,
		ShippingModule,
		WalletModule,
		// Brief 26 revision 8 (R8-D2): the gateways' agreed charges for a paid request.
		FxModule,
		// V-19: the order list follows the store access of whoever reads it.
		LocationsModule,
		// B10-PROMO: a cancelled order's promotional gift card money goes back to its cards.
		GiftCardsModule,
		// The return a parcel's challan goes into when the parcel is keyed after its month's GSTR-1 (`PaperMonths`).
		GstModule,
		// A-65: cash staff take on an order or a business's account, against the limit on cash from one person.
		CashModule,
		// Part 9: the days a parcel left and came, the days money may be given, and the day an order was taken.
		DateRulesModule,
	],
	controllers: [
		AdminOrdersController,
		AdminCouponTryController,
		AdminBusinessReceiptsController,
		AdminBusinessAddressesController,
		PayPageController,
		// A-31: "Cheque bounced" and "Receipt entered wrongly", on an order payment and on a business receipt.
		OrderPaymentUndoController,
		BusinessReceiptUndoController,
		// A parcel marked delivered, come back or lost by mistake goes back to "on the way".
		ParcelEndStatesController,
		// "Switch to ₹" on an unpaid order in another currency.
		RupeeOrderController,
	],
	providers: [
		AdminCartService,
		AdminOrdersService,
		BusinessReceiptsService,
		BusinessReceiptEmail,
		AccountMoneyService,
		ReceiptUndoService,
		BusinessAddressesService,
		AdminOrderCreateService,
		OrderStock,
		// OS-12, OS-14: what the stock does with pieces a stock-out note marked "Can't go".
		PieceHolds,
		// Order to Invoice brief, picture 17: a parcel's delivery challans.
		ParcelChallansService,
		// How a parcel ends without reaching the buyer (come back, lost), and the order's status worked out from it.
		ParcelEndStatesService,
		RupeeOrderService,
		PaymentRequestsService,
		PaymentRequestSweep,
		// Order to Invoice brief, picture 18: payment reminders for a tax invoice on credit, and their timed round.
		CreditRemindersService,
		CreditReminderRound,
		OpenOrdersService,
		// Freezes on every line sold whether it can be returned; the shop's checkout and the counter use it too.
		ReturnableAtSale,
		// Where the photo of an order's line lies today, for the order page, its notes and its emails.
		OrderPictures,
		OrderNoticesService,
		// The messages of an order change that a stopped server left behind.
		LateOrderNotices,
		{
			provide: CHECKOUT_GATEWAYS,
			useFactory: buildCheckoutGateways,
			inject: [APP_CONFIG, INR_PAYMENT_GATEWAY, ProviderSignIns],
		},
		{ provide: PAYMENT_REQUEST_PORTS, useFactory: buildPaymentRequestPorts, inject: [CHECKOUT_GATEWAYS] },
		// No e-invoice or e-way bill integration yet: Raise falls back to typing the details by hand.
		{ provide: EINVOICE_PORT, inject: [EDocsOrderBridge], useFactory: eInvoicePortFrom },
		{ provide: EWAYBILL_PORT, inject: [EDocsOrderBridge], useFactory: eWayBillPortFrom },
	],
	exports: [
		AccountMoneyService,
		AdminCartService,
		AdminOrdersService,
		OrderStock,
		PieceHolds,
		ParcelEndStatesService,
		OrderPictures,
		OrderNoticesService,
		PaymentRequestsService,
		ReturnableAtSale,
		PAYMENT_REQUEST_PORTS,
		CHECKOUT_GATEWAYS,
	],
})
export class AdminOrdersModule {}
