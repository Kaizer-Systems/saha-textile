import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { SharpImageCodec } from '../src/index.js';

const MB = 1024 * 1024;

/** A photo of 24 megapixels written in passes, as picture programs export them for the web, and lying on its side as phones save it. */
const progressive = async () =>
	new Uint8Array(
		await sharp({ create: { width: 6000, height: 4000, channels: 3, background: '#8c3c3c' } })
			.withMetadata({ orientation: 6 })
			.jpeg({ progressive: true, chromaSubsampling: '4:4:4' })
			.toBuffer(),
	);

describe('the memory a photo takes', () => {
	it('is let go after each size made, also for a photo written in passes', async () => {
		const codec = new SharpImageCodec();
		const photo = await progressive();
		const size = (width: number) =>
			codec.render(photo, { width, height: null, fit: 'inside', format: 'image/webp', quality: 80 });
		await size(150);
		const after = process.memoryUsage.rss();
		for (const width of [200, 300, 400]) await size(width);
		// Unpacked, this photo is 144 MB (6 bytes a pixel): one kept from any of the three sizes would stand out.
		expect((process.memoryUsage.rss() - after) / MB).toBeLessThan(100);
		expect(sharp.cache().items.current).toBe(0);
	}, 30_000);
});
