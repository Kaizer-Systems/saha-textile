import { inflateSync } from 'node:zlib';

/**
 * The words a PDF really says, read out of the file as a person who copies its text gets them. The PDFs this server makes
 * only: the plain objects Chrome writes, or the packed ones of a paper joined from parts, its fonts' character maps
 * (`ToUnicode`), and the letters it names itself where several drawn signs make one (`ActualText`, as in Bengali). Text that
 * prints as nothing is not in the file at all.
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
		// Looked for in this object alone: a file with tags has many thousand objects after its last stream.
		const [about = '', stream] = text.slice(start.lastIndex, end).split('stream\n', 2);
		const length = stream === undefined ? 0 : Number(/\/Length (\d+)/.exec(about)?.[1] ?? 0);
		const from = start.lastIndex + about.length + 'stream\n'.length;
		const packed = file.subarray(from, from + length);
		// Only a page's drawing, a font's map and packed objects are read, and all are plain text.
		const contents = (about.includes('/FlateDecode') && length ? inflateSync(packed) : packed).toString('latin1');
		found.set(Number(object[1]), { about, contents });
		if (about.includes('/ObjStm')) {
			// Many objects packed as one: first each one's number and where it begins, then the objects.
			const first = Number(/\/First (\d+)/.exec(about)?.[1]);
			const listed = [...contents.slice(0, first).matchAll(/(\d+) (\d+)/g)].map(([, id, at]) => [
				Number(id),
				Number(at),
			]);
			for (const [index, [id = 0, at = 0]] of listed.entries())
				found.set(id, {
					about: contents.slice(first + at, first + (listed[index + 1]?.[1] ?? Infinity)),
					contents: '',
				});
		}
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

/** What each page says, in the order it is drawn, and after it what the page draws as one piece (a part that is see-through, say). */
export function pagesIn(pdf: Uint8Array): string[] {
	const objects = objectsOf(pdf);
	const contentsOf = (id: string | undefined) => objects.get(Number(id))?.contents ?? '';
	const listed = (text: string | undefined) =>
		[...(text ?? '').matchAll(/(\d+) 0 R/g)].flatMap(([, id]) => objects.get(Number(id)) ?? []);
	const saidBy = ({ about, contents }: PdfObject): string => {
		const pieces = listed(/\/XObject <<([^>]*)>>/.exec(about)?.[1]).filter((one) =>
			/\/Subtype \/Form\b/.test(one.about),
		);
		const own = listed(/\/Contents \[?((?:\s*\d+ 0 R)+)/.exec(about)?.[1]);
		return [drawnWords(own.map((one) => one.contents).join('\n') || contents, about), ...pieces.map(saidBy)].join(
			'\n',
		);
	};
	const drawnWords = (drawing: string, about: string): string => {
		let said = '';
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
		return said;
	};
	return [...objects.values()].filter(isPage).map(saidBy);
}

const isPage = ({ about }: PdfObject) => /\/Type \/Page\b/.test(about);

/**
 * Where on each page the stretches of its text begin, in points from its lower left corner. What is laid over a page, as a joined
 * paper's numbers are, is not among them.
 */
export function placesIn(pdf: Uint8Array): string[][] {
	const objects = objectsOf(pdf);
	return [...objects.values()].filter(isPage).map(({ about }) => {
		const own = /\/Contents \[?((?:\s*\d+ 0 R)+)/.exec(about)?.[1] ?? '';
		const drawn = [...own.matchAll(/(\d+) 0 R/g)].map(([, id]) => objects.get(Number(id))?.contents).join('\n');
		// What a drawing's own measure is on the page: how large, and from where. Nothing on a paper is turned.
		let now = { across: 1, up: 1, x: 0, y: 0 };
		const kept: Array<typeof now> = [];
		const places = new Set<string>();
		for (const [sign, , numbers = '', what] of drawn.matchAll(/\b([qQ])\b|((?:-?[\d.]+ ){6})(cm|Tm)\b/g)) {
			if (sign === 'q') kept.push(now);
			else if (sign === 'Q') now = kept.pop() ?? now;
			else {
				const [across = 0, , , up = 0, x = 0, y = 0] = numbers.split(' ').map(Number);
				const at = { x: now.x + x * now.across, y: now.y + y * now.up };
				if (what === 'cm') now = { across: now.across * across, up: now.up * up, ...at };
				else places.add(`${at.x.toFixed(1)}, ${at.y.toFixed(1)}`);
			}
		}
		return [...places];
	});
}

/** Each page's width and height in whole millimetres. */
export const sizesIn = (pdf: Uint8Array): string[] =>
	[...objectsOf(pdf).values()].filter(isPage).map(({ about }) => {
		const [, width, height] = /\/MediaBox \[ ?0 0 ([\d.]+) ([\d.]+)/.exec(about) ?? [];
		return [width, height].map((points) => Math.round((Number(points) * 25.4) / 72)).join(' × ');
	});

/** The text of every page. */
export const textIn = (pdf: Uint8Array): string => `${pagesIn(pdf).join('\n')}\n`;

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
