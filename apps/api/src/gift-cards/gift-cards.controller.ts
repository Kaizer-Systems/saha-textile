import {
	Body,
	Controller,
	Get,
	Header,
	HttpCode,
	Inject,
	Param,
	Post,
	Query,
	Res,
	UnauthorizedException,
	UseInterceptors,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	GiftCardAddWrite,
	type GiftCardAdded,
	GiftCardStatementFile,
	GiftCardStatementQuery,
	type GiftCardStatement,
	type ShopGiftCardLink,
	type ShopGiftCardPage,
	type ShopGiftCards,
} from '@saha-textile/contracts';
import type { CustomerRepository } from '@saha-textile/core-domain';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { type AuthenticatedPrincipal, Audience, Public } from '../auth/session.guard';
import { CatalogLocaleInterceptor, catalogLocale } from '../catalog/catalog-locale';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { CUSTOMER_REPOSITORY } from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';
import { WalletService } from '../wallet/wallet.service';
import { GiftCardCatalogueService } from './gift-card-catalogue.service';
import { GiftCardPicturesService, type GiftCardFile } from './gift-card-pictures.service';
import { GiftCardsService } from './gift-cards.service';

const LINK = /^[A-Za-z0-9_-]{1,80}\.[A-Za-z0-9_-]{32}$/;

function signedIn(principal: AuthenticatedPrincipal | undefined): string {
	if (!principal) throw new UnauthorizedException('Authentication required');
	return principal.userId;
}

/** A file to the browser, never cached (it carries the shopper's own figures or a card's code). */
function send(reply: FastifyReply, file: GiftCardFile, disposition: 'inline' | 'attachment'): void {
	void reply
		.header('Content-Type', file.contentType)
		.header('Content-Disposition', `${disposition}; filename="${file.fileName}"`)
		.header('Cache-Control', 'private, no-store')
		.header('X-Robots-Tag', 'noindex')
		.send(Buffer.from(file.data));
}

/** The shop's gift card page: whether cards are on sale, the amounts and the occasions with their designs. */
@ApiTags(API_TAGS.storefrontAccount)
@Controller('storefront/gift-cards')
@UseInterceptors(CatalogLocaleInterceptor)
export class ShopGiftCardPageController {
	constructor(
		private readonly catalogue: GiftCardCatalogueService,
		private readonly giftCards: GiftCardsService,
	) {}

	@Get('page')
	@Public()
	@Header('Cache-Control', 'public, max-age=60')
	@ApiOperation({ operationId: 'getGiftCardPage', summary: 'The gift card page: amounts, occasions and designs' })
	page(): Promise<ShopGiftCardPage> {
		return this.catalogue.shopPage(catalogLocale());
	}

	/** The page a card's own link opens (the email's button, the SMS's link): the card, never its code. */
	@Get('link/:link')
	@Public()
	@Header('Cache-Control', 'private, no-store')
	@ApiOperation({ operationId: 'getGiftCardByLink', summary: 'A card as its own link shows it, without its code' })
	link(@Param('link') link: string): Promise<ShopGiftCardLink> {
		return this.giftCards.linkView(LINK.test(link) ? link : '', catalogLocale());
	}
}

/** The signed-in shopper's gift cards (Account › Gift cards and wallet). The customer is the session; no id in the route. */
@ApiTags(API_TAGS.storefrontAccount)
@Controller('storefront/gift-cards')
@Audience('storefront')
@UseInterceptors(CatalogLocaleInterceptor)
export class ShopGiftCardsController {
	constructor(
		private readonly giftCards: GiftCardsService,
		private readonly files: GiftCardPicturesService,
		private readonly wallet: WalletService,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: Pick<CustomerRepository, 'findById'>,
	) {}

	@Get()
	@Header('Cache-Control', 'private, no-store')
	@ApiOperation({
		operationId: 'getMyGiftCards',
		summary: 'Your gift card balance, its lots and your wallet balance',
	})
	async mine(@Principal() principal?: AuthenticatedPrincipal): Promise<ShopGiftCards> {
		const customerId = signedIn(principal);
		return this.giftCards.mine(customerId, catalogLocale(), await this.wallet.balance(customerId));
	}

	@Post('add')
	@HttpCode(200)
	@ApiOperation({ operationId: 'addGiftCard', summary: 'Add a gift card to your account by its code or its link' })
	add(
		@Body(new ZodValidationPipe(GiftCardAddWrite)) body: GiftCardAddWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<GiftCardAdded> {
		return this.giftCards.add(signedIn(principal), body);
	}

	@Get('statement')
	@Header('Cache-Control', 'private, no-store')
	@ApiOperation({ operationId: 'getMyGiftCardStatement', summary: 'Your gift card statement, newest first' })
	statement(
		@Query(new ZodValidationPipe(GiftCardStatementQuery)) query: GiftCardStatementQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<GiftCardStatement> {
		return this.giftCards.statement(signedIn(principal), query);
	}

	@Get('statement/:format')
	@ApiOperation({
		operationId: 'getMyGiftCardStatementFile',
		summary: 'Your gift card statement as a PDF or Excel file',
	})
	async statementFile(
		@Param('format', new ZodValidationPipe(GiftCardStatementFile)) format: GiftCardStatementFile,
		@Query(new ZodValidationPipe(GiftCardStatementQuery)) query: GiftCardStatementQuery,
		@Res() reply: FastifyReply,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<void> {
		const customerId = signedIn(principal);
		const name = (await this.customers.findById(customerId))?.displayName ?? '';
		send(reply, await this.files.statementFile(customerId, name, format, query.cardId), 'attachment');
	}
}

/**
 * A sent card's picture and printable PDF, behind the card's own signed link (never a public address): the email's
 * image and "give it yourself" (brief § the image pipeline). Made when asked; never cached.
 */
@ApiTags(API_TAGS.storefrontAccount)
@Controller('gift-cards/card')
@Public()
export class GiftCardPictureController {
	constructor(private readonly pictures: GiftCardPicturesService) {}

	@Get(':file')
	@ApiOperation({ operationId: 'getGiftCardPicture', summary: 'A sent card as a PNG picture or an A5 PDF' })
	async file(@Param('file') file: string, @Res() reply: FastifyReply): Promise<void> {
		const match = /^(.+)\.(png|pdf)$/.exec(file);
		const link = match && LINK.test(match[1] as string) ? (match[1] as string) : '';
		const pdf = match?.[2] === 'pdf';
		const data = pdf ? await this.pictures.printable(link) : await this.pictures.picture(link);
		send(
			reply,
			{
				fileName: pdf ? 'gift-card.pdf' : 'gift-card.png',
				contentType: pdf ? 'application/pdf' : 'image/png',
				data,
			},
			'inline',
		);
	}
}
