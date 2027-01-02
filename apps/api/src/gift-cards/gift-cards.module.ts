import { Module } from '@nestjs/common';
import { SharpGiftCardArt } from '@saha-textile/adapters-image-sharp';
import { BullMqGiftCardSendQueue } from '@saha-textile/adapters-queue-bullmq';

import { REDIS_ANSWER } from '../infra/redis-answer';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { CurrencyModule } from '../currency/currency.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { DocumentsModule } from '../documents/documents.module';
import { GeoModule } from '../geo/geo.module';
import { LedgerModule } from '../ledger/ledger.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { WalletModule } from '../wallet/wallet.module';
import { AdminGiftCardDesignsController, AdminGiftCardsController } from './gift-cards-admin.controller';
import { GiftCardCatalogueService } from './gift-card-catalogue.service';
import { GiftCardCodes } from './gift-card-codes';
import { GiftCardNotices } from './gift-card-notices';
import { GiftCardPicturesService } from './gift-card-pictures.service';
import { GiftCardSweep } from './gift-card-sweep';
import { GIFT_CARD_ART, GIFT_CARD_CODES, GIFT_CARD_SEND_QUEUE } from './gift-card-tokens';
import {
	GiftCardPictureController,
	ShopGiftCardPageController,
	ShopGiftCardsController,
} from './gift-cards.controller';
import { GiftCardsService } from './gift-cards.service';

/**
 * Gift cards (brief "Gift cards: buying, giving, spending and the books", approved 7 Dec 2026): the product's occasions
 * and designs, Settings › Gift cards, the cards and their dated lots, the shop's gift card pages and account, the admin's
 * Customers › Gift cards, the pictures, and the round that issues, sends, lapses and reminds.
 */
@Module({
	// GeoModule: a card sent abroad has its mobile number checked against its country's lengths (question h, 23 Dec 2026).
	imports: [
		LedgerModule,
		OrdersSetupModule,
		CurrencyModule,
		DateRulesModule,
		DocumentsModule,
		WalletModule,
		GeoModule,
	],
	controllers: [
		ShopGiftCardPageController,
		ShopGiftCardsController,
		GiftCardPictureController,
		AdminGiftCardsController,
		AdminGiftCardDesignsController,
	],
	providers: [
		GiftCardCatalogueService,
		GiftCardsService,
		GiftCardNotices,
		GiftCardPicturesService,
		GiftCardSweep,
		{
			provide: GIFT_CARD_CODES,
			inject: [APP_CONFIG],
			useFactory: (config: AppConfig) => new GiftCardCodes(config),
		},
		{ provide: GIFT_CARD_ART, useFactory: () => new SharpGiftCardArt() },
		{
			provide: GIFT_CARD_SEND_QUEUE,
			inject: [APP_CONFIG],
			useFactory: (config: AppConfig) => new BullMqGiftCardSendQueue(config.redis, REDIS_ANSWER),
		},
	],
	exports: [GiftCardsService, GiftCardCatalogueService],
})
export class GiftCardsModule {}
