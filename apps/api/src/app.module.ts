import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';

import { AdminModule } from './admin/admin.module';
import { AuthModule } from './auth/auth.module';
import { BlogModule } from './blog/blog.module';
import { LegalPagesModule } from './legal/legal-pages.module';
import { PageBuilderModule } from './page-builder/page-builder.module';
import { AccountsTemplatesRoutesModule } from './accounts-templates/accounts-templates-routes.module';
import { DateRulesModule } from './date-rules/date-rules.module';
import { EventsModule } from './events/events.module';
import { MailboxesModule } from './mailboxes/mailboxes.module';
import { PurchasingModule } from './purchasing/purchasing.module';
import { CompanyModule } from './company/company.module';
import { LedgerModule } from './ledger/ledger.module';
import { ReturnsModule } from './returns/returns.module';
import { SelfInvoicesModule } from './self-invoices/self-invoices.module';
import { GovCorrectionsModule } from './gov-corrections/gov-corrections.module';
import { CashModule } from './cash/cash.module';
import { CounterModule } from './counter/counter.module';
import { TransfersModule } from './transfers/transfers.module';
import { BanksModule } from './banks/banks.module';
import { GstReportsModule } from './gst/gst-reports.module';
import { ReportsModule } from './reports/reports.module';
import { InsightsModule } from './insights/insights.module';
import { AssetsModule } from './assets/assets.module';
import { ExpenseBillsModule } from './expense-bills/expense-bills';
import { ExportsModule } from './exports/exports.service';
import { PayrollModule } from './payroll/payroll.module';
import { GstSetOffModule } from './gst/gst-set-off.module';
import { GstModule } from './gst/gst.module';
import { OrderRoutingModule } from './routing/order-routing.module';
import { OrderShipsFromModule } from './routing/order-ships-from.module';
import { StockOutNotesModule } from './stock-out-notes/stock-out-notes.module';
import { LocationReachGuard } from './locations/location-reach.guard';
import { LocationsModule } from './locations/locations.module';
import { DocumentsModule } from './documents/documents.module';
import { ShippingModule } from './shipping/shipping.module';
import { StoreLocationsModule } from './stores/store-locations.module';
import { CommunicationsModule } from './communications/communications.module';
import { DeliveryReportsModule } from './delivery-reports/delivery-reports.module';
import { CountriesModule } from './countries/countries.module';
import { LanguagesModule } from './languages/languages.module';
import { WalletModule } from './wallet/wallet.module';
import { GiftCardsModule } from './gift-cards/gift-cards.module';
import { DeliveryBillsModule } from './delivery-bills/delivery-bills.module';
import { FileImportsModule } from './file-imports/file-imports.module';
import { DisputesModule } from './disputes/disputes.module';
import { WishlistModule } from './wishlist/wishlist.module';
import { CartLinesModule } from './cart/cart-lines.module';
import { CookieAudienceGuard } from './common/cookie-audience.guard';
import { CsrfGuard } from './common/csrf.guard';
import { OnceInterceptor } from './common/once/once.interceptor';
import { RefreshReuseGuard } from './auth/refresh-reuse.guard';
import { SessionGuard } from './auth/session.guard';
import { CatalogModule } from './catalog/catalog.module';
import { type AppConfig, loadConfig } from './config/app-config';
import { ConfigModule } from './config/config.module';
import { CurrencyModule } from './currency/currency.module';
import { FxModule } from './fx/fx.module';
import { AddressesModule } from './addresses/addresses.module';
import { AdminOrdersModule } from './admin-orders/admin-orders.module';
import { BusinessSetOffModule } from './business-set-off/business-set-off.module';
import { PartyOpeningsModule } from './party-openings/party-openings.module';
import { ShopCheckoutModule } from './shop-checkout/shop-checkout.module';
import { GeoModule } from './geo/geo.module';
import { OrdersSetupModule } from './orders-setup/orders-setup.module';
import { HealthModule } from './health/health.module';
import { MediaModule } from './media/media.module';
import { PersistenceModule } from './infra/persistence.module';
import { ClusterModule } from './infra/cluster/cluster.module';
import { OrdersModule } from './orders/orders.module';
import { PrivacyModule } from './privacy/privacy.module';
import { ConsentModule } from './consent/consent.module';
import { PromotionsModule } from './promotions/promotions.module';
import { SecurityModule } from './security/security.module';
import { StorefrontModule } from './storefront/storefront.module';
import { OpsModule } from './ops/ops.module';
import { CriticalCssModule } from './critical-css/critical-css.module';
import { SandboxModule } from './sandbox/sandbox.module';

