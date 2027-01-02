import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	type AdminGiftCardDesigns,
	type AdminGiftCardDetail,
	type AdminGiftCardList,
	AdminGiftCardListQuery,
	type GiftCard,
	type GiftCardArtUpload,
	GiftCardArtSaveWrite,
	GiftCardArtUploadWrite,
	GiftCardBlockWrite,
	type GiftCardDesign,
	GiftCardDesignUpdate,
	GiftCardDesignWrite,
	type GiftCardOccasion,
	GiftCardOccasionUpdate,
	GiftCardOccasionWrite,
	GiftCardOrderWrite,
	type GiftCardSettings,
	GiftCardSettingsWrite,
	type PromotionalGiftCardIssued,
	PromotionalGiftCardWrite,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { type AuthenticatedPrincipal, Audience, RequirePermissions } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { GiftCardCatalogueService } from './gift-card-catalogue.service';
import { GiftCardPicturesService } from './gift-card-pictures.service';
import { type Actor, GiftCardsService } from './gift-cards.service';
import { NotPlaceBound } from '../locations/place.decorator';
import { AddsOnce } from '../common/once/adds-once.decorator';

const actorOf = (principal: AuthenticatedPrincipal | undefined): Actor => ({
	id: principal?.userId ?? null,
	name: null,
});

/**
 * Customers › Gift cards (brief A1, A2): the list with its tiles, one card's page, Resend, Block, and Issue a promotional
 * card (only "Issue promotional gift cards"). Codes are always masked; nothing here ever returns one, except a
 * promotional card's code the once it is issued.
 */
@ApiTags(API_TAGS.customers)
@Audience('admin')
@NotPlaceBound('a gift card belongs to its buyer and is sold by the company, not by a location')
@Controller('admin/gift-cards')
export class AdminGiftCardsController {
	constructor(
		readonly giftCards: GiftCardsService,
		private readonly catalogue: GiftCardCatalogueService,
	) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('customer.index')
	@ApiOperation({
		operationId: 'listGiftCards',
		summary: 'Gift cards: the tiles, counts per filter and a page of cards',
	})
	list(
		@Query(new ZodValidationPipe(AdminGiftCardListQuery)) query: AdminGiftCardListQuery,
	): Promise<AdminGiftCardList> {
		return this.giftCards.list(query);
	}

	@Get('settings')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({ operationId: 'getGiftCardSettings', summary: 'Settings › Gift cards' })
	settings(): Promise<GiftCardSettings> {
		return this.catalogue.settings();
	}

