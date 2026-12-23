import { heicColourProfile, withColourProfile } from '@saha-textile/core-domain/media-files';

export type HeicConvert = (blob: Blob, quality: number) => Promise<Blob>;

/** Top quality: a photo is never saved any lower (owner, 2 Dec 2026). */
const TOP_QUALITY = 1;

/** The converter is a WebAssembly program; it loads only when a HEIC photo is picked. */
const heicTo: HeicConvert = async (blob, quality) =>
	(await import('heic-to')).heicTo({ blob, type: 'image/jpeg', quality });

/**
 * A HEIC or HEIF photo (iPhone, many Android phones) as a full-size JPEG, made in the browser (decision 6), at top
 * quality only: the quality is never lowered (owner, 2 Dec 2026; under the old 25 MB limit it stepped down to 95 and
 * 90). A JPEG over the 100 MB limit is listed with the other big photos (B04). The photo's own colour profile is put
 * back so wide-colour reds and pinks keep their colour (the fix tested on 15 Nov). The image worker then makes its
 * versions like any other JPEG.
 */
export async function heicToJpeg(file: File, convert: HeicConvert = heicTo): Promise<File> {
	const icc = heicColourProfile(new Uint8Array(await file.arrayBuffer()));
	const jpeg = await convert(file, TOP_QUALITY);
	const made = icc
		? new Blob([withColourProfile(new Uint8Array(await jpeg.arrayBuffer()), icc) as Uint8Array<ArrayBuffer>], {
				type: 'image/jpeg',
			})
		: jpeg;
	const name = /\.(heic|heif)$/i.test(file.name) ? file.name.replace(/\.(heic|heif)$/i, '.jpg') : `${file.name}.jpg`;
	return new File([made], name, { type: 'image/jpeg', lastModified: file.lastModified });
}
