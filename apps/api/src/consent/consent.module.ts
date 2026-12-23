import { Global, Module } from '@nestjs/common';

import { CatalogModule } from '../catalog/catalog.module';
import { AccountOffersController } from './account-offers.controller';
import { AdminCustomerOffersController } from './admin-customer-offers.controller';
import { MarketingConsentService } from './marketing-consent.service';
import { NewsletterService } from './newsletter.service';
import { OfferLinks } from './offer-links';
import { NewsletterController, OffersController } from './offers.controller';

/**
 * Marketing consent: offers by email and SMS (consent brief, all 13 cards approved by the owner on 23 Dec 2026). Global,
 * because sign-up, activation, contact changes, the customer page, the senders and the coupon checks all read or write
 * the one consent record through `MarketingConsentService`.
 */
@Global()
@Module({
	imports: [CatalogModule],
	controllers: [AccountOffersController, OffersController, NewsletterController, AdminCustomerOffersController],
	providers: [MarketingConsentService, NewsletterService, OfferLinks],
	exports: [MarketingConsentService, OfferLinks],
})
export class ConsentModule {}
