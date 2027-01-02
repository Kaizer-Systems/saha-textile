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

/** One row of a made file as whoever made it knows it: nothing of it was read from the file. */
export interface MadeRow {
	/** Its first line and how many it takes; and the byte after its line end. */
	readonly line: number;
	readonly lines: number;
	readonly to: number;
	/** Null for a blank row. */
	readonly cells: { readonly name: string; readonly paise: bigint | null } | null;
}
export interface MadeFile {
	readonly bytes: Uint8Array;
	/** The byte after the heading. */
	readonly heading: number;
	readonly rows: readonly MadeRow[];
	/** No line end closes its last row. */
	readonly open: boolean;
}

const NAMES = ['Nila', 'New Rani', 'Ask Gopal', 'তাঁত', 'Sari, red', 'two\nlines', 'say "yes"', 'Anu'];
const cell = (text: string) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

/** A file of names and amounts made by chance: blank lines, cells over two lines, amounts that aren't any, two line ends. */
export function madeFile(start: number, count: number): MadeFile {
	const next = chance(start);
	const lineEnd = next(2) ? '\n' : '\r\n';
	const size = (text: string) => new TextEncoder().encode(text).byteLength;
	let text = `Name,Amount${lineEnd}`;
	const heading = size(text);
	const rows: MadeRow[] = [];
	let line = 2;
	let open = false;
	for (let at = 0; at < count; at += 1) {
		const last = at === count - 1 && next(2) === 0;
		open = last;
		if (next(6) === 0 && !last) {
			text += lineEnd;
			rows.push({ line, lines: 1, to: size(text), cells: null });
			line += 1;
			continue;
		}
		const name = NAMES[next(NAMES.length)] as string;
		const paise = next(8) === 0 ? null : BigInt(next(2_000_000)) - 500_000n;
		const whole = paise === null ? 0n : paise < 0n ? -paise : paise;
		const amount =
			paise === null ? 'ten' : `${paise < 0n ? '-' : ''}${whole / 100n}.${String(whole % 100n).padStart(2, '0')}`;
		text += `${cell(name)},${amount}${last ? '' : lineEnd}`;
		const lines = name.includes('\n') ? 2 : 1;
		rows.push({ line, lines, to: size(text), cells: { name, paise } });
		line += lines;
	}
	return { bytes: new TextEncoder().encode(text), heading, rows, open };
}
