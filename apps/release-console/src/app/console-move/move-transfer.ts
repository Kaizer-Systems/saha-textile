import type { ConsoleApi } from '../data/console-api';
import type { MoveCopy } from '@saha-textile/release-console-contracts';

/**
 * How the copy travels through the device you use (move brief M1 A): the console that hands over is read part by part
 * into one file the browser saves; the other console gets that file sent in parts of 24 MiB. Each console checks the
 * size and SHA-256 itself, so a copy that did not arrive whole is never brought in.
 */

/** How far a transfer is: the part being moved (1-based), of how many, and the share of bytes done (0–100). */
export interface Progress {
	part: number;
	parts: number;
	percent: number;
}

/** The copy's file name, as the browser saves it. */
export const copyFileName = (copy: Pick<MoveCopy, 'id'>): string => `${copy.id}.db.gz`;

/** Thrown when the owner closed the dialog while the copy was still coming. */
export class TransferStopped extends Error {
	constructor() {
		super('Stopped before the copy was whole.');
	}
}

/**
 * Reads every part of the copy into one file and hands it to `save` (the browser's download). Answers the file.
 * Its size must be the copy's, or the copy did not arrive whole.
 */
export async function saveCopy(
	api: Pick<ConsoleApi, 'movePart'>,
	copy: MoveCopy,
	progress: (p: Progress) => void,
	save: (file: Blob, name: string) => void,
	stopped: () => boolean = () => false,
): Promise<Blob> {
	const parts: Blob[] = [];
	let done = 0;
	for (let n = 0; n < copy.parts; n++) {
		progress({ part: n + 1, parts: copy.parts, percent: Math.floor((done / copy.bytes) * 100) });
		const part = await api.movePart(copy.id, n);
		if (stopped()) throw new TransferStopped();
		parts.push(part);
		done += part.size;
	}
	const file = new Blob(parts, { type: 'application/gzip' });
	if (file.size !== copy.bytes)
		throw new Error(`The copy did not arrive whole (${file.size} of ${copy.bytes} bytes); save it again.`);
	progress({ part: copy.parts, parts: copy.parts, percent: 100 });
	save(file, copyFileName(copy));
	return file;
}

/** A file's SHA-256, in hex. */
export async function sha256Hex(file: Blob): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A part as base64 (the browser's own encoder, so a 24 MiB part is not built up character by character). */
export function base64Of(part: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
		reader.onerror = () => reject(new Error('This device could not read the copy.'));
		reader.readAsDataURL(part);
	});
}

/**
 * Sends a saved copy to this console in parts, after its size and SHA-256 (an unlocked session is enough: nothing
 * changes until it is brought in with the PIN). Answers the upload's id.
 */
export async function sendCopy(
	api: Pick<ConsoleApi, 'moveInStart' | 'moveInPart'>,
	file: Blob,
	progress: (p: Progress) => void,
	stopped: () => boolean = () => false,
): Promise<string> {
	const started = await api.moveInStart(file.size, await sha256Hex(file));
	for (let n = 0; n < started.parts; n++) {
		progress({
			part: n + 1,
			parts: started.parts,
			percent: Math.floor(((n * started.partBytes) / file.size) * 100),
		});
		const data = await base64Of(file.slice(n * started.partBytes, (n + 1) * started.partBytes));
		if (stopped()) throw new TransferStopped();
		await api.moveInPart(started.id, n, data);
	}
	progress({ part: started.parts, parts: started.parts, percent: 100 });
	return started.id;
}
