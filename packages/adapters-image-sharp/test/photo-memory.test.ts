import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { decodeExtra } from '../src/extra-decoders';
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

/** The part of WebAssembly this looks at; the package has no browser types. */
interface Wasm {
	Memory: new (...args: never[]) => object;
	instantiate(...args: unknown[]): Promise<{ instance: { exports: Record<string, unknown> } }>;
}
const wasm = (globalThis as unknown as { WebAssembly: Wasm }).WebAssembly;
const { instantiate } = wasm;

describe('the memory of the decoders for JPEG XL and JPEG 2000', () => {
	afterEach(() => {
		wasm.instantiate = instantiate;
	});

	it.each(['jxl', 'jp2'] as const)(
		'is given back after each %s file: every file has a decoder of its own',
		async (kind) => {
			// A WebAssembly decoder's memory can grow and never shrinks: only letting the decoder go gives it back.
			// Not a spy: that would keep every decoder itself, in its list of answers.
			const memories: WeakRef<object>[] = [];
			wasm.instantiate = async (...args) => {
				const made = await instantiate.apply(wasm, args);
				for (const part of Object.values(made.instance.exports))
					if (part instanceof wasm.Memory) memories.push(new WeakRef(part));
				return made;
			};
			setFlagsFromString('--expose_gc');
			const collect = runInNewContext('gc') as () => void;
			const file = new Uint8Array(readFileSync(join(__dirname, 'fixtures', `photo-120x80.${kind}`)));

			const first = await decodeExtra(file, kind);
			const used = memories.length;
			expect(used).toBeGreaterThan(0);
			// The next decoder gives the same picture.
			expect(await decodeExtra(file, kind)).toEqual(first);
			await vi.waitFor(() => {
				collect();
				expect(memories.slice(0, used).filter((memory) => memory.deref())).toEqual([]);
			});
		},
	);
});
