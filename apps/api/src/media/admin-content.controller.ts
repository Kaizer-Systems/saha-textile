import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	Param,
	Post,
	Put,
	Query,
	ServiceUnavailableException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	BrandAppLinkCheck,
	type BrandAppLinkResult,
	type BrandKitView,
	type BrandLoaderFile,
	BrandLoaderUpload,
	BrandSettings,
	type ContentBlock,
	ContentBlockUpdate,
	ContentBlockListQuery,
	type HomeHeroLayout,
	StorefrontHomeSettings,
	type YouTubeFeedStatus,
	type YouTubeSettings,
	YouTubeSettingsUpdate,
	YouTubeValidateRequest,
	type YouTubeValidateResponse,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, type AuthenticatedPrincipal, RequirePermissions } from '../auth/session.guard';
import { codedRefusal } from '../common/coded-refusal';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { checkAppLink } from './app-link-check';
import { BrandService } from './brand.service';
import { ContentBlocksService } from './content-blocks.service';
import { YouTubeService } from './youtube.service';
import { NotPlaceBound } from '../locations/place.decorator';

/** Who saves, for the edit log. */
const by = (principal: AuthenticatedPrincipal | undefined): string | null => principal?.userId ?? null;

/** Banners, the home hero layout, and YouTube settings (admin). */
@ApiTags(API_TAGS.media)
@Audience('admin')
@NotPlaceBound('the shop’s content blocks are the same for every location')
@Controller('admin')
export class AdminContentController {
	constructor(
		private readonly blocks: ContentBlocksService,
		private readonly youtube: YouTubeService,
		private readonly brand: BrandService,
	) {}

	@Get('settings/brand')
	@RequirePermissions('setting.index')
	@ApiOperation({ operationId: 'getBrandKit', summary: 'The Brand Kit settings' })
	brandKit(): Promise<BrandKitView> {
		return this.brand.adminView();
	}

	@Put('settings/brand')
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'saveBrandKit', summary: 'Save the Brand Kit' })
	saveBrandKit(
		@Body(new ZodValidationPipe(BrandSettings)) body: BrandSettings,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<BrandSettings> {
		return this.brand.save(body, by(principal));
	}

	/** A loading animation file (loader brief version 3): checked, cleaned if an SVG, kept on the CDN as it is. */
	@Post('settings/brand/loader-files')
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'uploadBrandLoaderFile', summary: 'Upload a light or dark loading animation file' })
	uploadBrandLoaderFile(
		@Body(new ZodValidationPipe(BrandLoaderUpload)) body: BrandLoaderUpload,
	): Promise<BrandLoaderFile> {
		return this.brand.uploadLoaderFile(body);
	}

	@Post('settings/brand/app-link')
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({
		operationId: 'checkBrandAppLink',
		summary: 'Check that a Google Play or App Store address belongs to a real app',
	})
	async checkBrandAppLink(
		@Body(new ZodValidationPipe(BrandAppLinkCheck)) body: BrandAppLinkCheck,
	): Promise<BrandAppLinkResult> {
		const result = await checkAppLink(body);
		if (!result)
			throw new ServiceUnavailableException(
				codedRefusal('app_store_unreachable', 'The store could not be reached', 'url'),
			);
		return result;
	}

	@Get('content-blocks')
	@RequirePermissions('theme_option.index')
	@ApiOperation({ operationId: 'listContentBlocks', summary: 'Banners by owner and position' })
	list(@Query(new ZodValidationPipe(ContentBlockListQuery)) query: ContentBlockListQuery): Promise<ContentBlock[]> {
		return this.blocks.list(query);
	}

	@Put('content-blocks')
	@RequirePermissions('theme_option.edit')
	@ApiOperation({ operationId: 'saveContentBlock', summary: 'Create or replace the banner at its position and slot' })
	save(
		@Body(new ZodValidationPipe(ContentBlockUpdate)) body: ContentBlockUpdate,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<ContentBlock> {
		return this.blocks.upsert(body, by(principal));
	}

	@Delete('content-blocks/:key')
	@HttpCode(204)
	@RequirePermissions('theme_option.edit')
	@ApiOperation({ operationId: 'deleteContentBlock', summary: 'Remove a banner' })
	remove(@Param('key') key: string, @Principal() principal?: AuthenticatedPrincipal): Promise<void> {
		return this.blocks.remove(key, by(principal));
	}

	@Get('settings/home-hero')
	@RequirePermissions('theme_option.index')
	@ApiOperation({ operationId: 'getHomeHeroLayout', summary: 'The selected home hero layout' })
	async heroLayout(): Promise<StorefrontHomeSettings> {
		return { heroLayout: await this.blocks.heroLayout() };
	}

	@Put('settings/home-hero')
	@RequirePermissions('theme_option.edit')
	@ApiOperation({ operationId: 'setHomeHeroLayout', summary: 'Select the home hero layout' })
	async setHeroLayout(
		@Body(new ZodValidationPipe(StorefrontHomeSettings)) body: StorefrontHomeSettings,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<{ heroLayout: HomeHeroLayout }> {
		return { heroLayout: await this.blocks.setHeroLayout(body.heroLayout, by(principal)) };
	}

	@Post('youtube/validate')
	@HttpCode(200)
	@RequirePermissions('product.edit')
	@ApiOperation({
		operationId: 'validateYouTubeVideo',
		summary: 'Normalise a pasted YouTube link and confirm the video',
	})
	validate(
		@Body(new ZodValidationPipe(YouTubeValidateRequest)) body: YouTubeValidateRequest,
	): Promise<YouTubeValidateResponse> {
		return this.youtube.validate(body.input);
	}

	// The YouTube tab of Store Front › Storefront settings asks what its page and the page's other two tabs ask.
	@Get('youtube/settings')
	@RequirePermissions('theme_option.index')
	@ApiOperation({ operationId: 'getYouTubeSettings', summary: 'YouTube rail settings' })
	settings(): Promise<YouTubeSettings> {
		return this.youtube.getSettings();
	}

	@Get('youtube/status')
	@RequirePermissions('theme_option.index')
	@ApiOperation({
		operationId: 'getYouTubeStatus',
		summary: 'When the YouTube cache was last refreshed, and its last error',
	})
	status(): Promise<YouTubeFeedStatus> {
		return this.youtube.status();
	}

	@Post('youtube/refresh')
	@HttpCode(202)
	@RequirePermissions('theme_option.edit')
	@ApiOperation({ operationId: 'refreshYouTubeNow', summary: 'Run the daily YouTube refresh now' })
	async refresh(): Promise<void> {
		await this.youtube.refreshNow();
	}

	@Put('youtube/settings')
	@RequirePermissions('theme_option.edit')
	@ApiOperation({ operationId: 'updateYouTubeSettings', summary: 'Edit the rail: handle, display count, placements' })
	updateSettings(
		@Body(new ZodValidationPipe(YouTubeSettingsUpdate)) body: YouTubeSettingsUpdate,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<YouTubeSettings> {
		return this.youtube.updateSettings(body, by(principal));
	}
}
