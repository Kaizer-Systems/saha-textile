import { brotliDecompressSync } from 'node:zlib';

import type { DocumentRenderRequest } from '@saha-textile/core-domain';

/**
 * What a PDF would print as nothing. The server that draws it has none of a laptop's fonts, so a character no font of the
 * page holds comes out blank there, while on the laptop it looks right. So the fonts themselves are read: each character
 * on the page has to be in a font that the page both names and carries.
 */

/**
 * Signs none of the documents' fonts has, drawn from DejaVu Sans, which the server's image installs for them
 * (`docker/images/Dockerfile`): what changed (→), a tick, and the elbow before a charge under its item.
 */
export const SERVER_SIGNS = '→✓└';

/** The tags a WOFF2 file writes as a number (W3C WOFF2, "Known Table Tags"); only `glyf` and `loca` are read here. */
const KNOWN_TAGS = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca'];

/** Every character a WOFF2 font has a glyph for, from its own `cmap` table. */
export function charactersOf(font: Uint8Array): Set<number> {
	const file = Buffer.from(font);
	if (file.toString('latin1', 0, 4) !== 'wOF2') throw new Error('not a WOFF2 font');
	let at = 48;
	const base128 = () => {
		for (let value = 0; ;) {
			const byte = file.readUInt8(at++);
			value = value * 128 + (byte & 127);
			if (byte < 128) return value;
		}
	};
	let offset = 0;
	let cmap: [start: number, length: number] | null = null;
	for (let left = file.readUInt16BE(12); left > 0; left -= 1) {
		const flags = file.readUInt8(at++);
		const known = flags & 63;
		const tag = known === 63 ? file.toString('latin1', at, (at += 4)) : (KNOWN_TAGS[known] ?? '');
		const length = base128();
		// `glyf` and `loca` are stored changed unless their version is 3; any other table when its version isn't 0.
		const changed = tag === 'glyf' || tag === 'loca' ? flags >> 6 !== 3 : flags >> 6 !== 0;
		const stored = changed ? base128() : length;
		if (tag === 'cmap') cmap = [offset, stored];
		offset += stored;
	}
	const tables = brotliDecompressSync(file.subarray(at, at + file.readUInt32BE(20)));
	if (!cmap) throw new Error('a font without a cmap table');
	return charactersIn(tables.subarray(cmap[0], cmap[0] + cmap[1]));
}

/** The characters of a `cmap` table, from its format 4 and format 12 maps (what fonts for Unicode text use). */
function charactersIn(cmap: Buffer): Set<number> {
	const found = new Set<number>();
	for (let map = 0; map < cmap.readUInt16BE(2); map += 1) {
		const start = cmap.readUInt32BE(4 + map * 8 + 4);
		const format = cmap.readUInt16BE(start);
		if (format === 12)
			for (let group = 0; group < cmap.readUInt32BE(start + 12); group += 1) {
				const at = start + 16 + group * 12;
				for (let c = cmap.readUInt32BE(at); c <= cmap.readUInt32BE(at + 4); c += 1) found.add(c);
			}
		if (format === 4) {
			const segments = cmap.readUInt16BE(start + 6) / 2;
			const [ends, starts] = [start + 14, start + 16 + segments * 2];
			for (let segment = 0; segment < segments; segment += 1) {
				const last = cmap.readUInt16BE(ends + segment * 2);
				for (let c = cmap.readUInt16BE(starts + segment * 2); c <= last && c < 0xffff; c += 1) found.add(c);
			}
		}
	}
	return found;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** The words a page shows: its text without tags, styles and scripts, and what its style prints (`content: "…"`). */
export function wordsOn(html: string): string {
	const printed = [...html.matchAll(/content:\s*"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1]);
	const text = html
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<(style|script|title)\b[\s\S]*?<\/\1>/gi, '')
		.replace(/<[^>]+>/g, ' ');
	return [text, ...printed]
		.join(' ')
		.replace(/&#(x?)([0-9a-f]+);/gi, (_, hex: string, code: string) =>
			String.fromCodePoint(parseInt(code, hex ? 16 : 10)),
		)
		.replace(/&([a-z]+);/gi, (whole, name: string) => NAMED[name.toLowerCase()] ?? whole);
}

/** The families the page's body names, from every rule for it. */
function familiesOf(css: string): Set<string> {
	const rules = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter(([, selector]) =>
		/(^|[\s,])body\s*$/.test(selector ?? ''),
	);
	const named = rules.flatMap(([, , rule]) => /font(?:-family)?:([^;]+)/.exec(rule ?? '')?.[1]?.split(',') ?? []);
	// The shorthand's first family stands after the size: `10.5pt/1.45 'Public Sans'`.
	return new Set(named.map((one) => /'([^']+)'/.exec(one)?.[1] ?? one.trim()));
}

/** Whether a face is used for a character: all of them, or those its `unicode-range` gives. */
function rangeOf(face: string): (character: number) => boolean {
	const ranges = (/unicode-range:([^;}]+)/.exec(face)?.[1] ?? 'U+0-10FFFF').split(',').map((range) =>
		range
			.trim()
			.slice(2)
			.split('-')
			.map((end) => parseInt(end, 16)),
	);
	return (character) => ranges.some(([from = 0, to = from]) => character >= from && character <= to);
}

/**
 * The characters of a page that no font it names and carries has, nor the server's own for signs: what the server prints
 * as blanks. Empty when every one of them prints.
 */
export function blanksOn(request: Pick<DocumentRenderRequest, 'html' | 'assets'>): string[] {
	const files = new Map(request.assets.map((asset) => [asset.path, asset.data]));
	const linked = [...request.html.matchAll(/<link[^>]+href="([^"]+)"/g)].map((match) => files.get(match[1] ?? ''));
	const css = [
		...linked.map((sheet) => (sheet ? Buffer.from(sheet).toString('utf8') : '')),
		...[...request.html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1] ?? ''),
	]
		.join('\n')
		.replace(/\/\*[\s\S]*?\*\//g, '');
	const families = familiesOf(css);
	const held = new Set<number>([...SERVER_SIGNS].map((sign) => sign.codePointAt(0) as number));
	for (const [face] of css.matchAll(/@font-face\s*\{[^}]*\}/g)) {
		const family = /font-family:\s*['"]?([^'";}]+)/.exec(face)?.[1]?.trim() ?? '';
		const file = files.get(/url\(\s*['"]?([^'")]+)/.exec(face)?.[1] ?? '');
		const used = rangeOf(face);
		if (families.has(family) && file)
			for (const character of charactersOf(file)) if (used(character)) held.add(character);
	}
	// Spaces, line breaks and the joiners between letters draw nothing of their own.
	const shown = [...new Set(wordsOn(request.html))].filter((c) => !/[\s\u200b-\u200d\u2060\ufeff]/u.test(c));
	return shown.filter((c) => !held.has(c.codePointAt(0) as number)).sort();
}