	@Put('settings')
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'saveGiftCardSettings', summary: 'Save Settings › Gift cards' })
	saveSettings(
		@Body(new ZodValidationPipe(GiftCardSettingsWrite)) body: GiftCardSettingsWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<GiftCardSettings> {
		return this.catalogue.saveSettings(body, principal?.userId ?? null);
	}

	@Post('promotional')
	@AddsOnce<AdminGiftCardsController>('giftCard', ({ giftCards }, { id }) => giftCards.promotional(id))
	@RequirePermissions('gift_card.promo')
	@ApiOperation({
		operationId: 'issuePromotionalGiftCard',
		summary: 'Issue a promotional gift card, with its reason',
	})
	promotional(
		@Body(new ZodValidationPipe(PromotionalGiftCardWrite)) body: PromotionalGiftCardWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<PromotionalGiftCardIssued> {
		return this.giftCards.issuePromotional(body, actorOf(principal));
	}

	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('customer.index')
	@ApiOperation({ operationId: 'getGiftCard', summary: 'One gift card: its lots, statement and what may be done' })
	detail(@Param('id') id: string): Promise<AdminGiftCardDetail> {
		return this.giftCards.detail(id);
	}

	@Post(':id/resend')
	@AddsOnce<AdminGiftCardsController>('giftCardMessage', ({ giftCards }, { id, params }) =>
		giftCards.resent(String(params.id), id),
	)
	@HttpCode(200)
	@RequirePermissions('customer.update')
	@ApiOperation({ operationId: 'resendGiftCard', summary: 'Send the card again to its recipient or its holder' })
	resend(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal): Promise<GiftCard> {
		return this.giftCards.resend(id, actorOf(principal));
	}

	@Post(':id/block')
	@HttpCode(200)
	@RequirePermissions('customer.update')
	@ApiOperation({ operationId: 'blockGiftCard', summary: 'Block a lost or misused card at once' })
	block(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(GiftCardBlockWrite)) body: GiftCardBlockWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<GiftCard> {
		return this.giftCards.block(id, body.reason, actorOf(principal));
	}
}

/** Who saves, for the edit log. */
const by = (principal: AuthenticatedPrincipal | undefined): string | null => principal?.userId ?? null;

/**
 * The gift card product's occasions and their designs (owner, 7 Dec 2026), and a design's art (two steps: upload to
 * storage, then check and save). Products › Gift card is where these will show; its screens wait for the owner's
 * picture, so only the API is here.
 */
@ApiTags(API_TAGS.customers)
@Audience('admin')
@NotPlaceBound('gift card designs belong to the catalogue, the same at every location')
@Controller('admin/gift-card-designs')
export class AdminGiftCardDesignsController {
	constructor(
		readonly catalogue: GiftCardCatalogueService,
		private readonly pictures: GiftCardPicturesService,
		private readonly giftCards: GiftCardsService,
	) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('product.index')
	@ApiOperation({ operationId: 'listGiftCardDesigns', summary: 'The gift card occasions and their designs' })
	async list(): Promise<AdminGiftCardDesigns> {
		const [occasions, designs, sold] = await Promise.all([
			this.catalogue.listOccasions(),
			this.catalogue.listDesigns(),
			this.giftCards.soldByOccasion(),
		]);
		return { occasions, designs, sold };
	}

	@Post('occasions')
	@AddsOnce<AdminGiftCardDesignsController>('giftCardOccasion', ({ catalogue }, { id }) => catalogue.occasion(id))
	@RequirePermissions('product.edit')
	@ApiOperation({ operationId: 'addGiftCardOccasion', summary: 'Add an occasion' })
	addOccasion(
		@Body(new ZodValidationPipe(GiftCardOccasionWrite)) body: GiftCardOccasionWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<GiftCardOccasion> {
		return this.catalogue.addOccasion(body, by(principal));
	}

	@Put('occasions/order')
	@HttpCode(204)
	@RequirePermissions('product.edit')
	@ApiOperation({ operationId: 'orderGiftCardOccasions', summary: 'Put the occasions in this order' })
	orderOccasions(
		@Body(new ZodValidationPipe(GiftCardOrderWrite)) body: GiftCardOrderWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<void> {
		return this.catalogue.reorderOccasions(body, by(principal));
	}

	@Put('occasions/:id')
	@RequirePermissions('product.edit')
	@ApiOperation({ operationId: 'saveGiftCardOccasion', summary: 'Change an occasion' })
	saveOccasion(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(GiftCardOccasionUpdate)) body: GiftCardOccasionUpdate,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<GiftCardOccasion> {
		return this.catalogue.updateOccasion(id, body, by(principal));
	}

	@Post('designs')
	@AddsOnce<AdminGiftCardDesignsController>('giftCardDesign', ({ catalogue }, { id }) => catalogue.design(id))
	@RequirePermissions('product.edit')
	@ApiOperation({ operationId: 'addGiftCardDesign', summary: 'Add a design under an occasion' })
	addDesign(
		@Body(new ZodValidationPipe(GiftCardDesignWrite)) body: GiftCardDesignWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<GiftCardDesign> {
		return this.catalogue.addDesign(body, by(principal));
	}

	@Put('designs/order')
	@HttpCode(204)
	@RequirePermissions('product.edit')
	@ApiOperation({ operationId: 'orderGiftCardDesigns', summary: 'Put an occasion’s designs in this order' })
	orderDesigns(
		@Body(new ZodValidationPipe(GiftCardOrderWrite)) body: GiftCardOrderWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<void> {
		return this.catalogue.reorderDesigns(body, by(principal));
	}

	@Put('designs/:id')
	@RequirePermissions('product.edit')
	@ApiOperation({ operationId: 'saveGiftCardDesign', summary: 'Change a design' })
	saveDesign(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(GiftCardDesignUpdate)) body: GiftCardDesignUpdate,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<GiftCardDesign> {
		return this.catalogue.updateDesign(id, body, by(principal));
	}

	@Post('designs/:id/art/upload')
	@RequirePermissions('product.edit')
	@ApiOperation({
		operationId: 'startGiftCardArtUpload',
		summary: 'Where to put a design’s new picture (private, 10 minutes)',
	})
	artUpload(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(GiftCardArtUploadWrite)) body: GiftCardArtUploadWrite,
	): Promise<GiftCardArtUpload> {
		return this.pictures.artUpload(id, body.contentType);
	}

	@Post('designs/:id/art')
	@RequirePermissions('product.edit')
	@ApiOperation({
		operationId: 'saveGiftCardArt',
		summary: 'Check the uploaded picture and make it the design’s new art (its sizes made, a new version)',
	})
	artSave(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(GiftCardArtSaveWrite)) body: GiftCardArtSaveWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<GiftCardDesign> {
		return this.pictures.artSave(id, body.key, by(principal));
	}
}
