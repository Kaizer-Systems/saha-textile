/** What a picture turned out to be, read from its bytes (never from what the upload claimed). */
export interface GiftCardArtFacts {
	width: number;
	height: number;
	format: 'png' | 'jpeg' | 'other';
	/**
	 * How many bytes of it are held at once when it can only be unpacked whole: one written in passes (a progressive JPEG, an
	 * interlaced PNG). 0 for one that is read line by line.
	 */
	unpackedBytes: number;
}

/**
 * The gift card's pictures (brief "Gift cards" § the image pipeline, 7 Dec 2026), done by the image adapter at the edge:
 * a design's master at 2048 × 1292 kept at full quality, its sizes for the shop and emails, and each sent card put
 * together (the art with its amount, names and code) as one PNG for the email and the printable card.
 */
export interface GiftCardArtPort {
	inspect(bytes: Uint8Array): Promise<GiftCardArtFacts>;
	/** The master: scaled down to exactly `width` × `height` (never up), lossless PNG. */
	master(bytes: Uint8Array, width: number, height: number): Promise<Uint8Array>;
	/** One size, `width` wide, in AVIF, WebP or JPEG. */
	size(bytes: Uint8Array, width: number, format: 'avif' | 'webp' | 'jpeg'): Promise<Uint8Array>;
	/**
	 * A card put together: the art (or a plain background when there is none) at `width` × `height`; the art under
	 * `frost` blurred (the face's code band, gift card face brief 11 Dec 2026); the overlay drawn over it (an SVG of the
	 * same size); the logo fitted into its box on white; rounded corners cut; as PNG.
	 */
	compose(input: {
		art: Uint8Array | null;
		width: number;
		height: number;
		overlaySvg: string;
		frost?: GiftCardArtBox & { radius: number; blur: number };
		logo?: GiftCardArtBox & { bytes: Uint8Array };
	}): Promise<Uint8Array>;
}

/** A box on the card, in pixels. */
export interface GiftCardArtBox {
	left: number;
	top: number;
	width: number;
	height: number;
}
