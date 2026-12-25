import { PHOTO_FILE_BYTES, PHOTO_SIDE, PHOTO_TYPES } from '@saha-textile/release-console-contracts';

const QUALITY = 0.92;

/** A photo that cannot be used, with what to say about it. */
export class PhotoRefused extends Error {}

/**
 * The middle square of a chosen photo as a JPEG of 256 × 256, in base64. The browser reads the file (turned the way the
 * camera held it) and draws the square; only that leaves this page, so nothing else in the file (its place, its camera)
 * reaches the console.
 */
export async function squareOf(file: File): Promise<string> {
	if (!(PHOTO_TYPES as readonly string[]).includes(file.type))
		throw new PhotoRefused('Choose a JPG, PNG or WebP photo.');
	if (file.size > PHOTO_FILE_BYTES) throw new PhotoRefused('Choose a photo of 10 MB or less.');
	const photo = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => {
		throw new PhotoRefused('This file could not be read as a photo. Choose another one.');
	});
	const side = Math.min(photo.width, photo.height);
	const canvas = document.createElement('canvas');
	canvas.width = PHOTO_SIDE;
	canvas.height = PHOTO_SIDE;
	const draw = canvas.getContext('2d') as CanvasRenderingContext2D;
	// A see-through PNG is laid on the pictures' own dark ground; a JPEG has no see-through parts.
	draw.fillStyle = '#0b1b2b';
	draw.fillRect(0, 0, PHOTO_SIDE, PHOTO_SIDE);
	draw.imageSmoothingQuality = 'high';
	draw.drawImage(
		photo,
		(photo.width - side) / 2,
		(photo.height - side) / 2,
		side,
		side,
		0,
		0,
		PHOTO_SIDE,
		PHOTO_SIDE,
	);
	photo.close();
	return canvas.toDataURL('image/jpeg', QUALITY).slice('data:image/jpeg;base64,'.length);
}
