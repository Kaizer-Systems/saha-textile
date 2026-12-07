import type { GiftCardArtFacts, GiftCardArtPort } from '@saha-textile/core-domain';
import sharp from 'sharp';

const bytesOf = (buffer: Buffer): Uint8Array => new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);

/** Rounded corners, as the card is shown: 80 px at 2048 wide, in step at any size. */
const corners = (width: number, height: number): Buffer => {
	const radius = Math.round((80 * width) / 2048);
	return Buffer.from(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="${radius}" ry="${radius}"/></svg>`,
	);
};

/**
 * The gift card's pictures with sharp (brief "Gift cards" § the image pipeline): the master kept at full quality, the
 * shop's and the emails' sizes, and a sent card put together with its words. Metadata is never kept.
 */
export class SharpGiftCardArt implements GiftCardArtPort {
	constructor(private readonly options: { maxInputPixels: number } = { maxInputPixels: 50_000_000 }) {}

	async inspect(bytes: Uint8Array): Promise<GiftCardArtFacts> {
		const { width, height, format } = await sharp(bytes, {
			limitInputPixels: this.options.maxInputPixels,
		}).metadata();
		return { width, height, format: format === 'png' || format === 'jpeg' ? format : 'other' };
	}

	async master(bytes: Uint8Array, width: number, height: number): Promise<Uint8Array> {
		const out = await sharp(bytes, { limitInputPixels: this.options.maxInputPixels })
			.rotate()
			.resize(width, height, { fit: 'cover', withoutEnlargement: true })
			.png({ compressionLevel: 9 })
			.toBuffer();
		return bytesOf(out);
	}

	async size(bytes: Uint8Array, width: number, format: 'avif' | 'webp' | 'jpeg'): Promise<Uint8Array> {
		const resized = sharp(bytes, { limitInputPixels: this.options.maxInputPixels }).resize({ width });
		const encoded =
			format === 'avif'
				? resized.avif({ quality: 70 })
				: format === 'webp'
					? resized.webp({ quality: 85 })
					: resized.flatten({ background: '#ffffff' }).jpeg({ quality: 88, mozjpeg: true });
		return bytesOf(await encoded.toBuffer());
	}

	async compose(input: {
		art: Uint8Array | null;
		width: number;
		height: number;
		overlaySvg: string;
	}): Promise<Uint8Array> {
		const { width, height } = input;
		const base = input.art
			? sharp(input.art, { limitInputPixels: this.options.maxInputPixels }).resize(width, height, {
					fit: 'cover',
				})
			: sharp({ create: { width, height, channels: 4, background: '#8c1c1c' } });
		const laid = await base
			.composite([{ input: Buffer.from(input.overlaySvg), top: 0, left: 0 }])
			.png()
			.toBuffer();
		const cut = await sharp(laid)
			.composite([{ input: corners(width, height), blend: 'dest-in' }])
			.png()
			.toBuffer();
		return bytesOf(cut);
	}
}
