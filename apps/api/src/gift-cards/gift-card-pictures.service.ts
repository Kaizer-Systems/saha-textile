import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
	ServiceUnavailableException,
} from '@nestjs/common';
import {
	GIFT_CARD_ART_HEIGHT,
	GIFT_CARD_ART_MAX_BYTES,
	GIFT_CARD_ART_WIDTH,
	type GiftCard,
	type GiftCardArt,
	type GiftCardArtProblem,
	type GiftCardArtSize,
	type GiftCardArtUpload,
	type GiftCardDesign,
	type GiftCardStatementFile,
} from '@saha-textile/contracts';
import {
	type GiftCardArtFacts,
	type GiftCardArtPort,
	type GiftCardRepository,
	MEDIA_INGEST_POLICY,
	type StoragePort,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { GIFT_CARD_REPOSITORY, STORAGE_PORT } from '../infra/tokens';
import { everyPage } from '../common/every-page';
import { GiftCardCatalogueService } from './gift-card-catalogue.service';
import type { GiftCardCodes } from './gift-card-codes';
import {
	CARD_PICTURE,
	cardFaceBoxes,
	cardOverlaySvg,
	printableCardHtml,
	statementHtml,
	statementWorkbook,
} from './gift-card-files';
import { GIFT_CARD_ART, GIFT_CARD_CODES } from './gift-card-tokens';

/** The shapes a design's art may take: the card's 1.585 : 1, within 1%. */
const SHAPE = GIFT_CARD_ART_WIDTH / GIFT_CARD_ART_HEIGHT;
const SIZE_WIDTHS = [1024, 512, 256] as const;
const IMMUTABLE = 'public, max-age=31536000, immutable';
const MOST_PIXELS = MEDIA_INGEST_POLICY.maxMegapixels * 1_000_000;
/**
 * The most a picture written in passes may be when it is unpacked: whole, in the API's own memory, while it serves the shop. That
 * is 16 megapixels of a JPEG as cameras write it, 8 of one saved with all its colour, or 12 of a PNG with transparency. One of 50
 * megapixels ended an API of 512 MB, though its file had 1 MB, and one of 16 with all its colour an API of 384 MB (measured on
 * 31 Dec 2026).
 */
const MOST_UNPACKED_BYTES = 48_000_000;
/** How long the shop's server waits for a sent card (`gift-card-files.ts` there); after that nobody reads the answer. */
const READER_WAITS_MS = 15_000;

/** What the next one in a row waits for: that the one before is over, never what it made, which would stay in memory with it. */
const over = (made: Promise<unknown>): Promise<unknown> => {
	const nothing = () => undefined;
	return made.then(nothing, nothing);
};

/** What a picture's check found, with the figures the admin's plain fix names. */
export interface ArtCheck {
	problem: GiftCardArtProblem | null;
	width: number;
	height: number;
}

/**
 * The checks a design's picture must pass (brief "Designs" step 3): a real PNG or JPG, at most 10 MB, at least 2048 wide,
 * and the card's shape within 1%. And no more pixels than the API can unpack.
 */
export function checkArt(facts: GiftCardArtFacts, bytes: number): ArtCheck {
	const own = { width: facts.width, height: facts.height };
	if (facts.format === 'other') return { problem: 'not_png_or_jpg', ...own };
	const tooLarge =
		bytes > GIFT_CARD_ART_MAX_BYTES ||
		facts.width * facts.height > MOST_PIXELS ||
		facts.unpackedBytes > MOST_UNPACKED_BYTES;
	if (tooLarge) return { problem: 'too_large', ...own };
	if (Math.abs(facts.width / facts.height / SHAPE - 1) > 0.01) return { problem: 'wrong_shape', ...own };
	if (facts.width < GIFT_CARD_ART_WIDTH) return { problem: 'too_small', ...own };
	return { problem: null, ...own };
}

export interface GiftCardFile {
	fileName: string;
	contentType: string;
	data: Uint8Array;
}

/**
 * The gift card's pictures and files (brief "Gift cards" § the image pipeline): a design's art (uploaded to storage
 * first, then checked, kept as its master and made into its sizes, a new version each time), each sent card put
 * together with its words as a PNG and an A5 PDF (private: behind the card's own signed link, made when asked), and the
 * account's statement as a PDF or an Excel file.
 */
@Injectable()
export class GiftCardPicturesService {
	/** The picture being made now, for the next one to wait for: each takes this container's own memory. */
	private making: Promise<unknown> = Promise.resolve();
	/** The sent card being put together now, for an email or an A5 print. Not in the row above: a design's sizes can take longer than its reader waits. */
	private composing: Promise<unknown> = Promise.resolve();
	/** The A5 print being made now. The emails' pictures don't wait for it: the worker that draws it may have a long paper first. */
	private printing: Promise<unknown> = Promise.resolve();

	constructor(
		@Inject(GIFT_CARD_REPOSITORY)
		private readonly cards: Pick<GiftCardRepository, 'getCard' | 'sealedCode' | 'entriesOfCustomer'>,
		@Inject(GIFT_CARD_CODES) private readonly codes: Pick<GiftCardCodes, 'cardOfLink' | 'unseal'>,
		private readonly catalogue: GiftCardCatalogueService,
		private readonly documents: DocumentFormatsService,
		@Optional() @Inject(GIFT_CARD_ART) private readonly art: GiftCardArtPort | null = null,
		@Optional() @Inject(STORAGE_PORT) private readonly storage: StoragePort | null = null,
	) {}

	private tools(): { art: GiftCardArtPort; storage: StoragePort } {
		if (!this.art || !this.storage)
			throw new ServiceUnavailableException(
				codedRefusal('gift_card_pictures_unavailable', 'Pictures are off', 'request'),
			);
		return { art: this.art, storage: this.storage };
	}

	/* ------------------------------------------------------------------ a design's art */

	/** Step 1: where the browser puts the picture (private, for 10 minutes), before it is checked. */
	async artUpload(designId: string, contentType: string): Promise<GiftCardArtUpload> {
		await this.catalogue.design(designId);
		const { storage } = this.tools();
		const key = `gift-cards/uploads/${designId}/${randomUUID()}`;
		const signed = await storage.createSignedUploadUrl({
			key,
			contentType,
			expiresInSeconds: 600,
			visibility: 'private',
		});
		return { key, url: signed.url, headers: signed.headers ?? {} };
	}

	/**
	 * Step 2: the uploaded picture checked (refused with its plain fix), its master kept at 2048 × 1292 at full quality
	 * (scaled down when larger, never recompressed beyond that), its sizes made, and the design given the new version.
	 * Cards already sold keep the version they were bought with. One picture is made at a time, the others wait: three
	 * ordinary ones at once ended an API of 384 MB.
	 */
	async artSave(designId: string, key: string, by: string | null, now = new Date()): Promise<GiftCardDesign> {
		await this.catalogue.design(designId);
		if (!key.startsWith(`gift-cards/uploads/${designId}/`))
			throw new BadRequestException(
				codedRefusal('gift_card_art_upload_unknown', 'That upload is not this design’s', 'key'),
			);
		const { storage } = this.tools();
		// The size is asked first: the signed address takes a file of any size, and one of 100 MB doesn't fit in the API's memory.
		for await (const upload of storage.listKeys(key))
			if (upload.bytes > GIFT_CARD_ART_MAX_BYTES) this.refuse({ problem: 'too_large', width: 0, height: 0 });
		const made = this.making.then(() => this.make(designId, key, by, now));
		this.making = over(made);
		return made;
	}

	private refuse({ problem, width, height }: ArtCheck & { problem: GiftCardArtProblem }): never {
		throw new BadRequestException(
			codedRefusal(problem, 'This picture can’t be a gift card', 'file', {
				width,
				height,
				needWidth: GIFT_CARD_ART_WIDTH,
				needHeight: GIFT_CARD_ART_HEIGHT,
			}),
		);
	}

	private async make(designId: string, key: string, by: string | null, now: Date): Promise<GiftCardDesign> {
		// Read when its turn has come: the picture made before it may be this design's too, and took the next version.
		const design = await this.catalogue.design(designId);
		const { art, storage } = this.tools();
		const original = await storage.download(key);
		const facts = await art
			.inspect(original)
			.catch(() => ({ width: 0, height: 0, format: 'other' as const, unpackedBytes: 0 }));
		const { problem, ...own } = checkArt(facts, original.byteLength);
		if (problem) this.refuse({ problem, ...own });
		const version = Math.max(0, ...[design.art, ...design.history].map((a) => a?.version ?? 0)) + 1;
		const prefix = `gift-cards/designs/${design.id}/v${version}`;
		const extension = facts.format === 'png' ? 'png' : 'jpg';
		const originalKey = `${prefix}/original.${extension}`;
		await storage.upload({
			key: originalKey,
			body: original,
			contentType: facts.format === 'png' ? 'image/png' : 'image/jpeg',
			visibility: 'private',
			cacheControl: IMMUTABLE,
		});
		const master = await art.master(original, GIFT_CARD_ART_WIDTH, GIFT_CARD_ART_HEIGHT);
		const masterKey = `${prefix}/master.png`;
		await storage.upload({ key: masterKey, body: master, contentType: 'image/png', cacheControl: IMMUTABLE });
		const sizes: GiftCardArtSize[] = [];
		const make = async (width: number, format: 'avif' | 'webp' | 'jpeg') => {
			const sizeKey = `${prefix}/${width}.${format === 'jpeg' ? 'jpg' : format}`;
			await storage.upload({
				key: sizeKey,
				body: await art.size(master, width, format),
				contentType: `image/${format}`,
				cacheControl: IMMUTABLE,
			});
			sizes.push({ width, format, key: sizeKey, url: storage.getUrl(sizeKey) });
		};
		for (const width of SIZE_WIDTHS) for (const format of ['avif', 'webp'] as const) await make(width, format);
		await make(CARD_PICTURE.width, 'jpeg');
		await storage.delete(key);
		const next: GiftCardArt = {
			version,
			assetId: originalKey,
			masterKey,
			width: GIFT_CARD_ART_WIDTH,
			height: GIFT_CARD_ART_HEIGHT,
			sizes,
			at: now.toISOString(),
			by,
		};
		return this.catalogue.saveDesign({
			...design,
			art: next,
			history: design.art ? [design.art, ...design.history] : design.history,
			updatedAt: now.toISOString(),
		});
	}

	/* ------------------------------------------------------------------ a sent card */

	/** The card a link opens, with its code; missing for a link that doesn't hold. */
	private async opened(link: string): Promise<{ card: GiftCard; code: string }> {
		const cardId = this.codes.cardOfLink(link);
		const card = cardId ? await this.cards.getCard(cardId) : null;
		const sealed = card && !card.refundedAt ? await this.cards.sealedCode(card.id) : null;
		const code = sealed ? this.codes.unseal(sealed) : null;
		if (!card || !code) throw new NotFoundException(codedRefusal('gift_card_not_found', 'No such card', 'link'));
		return { card, code };
	}

	/** The card put together for the email (1600 wide): the art at the version it was bought with, its words, its code. */
	async picture(link: string): Promise<Uint8Array> {
		const { card, code } = await this.opened(link);
		return this.compose(card, code);
	}

	/**
	 * One card is put together at a time, the others wait: a festival's emails are opened at the same moment, each card takes
	 * about 45 MB, and twenty at once ended an API of 512 MB (measured on 31 Dec 2026).
	 */
	private compose(card: GiftCard, code: string): Promise<Uint8Array> {
		const asked = Date.now();
		const made = this.composing.then(() => {
			this.refuseUnread(asked);
			return this.putTogether(card, code);
		});
		this.composing = over(made);
		return made;
	}

	/** A card whose reader has gone isn't made any more: the ones behind it still have theirs. */
	private refuseUnread(asked: number): void {
		if (Date.now() - asked > READER_WAITS_MS)
			throw new ServiceUnavailableException(
				codedRefusal('gift_card_pictures_unavailable', 'Too many cards at once', 'request'),
			);
	}

	private async putTogether(card: GiftCard, code: string): Promise<Uint8Array> {
		const { art, storage } = this.tools();
		const design = card.designId ? await this.catalogue.design(card.designId).catch(() => null) : null;
		const version = [design?.art, ...(design?.history ?? [])].find((a) => a?.version === card.designVersion);
		const bytes = version ? await storage.download(version.masterKey) : null;
		const brand = await this.documents.brandLogo().catch(() => ({ bytes: null, shopName: 'Saha Textile' }));
		const boxes = cardFaceBoxes(CARD_PICTURE, card.wordsSide);
		return art.compose({
			art: bytes,
			...CARD_PICTURE,
			overlaySvg: cardOverlaySvg(card, code, !bytes, CARD_PICTURE, {
				hasLogo: !!brand.bytes,
				shopName: brand.shopName,
			}),
			...(bytes ? { frost: { ...boxes.band, blur: 1.2 * boxes.unit } } : {}),
			...(brand.bytes ? { logo: { ...boxes.logo, bytes: brand.bytes } } : {}),
		});
	}

	/**
	 * Give it yourself: the printable A5 card, with the code as text and how to add it. One at a time as well: its page holds the
	 * picture as text until the worker has drawn it, and five at once ended an API of 512 MB (measured on 31 Dec 2026).
	 */
	async printable(link: string): Promise<Uint8Array> {
		const { card, code } = await this.opened(link);
		const asked = Date.now();
		const made = this.printing.then(() => {
			this.refuseUnread(asked);
			return this.print(card, code);
		});
		this.printing = over(made);
		return made;
	}

	private async print(card: GiftCard, code: string): Promise<Uint8Array> {
		const picture = await this.compose(card, code);
		return this.documents.renderPage({
			html: (fontFaces) => printableCardHtml(card, code, picture, fontFaces),
			kind: 'giftCard',
			title: 'Saha Textile gift card',
			author: 'Saha Textile',
			landscape: false,
			footerHtml: '<span></span>',
			size: 'A5',
		});
	}

	/* ------------------------------------------------------------------ the account's statement */

	/** Download (PDF or Excel): every row of the account's statement, or one card's. */
	async statementFile(
		customerId: string,
		name: string,
		format: GiftCardStatementFile,
		cardId?: string,
	): Promise<GiftCardFile> {
		const items = await everyPage((page) =>
			this.cards.entriesOfCustomer(customerId, { ...(cardId ? { cardId } : {}), ...page }),
		);
		const fileName = `gift-card-statement.${format}`;
		if (format === 'xlsx')
			return {
				fileName,
				contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
				data: await statementWorkbook(name, items),
			};
		return {
			fileName,
			contentType: 'application/pdf',
			data: await this.documents.renderPage({
				html: (fontFaces) => statementHtml(name, items, fontFaces),
				kind: 'giftCardStatement',
				title: 'Gift card statement',
				author: 'Saha Textile',
				landscape: false,
				footerHtml: '<span></span>',
			}),
		};
	}
}
