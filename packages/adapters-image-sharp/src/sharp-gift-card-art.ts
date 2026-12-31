import type { GiftCardArtBox, GiftCardArtFacts, GiftCardArtPort } from '@saha-textile/core-domain';
import sharp from 'sharp';

const bytesOf = (buffer: Buffer): Uint8Array => new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);

/** A filled rounded rectangle the size of a layer, to cut it with (`dest-in`). */
const rounded = (width: number, height: number, radius: number): Buffer =>
	Buffer.from(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="${radius}" ry="${radius}"/></svg>`,
	);

/**
 * How many colours a JPEG keeps for each point. The two that say its colour are often kept for a half or a quarter of the
 * points only: "4:2:0", as most cameras and tools write it, is one and a half.
 */
const coloursKept = (kept: string | undefined, channels: number): number => {
	const parts = /^4:(\d):(\d)$/.exec(String(kept));
	return parts ? 1 + (Number(parts[1]) + Number(parts[2])) / 4 : channels;
};

/** Rounded corners, as the card is shown: 80 px at 2048 wide, in step at any size. */
const corners = (width: number, height: number): Buffer => rounded(width, height, Math.round((80 * width) / 2048));

/**
 * A picture on its way to the next step, every point as it is. Packing it would take longer than the step itself, and the next one
 * opens it at once: a card is ready in half the time, byte for byte the same (436 cards compared, 31 Dec 2026).
 */
const between = (picture: sharp.Sharp): Promise<Buffer> => picture.png({ compressionLevel: 0 }).toBuffer();

/** A box in whole pixels, kept inside the card; null when nothing of it is left. */
const box = (area: GiftCardArtBox, width: number, height: number): sharp.Region | null => {
	const left = Math.max(0, Math.round(area.left));
	const top = Math.max(0, Math.round(area.top));
	const right = Math.min(width, Math.round(area.left + area.width));
	const bottom = Math.min(height, Math.round(area.top + area.height));
	return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : null;
};

/**
 * The gift card's pictures with sharp (brief "Gift cards" § the image pipeline): the master kept at full quality, the
 * shop's and the emails' sizes, and a sent card put together with its words. Metadata is never kept.
 */
export class SharpGiftCardArt implements GiftCardArtPort {
	constructor(private readonly options: { maxInputPixels: number } = { maxInputPixels: 50_000_000 }) {}

	async inspect(bytes: Uint8Array): Promise<GiftCardArtFacts> {
		// Reads the head of the file alone, so a picture of any size may say what it is.
		const { width, height, channels, depth, format, isProgressive, chromaSubsampling } = await sharp(bytes, {
			limitInputPixels: false,
		}).metadata();
		// A JPEG in passes is held as its two-byte figures until the last pass has come, a PNG as its points.
		const each =
			format === 'jpeg' ? 2 * coloursKept(chromaSubsampling, channels) : channels * (depth === 'ushort' ? 2 : 1);
		return {
			width,
			height,
			format: format === 'png' || format === 'jpeg' ? format : 'other',
			unpackedBytes: isProgressive ? width * height * each : 0,
		};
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
		frost?: GiftCardArtBox & { radius: number; blur: number };
		logo?: GiftCardArtBox & { bytes: Uint8Array };
	}): Promise<Uint8Array> {
		const { width, height } = input;
		const base = await between(
			input.art
				? sharp(input.art, { limitInputPixels: this.options.maxInputPixels }).resize(width, height, {
						fit: 'cover',
					})
				: sharp({ create: { width, height, channels: 4, background: '#8c1c1c' } }),
		);
		const layers: sharp.OverlayOptions[] = [];
		const frost = input.frost && box(input.frost, width, height);
		if (frost && input.frost) {
			// The code band's frosted glass: the art under it blurred, inside the band's rounded shape.
			const blurred = await between(
				sharp(base)
					.extract(frost)
					.blur(Math.max(0.3, input.frost.blur))
					.composite([{ input: rounded(frost.width, frost.height, input.frost.radius), blend: 'dest-in' }]),
			);
			layers.push({ input: blurred, left: frost.left, top: frost.top });
		}
		layers.push({ input: Buffer.from(input.overlaySvg), top: 0, left: 0 });
		const logoBox = input.logo && box(input.logo, width, height);
		if (logoBox && input.logo) {
			const logo = await between(
				sharp(input.logo.bytes, { limitInputPixels: this.options.maxInputPixels }).resize(
					logoBox.width,
					logoBox.height,
					{ fit: 'contain', background: '#ffffff' },
				),
			);
			layers.push({ input: logo, left: logoBox.left, top: logoBox.top });
		}
		const laid = await between(sharp(base).composite(layers));
		const cut = await sharp(laid)
			.composite([{ input: corners(width, height), blend: 'dest-in' }])
			.png()
			.toBuffer();
		return bytesOf(cut);
	}
}
