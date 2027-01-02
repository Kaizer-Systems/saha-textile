import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	HttpException,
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
	type GiftCardArtProblem,
	type GiftCardArtSize,
	type GiftCardArtUpload,
	type GiftCardDesign,
	type GiftCardDesignUpdate,
	type GiftCardDesignWrite,
	type GiftCardStatementFile,
} from '@saha-textile/contracts';
import {
	type GiftCardArtFacts,
	type GiftCardArtPort,
	type GiftCardRepository,
	MEDIA_INGEST_POLICY,
	type StoragePort,
} from '@saha-textile/core-domain';

import { codedRefusal, refuseOlderCopy } from '../common/coded-refusal';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { GIFT_CARD_REPOSITORY, STORAGE_PORT } from '../infra/tokens';
import { everyPage } from '../common/every-page';
import { GiftCardCatalogueService, type MadeArt, newDesignId } from './gift-card-catalogue.service';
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
import { GIFT_CARD_UPLOADS, tooOldToSave } from './unused-uploads';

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

/** An upload the save can't use: it never was one, it never arrived, or it is about to be swept. */
const uploadUnknown = () =>
	new BadRequestException(
		codedRefusal('gift_card_art_upload_unknown', 'That is no picture uploaded for a design', 'artKey'),
	);

/** The picture a save brings: the design it is for, the upload it is made of, who saves it and when. */
interface PictureFor {
	id: string;
	artKey: string;
	by: string | null;
	now: Date;
}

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

	/** Where the browser puts a design's picture (private, for 10 minutes) before the design's save names it. */
	async artUpload(contentType: string): Promise<GiftCardArtUpload> {
		const { storage } = this.tools();
		const key = `${GIFT_CARD_UPLOADS}${randomUUID()}`;
		const signed = await storage.createSignedUploadUrl({
			key,
			contentType,
			expiresInSeconds: 600,
			visibility: 'private',
		});
		return { key, url: signed.url, headers: signed.headers ?? {} };
	}

	/** Adds a design and its picture in one save. */
	async addDesign(
		{ artKey, ...write }: GiftCardDesignWrite,
		by: string | null,
		now = new Date(),
	): Promise<GiftCardDesign> {
		if (!artKey) return this.catalogue.addDesign(write, by, now);
		const id = newDesignId();
		return this.saveWithArt(
			{ id, artKey, by, now },
			() => this.catalogue.occasion(write.occasionId),
			(art) => this.catalogue.addDesign(write, by, now, { id, art }),
		);
	}

	/** Changes a design, with its new picture when it has one, in one save. Cards already sold keep the version they were bought with. */
	async updateDesign(
		id: string,
		{ artKey, ...write }: GiftCardDesignUpdate,
		by: string | null,
		now = new Date(),
	): Promise<GiftCardDesign> {
		if (!artKey) return this.catalogue.updateDesign(id, write, by, now);
		return this.saveWithArt(
			{ id, artKey, by, now },
			async () => refuseOlderCopy(write.expectedUpdatedAt, (await this.catalogue.design(id)).updatedAt),
			(art) => this.catalogue.updateDesign(id, write, by, now, art),
		);
	}

	/**
	 * A design's save with the picture uploaded for it. Storage can't be part of the database step, so the picture is made
	 * first, under an address of its own, and the step that saves the design names it. `check` is asked before the work: a
	 * save that will be refused makes no picture. What was made for a save that failed is deleted again.
	 *
	 * One picture is made at a time, the others wait: three ordinary ones at once ended an API of 384 MB.
	 */
	private async saveWithArt(
		picture: PictureFor,
		check: () => Promise<unknown>,
		save: (art: MadeArt) => Promise<GiftCardDesign>,
	): Promise<GiftCardDesign> {
		const { artKey, id, now } = picture;
		if (!artKey.startsWith(GIFT_CARD_UPLOADS)) throw uploadUnknown();
		const { storage } = this.tools();
		// The size is asked first: the signed address takes a file of any size, and one of 100 MB doesn't fit in the API's memory.
		let arrived = false;
		for await (const { bytes, storedAt } of storage.listKeys(artKey)) {
			if (bytes > GIFT_CARD_ART_MAX_BYTES) this.refuse({ problem: 'too_large', width: 0, height: 0 });
			if (tooOldToSave(storedAt, now)) throw uploadUnknown();
			arrived = true;
		}
		const made = this.making.then(async () => {
			await check();
			const files: string[] = [];
			try {
				const saved = await save(await this.make(picture, files));
				// Saved is saved: an upload that stays is private, and swept a day later.
				await storage.delete(artKey).catch(() => undefined);
				return saved;
			} catch (error) {
				await this.forget(id, files);
				// Pressed twice, the first save may have used the upload meanwhile: the answer is then that this one comes from an older copy.
				if (error instanceof HttpException) throw error;
				await check();
				throw arrived ? error : uploadUnknown();
			}
		});
		this.making = over(made);
		return made;
	}

	/** Deletes the files made for a save that failed. They stay if the design names them after all, or can't be asked: only the answer was lost then. */
	private async forget(designId: string, files: readonly string[]): Promise<void> {
		const unnamed = await this.catalogue.design(designId).then(
			({ art, history }) => ![art, ...history].some((version) => version && files.includes(version.assetId)),
			(error: unknown) => error instanceof NotFoundException,
		);
		if (unnamed)
			await this.tools()
				.storage.deleteMany(files)
				.catch(() => undefined);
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

	/**
	 * The uploaded picture checked (refused with its plain fix), its master kept at 2048 × 1292 at full quality (scaled down
	 * when larger, never recompressed beyond that) and its sizes made. `files` is told of each file before it is written.
	 */
	private async make({ id, artKey, by, now }: PictureFor, files: string[]): Promise<MadeArt> {
		const { art, storage } = this.tools();
		const original = await storage.download(artKey);
		const facts = await art
			.inspect(original)
			.catch(() => ({ width: 0, height: 0, format: 'other' as const, unpackedBytes: 0 }));
		const { problem, ...own } = checkArt(facts, original.byteLength);
		if (problem) this.refuse({ problem, ...own });
		// An address no other picture has: two copies of the API can make one for the same design at the same moment.
		const folder = `gift-cards/designs/${id}/${randomUUID()}`;
		const keep = async (name: string, body: Uint8Array, format: string, visibility?: 'private') => {
			const key = `${folder}/${name}.${format === 'jpeg' ? 'jpg' : format}`;
			files.push(key);
			await storage.upload({
				key,
				body,
				contentType: `image/${format}`,
				...(visibility && { visibility }),
				cacheControl: IMMUTABLE,
			});
			return key;
		};
		const assetId = await keep('original', original, facts.format, 'private');
		const master = await art.master(original, GIFT_CARD_ART_WIDTH, GIFT_CARD_ART_HEIGHT);
		const masterKey = await keep('master', master, 'png');
		const sizes: GiftCardArtSize[] = [];
		const make = async (width: number, format: 'avif' | 'webp' | 'jpeg') => {
			const key = await keep(String(width), await art.size(master, width, format), format);
			sizes.push({ width, format, key, url: storage.getUrl(key) });
		};
		for (const width of SIZE_WIDTHS) for (const format of ['avif', 'webp'] as const) await make(width, format);
		await make(CARD_PICTURE.width, 'jpeg');
		return {
			assetId,
			masterKey,
			width: GIFT_CARD_ART_WIDTH,
			height: GIFT_CARD_ART_HEIGHT,
			sizes,
			at: now.toISOString(),
			by,
		};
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
