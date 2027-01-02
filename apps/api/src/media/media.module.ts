import { Module } from '@nestjs/common';

import { DateRulesModule } from '../date-rules/date-rules.module';
import { AdminContentController } from './admin-content.controller';
import { AdminMediaController } from './admin-media.controller';
import { AdminMediaProfilesController } from './admin-media-profiles.controller';
import { AdminReviewsController } from './admin-reviews.controller';
import { BrandService } from './brand.service';
import { ContentBlocksService } from './content-blocks.service';
import { MediaProfilesService } from './media-profiles.service';
import { MediaService } from './media.service';
import { ReviewsService } from './reviews.service';
import {
	CatalogReviewsController,
	StorefrontMediaController,
	StorefrontReviewsController,
} from './storefront-media.controller';
import { YouTubeService } from './youtube.service';
import { AdminMediaLibraryController } from './admin-media-library.controller';
import { AdminMediaSharingController } from './admin-media-sharing.controller';
import { MediaLibraryService } from './media-library.service';
import { MediaReplaceService } from './media-replace.service';
import { EmailPicturesService } from './email-pictures.service';
import { MediaSharingService } from './media-sharing.service';
import { MediaStorageService } from './media-storage.service';
import { MediaZipsService } from './media-zips.service';
import { ShareController } from './share.controller';

/** Media pipeline HTTP surface (owner log § Media). The worker composes the same use cases. */
@Module({
	// DateRulesModule: when a banner shows.
	imports: [DateRulesModule],
	controllers: [
		AdminMediaLibraryController,
		AdminMediaSharingController,
		AdminMediaProfilesController,
		ShareController,
		AdminMediaController,
		AdminContentController,
		AdminReviewsController,
		StorefrontMediaController,
		StorefrontReviewsController,
		CatalogReviewsController,
	],
	providers: [
		MediaLibraryService,
		MediaReplaceService,
		EmailPicturesService,
		MediaSharingService,
		MediaStorageService,
		MediaZipsService,
		MediaProfilesService,
		MediaService,
		ContentBlocksService,
		YouTubeService,
		ReviewsService,
		BrandService,
	],
	// Business documents print the Brand Kit logo (purchase orders, po05); Storefront settings saves the X account and the
	// YouTube tab.
	exports: [BrandService, YouTubeService],
})
export class MediaModule {}
