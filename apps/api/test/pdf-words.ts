import { inflateSync } from 'node:zlib';

/**
 * The words a PDF really says, read out of the file as a person who copies its text gets them. Chrome's own PDFs only: the
 * plain objects it writes, its fonts' character maps (`ToUnicode`), and the letters it names itself where several drawn
 * signs make one (`ActualText`, as in Bengali). Text that prints as nothing is not in the file at all.
 */

/** An object of the file: what is written about it, and its unpacked contents where it has any. */
interface PdfObject {
	about: string;
	contents: string;
}

function objectsOf(pdf: Uint8Array): Map<number, PdfObject> {
	const file = Buffer.from(pdf);
	const text = file.toString('latin1');
	const found = new Map<number, PdfObject>();
	const start = /(\d+) 0 obj\s*/g;
	for (let object = start.exec(text); object; object = start.exec(text)) {
		const end = text.indexOf('endobj', start.lastIndex);
		const opens = text.indexOf('stream\n', start.lastIndex);
		const about = text.slice(start.lastIndex, opens >= 0 && opens < end ? opens : end);
		const length = opens >= 0 && opens < end ? Number(/\/Length (\d+)/.exec(about)?.[1] ?? 0) : 0;
		const from = opens + 'stream\n'.length;
		const packed = file.subarray(from, from + length);
		const contents = about.includes('/FlateDecode') ? inflateSync(packed) : packed;
		// Only a page's drawing and a font's map are read, and both are plain text.
		found.set(Number(object[1]), { about, contents: length ? contents.toString('latin1') : '' });
		start.lastIndex = length ? from + length : end;
	}
	return found;
}

const utf16 = (hex: string) =>
	Buffer.from(hex, 'hex')
		.swap16()
		.toString('utf16le')
		.replace(/^\ufeff/, '');

/** Which letters each code of a font stands for. */
function lettersOf(map: string): { digits: number; letters: Map<number, string> } {
	const letters = new Map<number, string>();
	for (const [, listed = ''] of map.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
		for (const [, code = '', to = ''] of listed.matchAll(/<([0-9A-F]+)> <([0-9A-F]+)>/gi))
			letters.set(parseInt(code, 16), utf16(to));
	for (const [, listed = ''] of map.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
		for (const [, from = '', to = '', first = ''] of listed.matchAll(/<([0-9A-F]+)> <([0-9A-F]+)> <([0-9A-F]+)>/gi))
			for (let code = parseInt(from, 16); code <= parseInt(to, 16); code += 1)
				letters.set(code, String.fromCodePoint(parseInt(first, 16) + code - parseInt(from, 16)));
	return { digits: /begincodespacerange\s*<([0-9A-F]+)>/i.exec(map)?.[1]?.length ?? 4, letters };
}

/** The text of every page, in the order it is drawn. */
export function textIn(pdf: Uint8Array): string {
	const objects = objectsOf(pdf);
	const contentsOf = (id: string | undefined) => objects.get(Number(id))?.contents ?? '';
	let said = '';
	// A page, and what a page draws as one piece (a part that is see-through, say).
	for (const { about, contents } of objects.values()) {
		const drawing = /\/Subtype \/Form\b/.test(about)
			? contents
			: contentsOf(/\/Contents (\d+) 0 R/.exec(about)?.[1]);
		if (!drawing) continue;
		const fonts = new Map(
			[...(/\/Font <<([^>]*)>>/.exec(about)?.[1] ?? '').matchAll(/\/(\w+) (\d+) 0 R/g)].map(([, name, id]) => {
				const map = /\/ToUnicode (\d+) 0 R/.exec(objects.get(Number(id))?.about ?? '')?.[1];
				return [name, lettersOf(contentsOf(map))];
			}),
		);
		let font = lettersOf('');
		// Each part that is open, and whether its letters were already named.
		const named: boolean[] = [];
		const signs =
			/\/ActualText <([0-9A-F]*)>\s*>>\s*BDC|\b(B[DM]C)\b|\b(EMC)\b|\/(\w+) [\d.]+ Tf|<([0-9A-F]+)> Tj/gi;
		for (const [, actual, opened, closed, fontName, codes] of drawing.matchAll(signs)) {
			if (actual !== undefined) {
				said += utf16(actual);
				named.push(true);
			} else if (opened) named.push(false);
			else if (closed) named.pop();
			else if (fontName) font = fonts.get(fontName) ?? lettersOf('');
			else if (codes && !named.includes(true))
				for (let at = 0; at < codes.length; at += font.digits)
					said += font.letters.get(parseInt(codes.slice(at, at + font.digits), 16)) ?? '';
		}
		said += '\n';
	}
	return said;
}

/** Compared without what a line break, a style in capitals or the way a letter is stored can change. */
const plain = (text: string) =>
	text
		.normalize('NFC')
		.replace(/[\s\u00ad\u200b-\u200d\u2060\ufeff]/gu, '')
		.toLowerCase();

/** The words that should be on the pages of a PDF and are not in it. */
export function wordsLost(words: string, pdf: Uint8Array): string[] {
	const said = plain(textIn(pdf));
	return [...new Set(words.split(/\s+/))].filter((word) => !said.includes(plain(word)));
}
