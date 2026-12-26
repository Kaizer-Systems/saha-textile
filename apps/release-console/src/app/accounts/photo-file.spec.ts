import { afterEach, describe, expect, it, vi } from 'vitest';

import { squareOf } from './photo-file';

const file = (type: string, size = 1000) => ({ type, size }) as File;

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('a photo for a person’s picture', () => {
	it('keeps the middle square of a wide or tall photo, at 256 × 256', async () => {
		const close = vi.fn();
		const draw = { fillRect: vi.fn(), drawImage: vi.fn(), fillStyle: '', imageSmoothingQuality: '' };
		vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(draw as never);
		const saved = vi
			.spyOn(HTMLCanvasElement.prototype, 'toDataURL')
			.mockReturnValue('data:image/jpeg;base64,c3F1YXJl');
		for (const [width, height, left, top] of [
			[1400, 1000, 200, 0],
			[600, 1000, 0, 200],
		]) {
			const photo = { width, height, close };
			const read = vi.fn(async () => photo);
			vi.stubGlobal('createImageBitmap', read);
			expect(await squareOf(file('image/png'))).toBe('c3F1YXJl');
			expect(read).toHaveBeenCalledWith(expect.anything(), { imageOrientation: 'from-image' });
			const side = Math.min(width as number, height as number);
			expect(draw.drawImage).toHaveBeenLastCalledWith(photo, left, top, side, side, 0, 0, 256, 256);
		}
		expect(saved).toHaveBeenCalledWith('image/jpeg', 0.92);
		expect(close).toHaveBeenCalledTimes(2);
	});

	it('refuses another kind of file, one over 10 MB, and one that is not a photo', async () => {
		await expect(squareOf(file('image/gif'))).rejects.toThrow('Choose a JPG, PNG or WebP photo.');
		await expect(squareOf(file('image/jpeg', 10 * 1024 * 1024 + 1))).rejects.toThrow('10 MB or less');
		vi.stubGlobal(
			'createImageBitmap',
			vi.fn(async () => Promise.reject(new Error('broken'))),
		);
		await expect(squareOf(file('image/webp'))).rejects.toThrow('could not be read as a photo');
	});
});
