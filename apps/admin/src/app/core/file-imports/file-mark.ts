/** So much of a file is held in the memory at a time. */
const PIECE_BYTES = 16 * 1024 * 1024;

const digest = async (bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) =>
	new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

/**
 * A mark made from every byte of a file, however large: an upload that was cut off goes on only with the very same file. One
 * in which a single letter was changed since has another mark, also when it is as long as before.
 */
export async function fileMark(file: Blob): Promise<string> {
	const pieces = Math.ceil(file.size / PIECE_BYTES);
	const marks = new Uint8Array(pieces * 32);
	for (let at = 0; at < pieces; at += 1) {
		const piece = file.slice(at * PIECE_BYTES, (at + 1) * PIECE_BYTES);
		marks.set(await digest(await piece.arrayBuffer()), at * 32);
	}
	return [...(await digest(marks))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
