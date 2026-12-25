import { BadRequestException } from '@nestjs/common';
import { PHOTO_SIDE } from '@saha-textile/release-console-contracts';

/** A JPEG's frame headers (its size): SOF0–SOF15, without the tables and the restart interval between them. */
const isFrame = (marker: number) => marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);

/** A JPEG's width and height, read from its frame header; null for anything that is not a whole JPEG. */
export function jpegSize(image: Buffer): { width: number; height: number } | null {
	if (image.length < 4 || image.readUInt16BE(0) !== 0xffd8 || image.readUInt16BE(image.length - 2) !== 0xffd9)
		return null;
	let at = 2;
	while (at + 9 <= image.length && image[at] === 0xff) {
		if (isFrame(image[at + 1] as number))
			return { height: image.readUInt16BE(at + 5), width: image.readUInt16BE(at + 7) };
		at += 2 + image.readUInt16BE(at + 2);
	}
	return null;
}

/** The picture a page sent: the middle square of the photo the person chose, as a JPEG of 256 × 256, and nothing else. */
export function photoOf(base64: string): Buffer {
	const image = Buffer.from(base64, 'base64');
	const size = jpegSize(image);
	if (size?.width !== PHOTO_SIDE || size.height !== PHOTO_SIDE)
		throw new BadRequestException('That is not a photo the console can keep. Choose a JPG, PNG or WebP.');
	return image;
}
