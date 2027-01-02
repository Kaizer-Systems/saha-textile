import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { PageBlocksService } from './page-blocks.service';
import { PageGoLiveService } from './page-go-live.service';
import { PagePreviewService } from './page-preview.service';
import {
	AdminPageBlocksController,
	AdminPageBuilderController,
	AdminPageGoLiveController,
	AdminPagePreviewController,
	AdminBundlePreviewController,
	StorefrontPageLayoutController,
	StorefrontPreviewController,
} from './page-builder.controller';
import { PageBuilderService } from './page-builder.service';
import { PageRowNotes } from './page-row-notes';

/** Page Builder (brief revision 2, every recommendation accepted 2026-11-17): pages, layouts, drafts. */
@Module({
	// CatalogModule: the products of a page's rows by category, by tag or picked.
	imports: [AuthModule, CatalogModule, DateRulesModule],
	controllers: [
		AdminPageBuilderController,
		AdminPageBlocksController,
		AdminPageGoLiveController,
		AdminPagePreviewController,
		AdminBundlePreviewController,
		StorefrontPageLayoutController,
		StorefrontPreviewController,
	],
	providers: [PageBuilderService, PageBlocksService, PagePreviewService, PageGoLiveService, PageRowNotes],
	exports: [PageGoLiveService],
})
export class PageBuilderModule {}
