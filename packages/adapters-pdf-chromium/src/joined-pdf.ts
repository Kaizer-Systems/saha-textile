import { createHash } from 'node:crypto';

import type { PDFDocument, PDFObject, PDFRef } from '@cantoo/pdf-lib';

import type { Place } from './paper-parts';

/** Read when the first paper is joined: most workers never print one that long, and the package takes memory of its own. */
const library = () => import('@cantoo/pdf-lib');

/** A printed part, read. */
export interface PrintedPart {
	document: PDFDocument;
	pages: number;
	/** Where the things in it stand that a link leads to, by their names. */
	places: Map<string, Place>;
}

export async function printedPart(pdf: Uint8Array): Promise<PrintedPart> {
	const { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber } = await library();
	const document = await PDFDocument.load(pdf, { updateMetadata: false });
	const pages = new Map(document.getPages().map((page, at) => [page.ref, at]));
	const places = new Map<string, Place>();
	const named = document.catalog.lookupMaybe(PDFName.of('Dests'), PDFDict);
	for (const [name, value] of named?.entries() ?? []) {
		const at = document.context.lookup(value, PDFArray);
		// [the page, /XYZ, x, y, the zoom]
		const page = pages.get(at.get(0) as PDFRef) as number;
		places.set(name.decodeText(), { page, y: at.lookup(3, PDFNumber).asNumber() });
	}
	return { document, pages: pages.size, places };
}

/** The parts of a paper as one PDF. */
export interface JoinedPdf {
	/** Takes over a part's pages from `from` up to, and without, `to`. */
	add(part: PrintedPart, from: number, to: number): Promise<void>;
	/** Every page's size, in points. */
	sizes(): Array<{ width: number; height: number }>;
	/** Lays the pages of another PDF over these, one over each. */
	over(pdf: Uint8Array): Promise<void>;
	save(): Promise<Uint8Array>;
}

/**
 * Begins a PDF of a paper's parts. A part is read, its pages are taken over, and it is let go before the next one is drawn.
 * What is the same in several parts, such as the letters' shapes and the logo, is kept once. `title` is what a reader shows
 * for the file where it isn't the first part's own.
 */
export async function joinedPdf(title?: string): Promise<JoinedPdf> {
	const { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFPageLeaf, PDFRawStream, PDFRef } =
		await library();
	const document = await PDFDocument.create({ updateMetadata: false });
	const { context } = document;
	/** The first object with a content, by that content. */
	const known = new Map<string, PDFRef>();
	const contentOf = (object: PDFObject): string | null => {
		if (object instanceof PDFRawStream)
			return `${object.dict} ${createHash('sha256').update(object.contents).digest('hex')}`;
		return object instanceof PDFDict && !(object instanceof PDFPageLeaf) ? object.toString() : null;
	};

	/** Lets go of each object after the number `before` that is the same as one the file has, and points to that one instead. */
	const once = (before: number): void => {
		const added = () => context.enumerateIndirectObjects().filter(([ref]) => ref.objectNumber > before);
		for (;;) {
			const same = new Map<PDFRef, PDFRef>();
			for (const [ref, object] of added()) {
				const content = contentOf(object);
				if (!content) continue;
				const first = known.get(content);
				if (!first) known.set(content, ref);
				else if (first !== ref) same.set(ref, first);
			}
			if (same.size === 0) return;
			for (const ref of same.keys()) context.delete(ref);
			const point = (object: PDFObject | undefined): void => {
				if (object instanceof PDFRawStream) point(object.dict);
				else if (object instanceof PDFDict) {
					for (const [name, value] of object.entries()) {
						const first = value instanceof PDFRef ? same.get(value) : undefined;
						if (first) object.set(name, first);
						else point(value);
					}
				} else if (object instanceof PDFArray) {
					for (const [at, value] of object.asArray().entries()) {
						const first = value instanceof PDFRef ? same.get(value) : undefined;
						if (first) object.set(at, first);
						else point(value);
					}
				}
			};
			// What pointed to one of them may be the same as something else now.
			for (const [, object] of added()) point(object);
		}
	};

	return {
		async add(part, from, to) {
			if (document.getPageCount() === 0) {
				// The file's details are those the browser wrote into its first part: the title, which a reader shows, and the day.
				const own = part.document.context;
				const details = own.lookup(own.trailerInfo.Info, PDFDict).clone(context);
				if (title) details.set(PDFName.of('Title'), PDFHexString.fromText(title));
				context.trailerInfo.Info = context.register(details);
				document.catalog.getOrCreateViewerPreferences().setDisplayDocTitle(true);
			}
			const before = context.largestObjectNumber;
			const wanted = Array.from({ length: to - from }, (_, at) => from + at);
			for (const page of await document.copyPages(part.document, wanted)) document.addPage(page);
			once(before);
		},
		sizes: () => document.getPages().map((page) => page.getSize()),
		async over(pdf) {
			const numbers = await PDFDocument.load(pdf, { updateMetadata: false });
			const pages = document.getPages();
			if (numbers.getPageCount() !== pages.length)
				throw new Error(`${numbers.getPageCount()} page numbers for ${pages.length} pages`);
			const laid = await document.embedPdf(numbers, numbers.getPageIndices());
			for (const [at, page] of pages.entries()) page.drawPage(laid[at] as (typeof laid)[number]);
		},
		save: () => document.save({ addDefaultPage: false, updateFieldAppearances: false }),
	};
}
