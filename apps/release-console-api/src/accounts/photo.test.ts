import { describe, expect, it } from 'vitest';

import { jpegOf } from './person.fixture.js';
import { jpegSize } from './photo.js';

describe('a photo’s size', () => {
	it('is read from its frame header, whichever kind of JPEG it is', () => {
		expect(jpegSize(jpegOf(256, 200))).toEqual({ width: 256, height: 200 });
		expect(jpegSize(jpegOf(10, 20, 0xc2))).toEqual({ width: 10, height: 20 });
	});

	it('is not there for anything that is not a whole JPEG with a frame', () => {
		expect(jpegSize(Buffer.from('ab'))).toBeNull();
		expect(jpegSize(Buffer.from('not a picture'))).toBeNull();
		expect(jpegSize(jpegOf(256, 256).subarray(0, -2))).toBeNull();
		// A table (0xC4) is not a frame, and a file that ends before one has no size.
		expect(jpegSize(jpegOf(256, 256, 0xc4))).toBeNull();
		expect(
			jpegSize(Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(12), Buffer.from([0xff, 0xd9])])),
		).toBeNull();
	});
});
