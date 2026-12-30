import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { SharpGiftCardArt } from '../src/sharp-gift-card-art';

/** The gift card's pictures (brief "Gift cards" § the image pipeline, 7 Dec 2026). */

const picture = async (
	width: number,
	height: number,
	format: 'png' | 'jpeg' | 'webp',
	progressive = false,
): Promise<Uint8Array> => {
	const made = sharp({ create: { width, height, channels: 3, background: '#2b6cb0' }, limitInputPixels: false });
	const encoded =
		format === 'png' ? made.png({ progressive }) : format === 'jpeg' ? made.jpeg({ progressive }) : made.webp();
	return new Uint8Array(await encoded.toBuffer());
};

// Sharp's AVIF and composite work can pass five seconds on a busy machine.
describe('gift card art with sharp', { timeout: 30_000 }, () => {
	const art = new SharpGiftCardArt();

	it('reads a picture’s real size and kind', async () => {
		const lineByLine = { unpackedBytes: 0 };
		expect(await art.inspect(await picture(400, 252, 'png'))).toEqual({
			width: 400,
			height: 252,
			format: 'png',
			...lineByLine,
		});
		expect(await art.inspect(await picture(40, 30, 'jpeg'))).toEqual({
			width: 40,
			height: 30,
			format: 'jpeg',
			...lineByLine,
		});
		expect((await art.inspect(await picture(40, 30, 'webp'))).format).toBe('other');
		await expect(art.inspect(new Uint8Array([1, 2, 3]))).rejects.toThrow();
	});

	it('says how large a picture written in passes is unpacked, and reads the size of any', async () => {
		expect(await art.inspect(await picture(40, 30, 'png', true))).toMatchObject({ unpackedBytes: 40 * 30 * 3 });
		// A JPEG keeps two bytes for each colour, and the colour itself for a quarter of the points, or for all of them.
		expect(await art.inspect(await picture(40, 30, 'jpeg', true))).toMatchObject({ unpackedBytes: 40 * 30 * 3 });
		const jpeg = async (chromaSubsampling: string, colours: 'srgb' | 'cmyk' = 'srgb') =>
			new Uint8Array(
				await sharp(await picture(40, 30, 'png'))
					.toColourspace(colours)
					.jpeg({ progressive: true, chromaSubsampling })
					.toBuffer(),
			);
		expect(await art.inspect(await jpeg('4:4:4'))).toMatchObject({ unpackedBytes: 40 * 30 * 6 });
		expect(await art.inspect(await jpeg('4:4:4', 'cmyk'))).toMatchObject({ unpackedBytes: 40 * 30 * 8 });
		// Sixteen bits a colour, and transparency.
		const fine = await sharp(await picture(40, 30, 'png'))
			.ensureAlpha()
			.toColourspace('rgb16')
			.png({ progressive: true })
			.toBuffer();
		expect(await art.inspect(new Uint8Array(fine))).toMatchObject({ unpackedBytes: 40 * 30 * 4 * 2 });
		// More pixels than it would open: it is a JPG all the same, and what it is refused for is its size.
		expect(await art.inspect(await picture(9_200, 5_804, 'jpeg'))).toMatchObject({
			width: 9_200,
			height: 5_804,
			format: 'jpeg',
		});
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

/** The card face (gift card face brief, approved 11 Dec 2026): the frosted code band and the logo on white. */
describe('the card face put together with sharp', { timeout: 30_000 }, () => {
	const art = new SharpGiftCardArt();
	const overlay = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="202"></svg>';
	const pixel = async (png: Uint8Array, left: number, top: number): Promise<number[]> => [
		...(await sharp(png).extract({ left, top, width: 1, height: 1 }).raw().toBuffer()),
	];
	/** Art with a sharp edge: black on the left half, white on the right. */
	const halves = async (): Promise<Uint8Array> => {
		const white = await sharp({ create: { width: 160, height: 202, channels: 3, background: '#ffffff' } })
			.png()
			.toBuffer();
		const made = await sharp({ create: { width: 320, height: 202, channels: 3, background: '#000000' } })
			.composite([{ input: white, left: 160, top: 0 }])
			.png()
			.toBuffer();
		return new Uint8Array(made);
	};

	it('blurs the art under the code band inside its rounded shape, and leaves the rest sharp', async () => {
		const plain = await art.compose({ art: await halves(), width: 320, height: 202, overlaySvg: overlay });
		const frosted = await art.compose({
			art: await halves(),
			width: 320,
			height: 202,
			overlaySvg: overlay,
			frost: { left: 100, top: 120, width: 120, height: 50, radius: 10, blur: 8 },
		});
		// At the edge inside the band the black and white run together; above the band they stay apart.
		const inside = await pixel(frosted, 158, 145);
		expect(inside[0]).toBeGreaterThan(20);
		expect(inside[0]).toBeLessThan(250);
		expect((await pixel(plain, 158, 145))[0]).toBe(0);
		expect((await pixel(frosted, 158, 60))[0]).toBe(0);
		// The band's rounded corner keeps the sharp art.
		expect((await pixel(frosted, 219, 120))[0]).toBe(255);
	});

	it('keeps the band inside the card, never blurs less than a little, and skips a band wholly off the card', async () => {
		const reaching = await art.compose({
			art: await halves(),
			width: 320,
			height: 202,
			overlaySvg: overlay,
			frost: { left: -20, top: 150, width: 400, height: 80, radius: 0, blur: 0 },
		});
		expect(await sharp(reaching).metadata()).toMatchObject({ width: 320, height: 202 });
		// A blur of 0 is taken as the smallest sharp accepts (0.3), which hardly moves a pixel.
		expect((await pixel(reaching, 100, 170))[0]).toBe(0);
		expect((await pixel(reaching, 250, 170))[0]).toBeGreaterThan(250);
		const away = await art.compose({
			art: await halves(),
			width: 320,
			height: 202,
			overlaySvg: overlay,
			frost: { left: 400, top: 10, width: 50, height: 20, radius: 4, blur: 6 },
		});
		expect((await pixel(away, 158, 20))[0]).toBe(0);
		const empty = await art.compose({
			art: await halves(),
			width: 320,
			height: 202,
			overlaySvg: overlay,
			frost: { left: 10, top: 300, width: 0, height: 20, radius: 4, blur: 6 },
		});
		expect((await pixel(empty, 158, 20))[0]).toBe(0);
	});

	it('fits the logo whole into its box on white, over the words', async () => {
		const logo = new Uint8Array(
			await sharp({ create: { width: 200, height: 20, channels: 3, background: '#2b6cb0' } })
				.png()
				.toBuffer(),
		);
		const words =
			'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="202"><rect x="0" y="0" width="320" height="60" fill="#ff0000"/></svg>';
		const card = await art.compose({
			art: null,
			width: 320,
			height: 202,
			overlaySvg: words,
			logo: { left: 20, top: 10, width: 100, height: 40, bytes: logo },
		});
		// 200 × 20 fitted into 100 × 40 is 100 × 10, centred: white above it, the logo's blue in the middle.
		expect((await pixel(card, 70, 12)).slice(0, 3)).toEqual([255, 255, 255]);
		expect((await pixel(card, 70, 30)).slice(0, 3)).toEqual([43, 108, 176]);
		// Outside the box the overlay shows.
		expect((await pixel(card, 200, 30)).slice(0, 3)).toEqual([255, 0, 0]);
		const off = await art.compose({
			art: null,
			width: 320,
			height: 202,
			overlaySvg: words,
			logo: { left: 330, top: 10, width: 100, height: 40, bytes: logo },
		});
		expect((await pixel(off, 70, 30)).slice(0, 3)).toEqual([255, 0, 0]);
	});
});
