import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { AuthModule } from '../auth/auth.module';
import { BlogModule } from '../blog/blog.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { MediaModule } from '../media/media.module';
import { AdminAddonTemplatesController } from './admin-addon-templates.controller';
import { AdminBundleBuilderController, AdminBundlePriceMethodsController } from './bundles/admin-bundles.controller';
import { BundleAdminService } from './bundles/bundle-admin.service';
import { AdminFaqController, AdminQuestionsController, FaqController, QuestionsController } from './content.controller';
import { AdminProductsController } from './admin-products.controller';
import { AdminProductDraftsController } from './admin-product-drafts.controller';
import { AdminProductTagsController } from './admin-product-tags.controller';
import { ProductBulkService } from './product-bulk.service';
import { ProductDraftsService } from './product-drafts.service';
import { ProductTagsService } from './product-tags.service';
import { AdminRedirectsController } from './admin-redirects.controller';
import { AdminSearchTermsController, AdminStorefrontSettingsController } from './admin-search-terms.controller';
import { AdminTaxonomyController } from './admin-taxonomy.controller';
import { CatalogPublicService } from './catalog-public.service';
import { CatalogRateLimit } from './catalog-rate-limit';
import { CatalogSearchController } from './catalog-search.controller';
import { CatalogService } from './catalog.service';
import { CategoriesController } from './categories.controller';
import { ContentService } from './content.service';
import { HsnRateCheck } from './hsn-rate-check.service';
import { LegacyAddressesService } from './legacy-addresses.service';
import { PickedCategories } from './picked-categories';
import { ProductBuilderService } from './product-builder.service';
import { ProductsController } from './products.controller';
import { RecentPurchasesService } from './recent-purchases.service';
import { SearchInsightsService } from './search-insights.service';
import { SearchTermsService } from './search-terms.service';
import { SearchVocabularyService } from './search-vocabulary.service';
import { StockAlertsController } from './stock-alerts.controller';
import { StorefrontCatalogController } from './storefront-catalog.controller';
import { ShareSettingsService } from './share-settings.service';
import { ShopAddresses } from './shop-addresses.service';
import { StorefrontSettingsService } from './storefront-settings.service';
import { TaxonomyService } from './taxonomy.service';

@Module({
	// AccountsTemplatesModule: the bundle checks' GST bands, and whether a product's HSN has a GST rate today, from
	// RS-HSN-RATES (owner lock 12 Dec 2026).
	// DateRulesModule: the days a set is sold on.
	// MediaModule: the YouTube tab and the X account of Storefront settings.
	imports: [AuthModule, BlogModule, AccountsTemplatesModule, DateRulesModule, MediaModule],
	controllers: [
		ProductsController,
		CategoriesController,
		AdminRedirectsController,
		AdminSearchTermsController,
		AdminStorefrontSettingsController,
		AdminProductsController,
		AdminBundleBuilderController,
		AdminBundlePriceMethodsController,
		AdminProductDraftsController,
		AdminProductTagsController,
		AdminTaxonomyController,
		AdminAddonTemplatesController,
		StorefrontCatalogController,
		StockAlertsController,
		CatalogSearchController,
		FaqController,
		AdminFaqController,
		QuestionsController,
		AdminQuestionsController,
	],
	providers: [
		ProductBuilderService,
		BundleAdminService,
		ProductBulkService,
		ProductDraftsService,
		ProductTagsService,
		TaxonomyService,
		CatalogService,
		CatalogPublicService,
		CatalogRateLimit,
		ContentService,
		HsnRateCheck,
		LegacyAddressesService,
		PickedCategories,
		RecentPurchasesService,
		SearchInsightsService,
		SearchTermsService,
		SearchVocabularyService,
		ShareSettingsService,
		StorefrontSettingsService,
		ShopAddresses,
	],
	// HsnRateCheck: the Worklist's live products whose HSN has no GST rate.
	// ShopAddresses: the counts of Settings › Languages.
	exports: [
		CatalogPublicService,
		CatalogRateLimit,
		CatalogService,
		HsnRateCheck,
		PickedCategories,
		ProductBuilderService,
		ShopAddresses,
	],
})
export class CatalogModule {}
