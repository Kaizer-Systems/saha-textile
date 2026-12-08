import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { SharpGiftCardArt } from '../src/sharp-gift-card-art';

/** The gift card's pictures (brief "Gift cards" § the image pipeline, 7 Dec 2026). */

const picture = async (width: number, height: number, format: 'png' | 'jpeg' | 'webp'): Promise<Uint8Array> => {
	const made = sharp({ create: { width, height, channels: 3, background: '#2b6cb0' } });
	const encoded = format === 'png' ? made.png() : format === 'jpeg' ? made.jpeg() : made.webp();
	return new Uint8Array(await encoded.toBuffer());
};

// Sharp's AVIF and composite work can pass five seconds on a busy machine.
describe('gift card art with sharp', { timeout: 30_000 }, () => {
	const art = new SharpGiftCardArt();

	it('reads a picture’s real size and kind', async () => {
		expect(await art.inspect(await picture(400, 252, 'png'))).toEqual({ width: 400, height: 252, format: 'png' });
		expect(await art.inspect(await picture(40, 30, 'jpeg'))).toEqual({ width: 40, height: 30, format: 'jpeg' });
		expect((await art.inspect(await picture(40, 30, 'webp'))).format).toBe('other');
		await expect(art.inspect(new Uint8Array([1, 2, 3]))).rejects.toThrow();
	});

	it('keeps the master at the card’s size, scaling down and never up', async () => {
		const big = await art.master(await picture(4096, 2584, 'jpeg'), 2048, 1292);
		expect(await sharp(big).metadata()).toMatchObject({ width: 2048, height: 1292, format: 'png' });
		const small = await art.master(await picture(1024, 646, 'png'), 2048, 1292);
		expect((await sharp(small).metadata()).width).toBe(1024);
	});

	it('makes AVIF, WebP and JPEG sizes', async () => {
		const master = await picture(2048, 1292, 'png');
		for (const [format, kind] of [
			['avif', 'heif'],
			['webp', 'webp'],
			['jpeg', 'jpeg'],
		] as const) {
			const meta = await sharp(await art.size(master, 512, format)).metadata();
			expect(meta).toMatchObject({ width: 512, format: kind });
		}
	});

	it('puts a card together over its art, or over a plain background, with its corners cut', async () => {
		const overlay =
			'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="202"><text x="20" y="60" font-size="40" fill="#fff">₹5,000</text></svg>';
		const withArt = await art.compose({
			art: await picture(640, 404, 'png'),
			width: 320,
			height: 202,
			overlaySvg: overlay,
		});
		const meta = await sharp(withArt).metadata();
		expect(meta).toMatchObject({ width: 320, height: 202, format: 'png', hasAlpha: true });
		const corner = await sharp(withArt).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
		expect(corner[3]).toBe(0);
		const plain = await art.compose({ art: null, width: 320, height: 202, overlaySvg: overlay });
		expect((await sharp(plain).metadata()).width).toBe(320);
	});
});
