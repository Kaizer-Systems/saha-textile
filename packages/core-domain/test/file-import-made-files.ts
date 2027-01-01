import type { FileLetters } from '@saha-textile/contracts';

/** Numbers that look like chance and are the same for the same start: a test that fails names its start. */
export function chance(start: number): (below: number) => number {
	let state = start >>> 0;
	return (below) => {
		state = (state + 0x6d2b79f5) >>> 0;
		let mixed = Math.imul(state ^ (state >>> 15), state | 1);
		mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
		return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
	};
}

/** A text as a file holds it. */
export function inBytes(text: string, letters: FileLetters): Uint8Array {
	if (letters === 'utf-8') return new TextEncoder().encode(text);
	const bytes = new Uint8Array(text.length * 2);
	for (let at = 0; at < text.length; at += 1) {
		const unit = text.charCodeAt(at);
		const [low, high] = [unit & 255, unit >> 8];
		bytes.set(letters === 'utf-16le' ? [low, high] : [high, low], at * 2);
	}
	return bytes;
}

export const readLetters = (bytes: Uint8Array, letters: FileLetters): string =>
	new TextDecoder(letters, { ignoreBOM: true }).decode(bytes);
