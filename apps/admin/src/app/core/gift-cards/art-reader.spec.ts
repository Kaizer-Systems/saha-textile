import { afterEach, describe, expect, it, vi } from 'vitest';

import { ArtReader, realType } from './art-reader';

/** Add a design's checks read the chosen picture in the browser; the template is drawn there too. */

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0];

/** A chosen file as the reader uses it: its first bytes, its size and the kind the browser says. */
const chosen = (head: number[], type: string, size = 3_900_000) =>
	({ size, type, slice: () => ({ arrayBuffer: async () => new Uint8Array(head).buffer }) }) as unknown as File;

/** Pictures load at once, at the size given (or fail, for a file that is no picture). */
function stubImage(width: number, height: number, fails = false): void {
	vi.stubGlobal(
		'Image',
		class {
			naturalWidth = width;
			naturalHeight = height;
			onload: (() => void) | null = null;
			onerror: (() => void) | null = null;
			set src(_url: string) {
				queueMicrotask(() => (fails ? this.onerror?.() : this.onload?.()));
			}
		},
	);
}

/** A canvas whose 2D drawing is recorded; `context: null` is a browser without one. */
function stubCanvas(context: Record<string, unknown> | null, blob: Blob | null = new Blob(['png'])) {
	const canvas = {
		width: 0,
		height: 0,
		getContext: () => context,
		toBlob: (done: (made: Blob | null) => void) => done(blob),
	};
	const real = document.createElement.bind(document);
	vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
		tag === 'canvas' ? canvas : real(tag)) as typeof document.createElement);
	return canvas;
}

describe('the art reader', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('tells a real PNG or JPEG from its first bytes, whatever its name says', () => {
		expect(realType(new Uint8Array(PNG), 'image/jpeg')).toBe('image/png');
		expect(realType(new Uint8Array(JPEG), 'image/png')).toBe('image/jpeg');
		expect(realType(new Uint8Array([1, 2, 3]), 'image/png')).toBe('other');
		expect(realType(new Uint8Array([1, 2, 3]), 'image/jpeg')).toBe('other');
		expect(realType(new Uint8Array([1, 2, 3]), 'image/webp')).toBe('image/webp');
		expect(realType(new Uint8Array([1, 2, 3]), '')).toBe('other');
	});

	it('reads the size, the kind and the words area of a chosen picture', async () => {
		vi.stubGlobal('URL', { createObjectURL: () => 'blob:art' });
		stubImage(2048, 1292);
		const pixels = new Uint8ClampedArray([1, 2, 3, 255]);
		const drawImage = vi.fn();
		stubCanvas({ drawImage, getImageData: () => ({ data: pixels }) });
		const reading = await new ArtReader().read(chosen(PNG, 'image/png'));
		expect(reading).toEqual({
			facts: { width: 2048, height: 1292, bytes: 3_900_000, type: 'image/png' },
			url: 'blob:art',
			pixels,
		});
		expect(drawImage.mock.calls[0]?.slice(1)).toEqual([
			2048 * 0.047,
			1292 * 0.18,
			2048 * 0.45,
			1292 * 0.5,
			0,
			0,
			200,
			220,
		]);
	});

	it('reads no pixels where the browser has no canvas, and refuses a file that is no picture', async () => {
		vi.stubGlobal('URL', { createObjectURL: () => 'blob:art' });
		stubImage(1600, 1200);
		stubCanvas(null);
		expect((await new ArtReader().read(chosen(JPEG, 'image/jpeg'))).pixels).toHaveLength(0);
		stubImage(0, 0, true);
		await expect(new ArtReader().read(chosen([0, 0, 0], 'text/plain'))).rejects.toThrow('gift_card_art_unreadable');
	});

	it('draws the template at the card’s size, and fails when the browser makes no file', async () => {
		const calls: string[] = [];
		const context = new Proxy(
			{},
			{
				get: (_target, name: string) =>
					name === 'setLineDash' || /^[a-z]/.test(name)
						? (...args: unknown[]) => calls.push(`${name}(${args.length})`)
						: undefined,
				set: () => true,
			},
		);
		const made = new Blob(['png']);
		const canvas = stubCanvas(context as Record<string, unknown>, made);
		expect(await new ArtReader().template()).toBe(made);
		expect([canvas.width, canvas.height]).toEqual([2048, 1292]);
		expect(calls.filter((call) => call.startsWith('arc('))).toHaveLength(4);
		expect(calls.some((call) => call.startsWith('roundRect('))).toBe(true);
		stubCanvas(context as Record<string, unknown>, null);
		await expect(new ArtReader().template()).rejects.toThrow('template');
	});
});
