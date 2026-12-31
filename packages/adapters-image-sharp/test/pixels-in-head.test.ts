import { pixelsInHead, sniffPhotoKind } from '@saha-textile/core-domain';
import sharp, { type Sharp } from 'sharp';
import { describe, expect, it } from 'vitest';

const FILES: Record<string, (photo: Sharp) => Sharp> = {
	'a JPEG': (photo) => photo.jpeg(),
	'a JPEG in passes, with a colour profile': (photo) => photo.withIccProfile('p3').jpeg({ progressive: true }),
	'a PNG': (photo) => photo.png(),
	'a GIF': (photo) => photo.gif(),
	'a WebP': (photo) => photo.webp(),
	'a lossless WebP': (photo) => photo.webp({ lossless: true }),
	'a WebP with a colour profile': (photo) => photo.withIccProfile('p3').webp(),
	'an AVIF': (photo) => photo.avif({ effort: 0 }),
	'a TIFF': (photo) => photo.tiff(),
};

describe('a photo’s pixels, told from its start before it is downloaded', () => {
	it.each(Object.entries(FILES))('are those the image library reads in %s', async (_what, save) => {
		const photo = sharp({ create: { width: 1301, height: 703, channels: 3, background: '#8c3c3c' } });
		const file = new Uint8Array(await save(photo).toBuffer());
		const kind = sniffPhotoKind(file);
		expect(kind && (await pixelsInHead(file.subarray(0, 65_536), kind))).toBe(1301 * 703);
	});
});
