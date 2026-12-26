/**
 * The pictures of the CA questionnaire. Each is four files in the developer portal's static folder, under
 * /img/ca-questions: `<name>-desktop.webp`, which the round page names and the live card opens at full size,
 * `<name>-tablet.webp`, which the card shows because it is as narrow as a tablet, `<name>-phone.webp` for the card on a
 * phone (src/components/CaQuestionnaire/Pictures.tsx), and `<name>-word.png` for the Word form, because Word can't show
 * WebP.
 *
 * Copies: the four files of a picture are made together from one original and replaced together.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STATIC = resolve(dirname(fileURLToPath(import.meta.url)), '../../apps/developer-portal/static');
export const PICTURE = /^\/img\/ca-questions\/(?:[a-z0-9-]+\/)*[a-z0-9-]+-desktop\.webp$/;

/** The picture's four files, from the portal's static folder. */
export function pictureFiles(src) {
	const name = src.slice(1).replace(/-desktop\.webp$/, '');
	return [`${name}-desktop.webp`, `${name}-tablet.webp`, `${name}-phone.webp`, `${name}-word.png`];
}

/** The picture for the Word form with its size in pixels (from the PNG's own header), or null when it isn't there. */
export function wordPicture(src, read = readFileSync) {
	if (!PICTURE.test(src)) return null;
	try {
		const data = read(resolve(STATIC, pictureFiles(src)[3]));
		return { data, width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
	} catch (error) {
		if (error.code === 'ENOENT') return null;
		throw error;
	}
}