/**
 * Composition root.
 *
 * `forRoot` takes the configuration rather than letting each module read `process.env`, so
 * the application a caller composes is genuinely the one it was handed. Omitting the
 * argument loads from the environment, which is what process startup wants.
 */
/** How the application is composed: `background` is true only for the long-running API (`main.ts`). */
export interface AppModuleOptions {
	readonly background?: boolean;
}

@Module({})
export class AppModule {
	static forRoot(config: AppConfig = loadConfig(), options: AppModuleOptions = {}): DynamicModule {
		return {
			module: AppModule,
			imports: [
				ConfigModule.forRoot(config),
				PersistenceModule,
				// Leases for timed jobs, start-up tasks, change signals, shared limits and the drain (droplet brief
				// round 3). After PersistenceModule, so the database connection starts before any start-up task runs. Timed
				// jobs and the change stream run only in the long-running API; scripts and tools always exit.
				ClusterModule.forRoot({ background: options.background ?? false }),
				HealthModule,
				CatalogModule,
				CurrencyModule,
				FxModule,
				OrdersSetupModule,
				GeoModule,
				AddressesModule,
				AdminOrdersModule,
				BusinessSetOffModule,
				PartyOpeningsModule,
				ShopCheckoutModule,
				PromotionsModule,
				CartLinesModule,
				OrdersModule,
				AuthModule,
				AdminModule,
				SecurityModule,
				StorefrontModule,
				PrivacyModule,
				ConsentModule,
				MediaModule,
				BlogModule,
				LegalPagesModule,
				PageBuilderModule,
				DateRulesModule,
				EventsModule,
				StoreLocationsModule,
				ShippingModule,
				CommunicationsModule,
				// Delivery reports from the message provider, behind MSG91_RECEIPT_TOKEN (404 until it is set).
				DeliveryReportsModule,
				MailboxesModule,
				PurchasingModule,
				CompanyModule,
				AccountsTemplatesRoutesModule,
				LocationsModule,
				LedgerModule,
				ReturnsModule,
				SelfInvoicesModule,
				GovCorrectionsModule,
				CashModule,
				CounterModule,
				TransfersModule,
				BanksModule,
				GstModule,
				GstSetOffModule,
				GstReportsModule,
				ReportsModule,
				InsightsModule,
				AssetsModule,
				PayrollModule,
				ExportsModule,
				ExpenseBillsModule,
				OrderRoutingModule,
				OrderShipsFromModule,
				StockOutNotesModule,
				DocumentsModule,
				WishlistModule,
				WalletModule,
				GiftCardsModule,
				DisputesModule,
				DeliveryBillsModule,
				FileImportsModule,
				LanguagesModule,
				CountriesModule,
				OpsModule,
				// The shop's critical CSS shared by every shop copy (F-SHARED-CSS); 404 until SHOP_SERVER_TOKEN is set.
				CriticalCssModule,
				// The API sandbox's own routes exist only in sandbox mode (portal brief A5).
				// (`?.`: a caller may compose the app from a partial configuration, as tests do.)
				...(config.sandbox?.enabled ? [SandboxModule] : []),
			],
			providers: [
				// Ordered deliberately, and the order is itself a security property.
				//
				// Reuse detection runs FIRST, ahead of CSRF. A refresh token that was already
				// rotated away is proof of compromise however the request is shaped, and letting
				// CsrfGuard reject it first meant the family was never revoked: an attacker
				// holding only a stolen refresh cookie got a quiet 403 while the legitimate
				// session kept working and no security event was recorded. It costs nothing
				// elsewhere — the guard returns immediately unless the handler is marked
				// `@RotatesSession()`.
				// First of all: decide which audience's cookies this route reads (admin or
				// storefront), so every guard below looks at the right session.
				{ provide: APP_GUARD, useClass: CookieAudienceGuard },
				{ provide: APP_GUARD, useClass: RefreshReuseGuard },
				// Applied to every route: unsafe methods carrying a session cookie must echo the
				// double-submit token. Registering it globally means a new controller is protected
				// by default instead of by remembering to opt in.
				{ provide: APP_GUARD, useClass: CsrfGuard },
				// Runs after CSRF: a forged request is rejected before it is ever authenticated.
				// Routes opt out with @Public(); everything else needs a valid session cookie.
				{ provide: APP_GUARD, useClass: SessionGuard },
				// After the session: a record under an admin route answers only to users whose stores reach it (V-19;
				// owner, 2026-12-06). Out of reach reads exactly like a missing record.
				{ provide: APP_GUARD, useClass: LocationReachGuard },
				// After every guard, so a save that was done already is answered by the rights the person has now.
				{ provide: APP_INTERCEPTOR, useClass: OnceInterceptor },
			],
		};
	}
}
