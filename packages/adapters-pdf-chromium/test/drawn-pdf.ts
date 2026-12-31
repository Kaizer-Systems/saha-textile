import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from '@cantoo/pdf-lib';

/** A page as a browser writes it: what it says, its size in points, and what stands on it by name, from its lower edge up. */
export interface DrawnPage {
	says: string;
	size?: [number, number];
	places?: Record<string, number>;
}

/** Letters' shapes that every PDF holds again, large enough to see whether a joined file has them once. */
const SHAPES = Array.from({ length: 4_000 }, (_, at) => String.fromCharCode(33 + ((at * 7919) % 90))).join('');

/** A PDF as Chrome writes one: its details, a font whose letters are drawn in the file, and the list of what a link leads to. */
export async function drawnPdf(pages: readonly DrawnPage[], shapes = SHAPES): Promise<Buffer> {
	const document = await PDFDocument.create({ updateMetadata: false });
	document.setTitle('Stock count');
	document.setCreator('Chromium');
	document.setProducer('Skia/PDF');
	const { context } = document;
	const letters = context.register(context.stream(shapes));
	const font = context.register(
		context.obj({ Type: 'Font', Subtype: 'Type3', CharProcs: { a: letters }, Widths: [letters, 5] }),
	);
	const dests = context.obj({});
	for (const { says, size, places = {} } of pages) {
		const page = document.addPage(size ?? [595, 842]);
		page.node.set(PDFName.of('Contents'), context.register(context.stream(`(${says}) Tj`)));
		page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font } }));
		for (const [name, y] of Object.entries(places))
			dests.set(PDFName.of(name), context.obj([page.ref, 'XYZ', 0, y, 0]));
	}
	if (dests.keys().length) document.catalog.set(PDFName.of('Dests'), dests);
	return Buffer.from(await document.save({ useObjectStreams: false, addDefaultPage: false }));
}

const text = (stream: unknown) =>
	stream instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1') : '';

/** What each page of a PDF says, and how often the file holds letters' shapes. */
export async function readPdf(pdf: Uint8Array) {
	const document = await PDFDocument.load(pdf, { updateMetadata: false });
	const { context } = document;
	const streams = context.enumerateIndirectObjects().map(([, object]) => text(object));
	const pages = document.getPages().map((page) => {
		const contents = page.node.Contents();
		const parts = contents && 'asArray' in contents ? contents.asArray() : [page.node.get(PDFName.of('Contents'))];
		const laid = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict)?.values() ?? [];
		const said = [...parts, ...laid].map((part) => (part instanceof PDFRef ? text(context.lookup(part)) : ''));
		return [...said.join(' ').matchAll(/\((.*?)\) Tj/g)].map(([, words]) => words).join(' · ');
	});
	return {
		pages,
		sizes: document.getPages().map((page) => page.getSize()),
		title: document.getTitle(),
		creator: document.getCreator(),
		showsTitle: document.catalog.getViewerPreferences()?.getDisplayDocTitle(),
		shapes: streams.filter((stream) => stream.length > 3_000).length,
	};
}

const TOKENS = new RegExp(
	[
		/<style>(?<style>.*?)<\/style>/,
		/<tbody class="part-widths">.*?(?=<\/tbody>)|<div class="part-beside">.*?(?=<div class="part-margins">)/,
		/<div class="part-margins">.*?<\/div>/,
		/<div class="part-places">(?<links>.*?)<\/div>/,
		/<thead>(?<heading><tr.*?<\/tr>)<\/thead>/,
		/<\/(?<tableEnds>table)>/,
		/<(?<newPage>div class="part-before"|div style="break-before:page"|section class="sheet"|p class="size)[^>]*>/,
		/<(?<line>tr|h1|p)(?<about>[^>]*)>(?<text>.*?)<\/(?:tr|h1|p)>/,
	]
		.map(({ source }) => source)
		.join('|'),
	'gs',
);

/**
 * A browser of a few lines: each row, heading or paragraph is one line, and a page holds as many as it is given. A table's
 * heading stands again on each of its pages. It obeys what a part's page asks of a browser: which row begins a new page, what
 * is not shown, and where a linked thing stands.
 */
export function layOut(html: string, linesOnAPage = 10): DrawnPage[] {
	const pages: Array<{ says: string[]; places: Record<string, number> }> = [];
	const stands = new Map<string, { page: number; y: number }>();
	let onNewPage: string | undefined;
	let heading = '';
	let linked: string[] = [];
	let lines = 0;
	const begin = () => {
		pages.push({ says: [], places: {} });
		lines = 0;
	};
	const say = (about: string, text: string) => {
		const id = /id="(.*?)"/.exec(about)?.[1];
		if (!pages.length || lines >= linesOnAPage || (id && id === onNewPage)) {
			begin();
			if (heading && text !== heading) say('', heading);
		}
		if (id) stands.set(id, { page: pages.length - 1, y: 800 - lines * 20 });
		pages.at(-1)?.says.push(text.replace(/<[^>]*>/g, ''));
		lines += 1;
	};
	for (const { groups = {} } of html.matchAll(TOKENS)) {
		if (groups['style'] !== undefined) onNewPage ??= /#([\w-]+)\{break-before:page\}/.exec(groups['style'])?.[1];
		else if (groups['links'] !== undefined)
			linked = [...groups['links'].matchAll(/#(.*?)"/g)].map(([, id]) => id as string);
		else if (groups['heading']) {
			// A heading never stands alone at a page's foot.
			if (lines >= linesOnAPage - 1) lines = linesOnAPage;
			say(groups['heading'], groups['heading']);
			heading = groups['heading'];
		} else if (groups['tableEnds']) heading = '';
		else if (groups['newPage']) begin();
		else if (groups['line']) say(groups['about'] as string, groups['text'] as string);
	}
	for (const id of linked) {
		const place = stands.get(id);
		if (place) (pages[place.page] as (typeof pages)[number]).places[id] = place.y;
	}
	return pages.map(({ says, places }) => ({ says: says.join(' '), places }));
}
