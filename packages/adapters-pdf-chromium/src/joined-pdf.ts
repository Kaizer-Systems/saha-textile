import { createHash } from 'node:crypto';

import type { PDFDocument, PDFObject, PDFRef } from '@cantoo/pdf-lib';

import type { Place } from './paper-parts';

/** Read when the first paper is joined: most workers never print one that long, and the package takes memory of its own. */
const library = () => import('@cantoo/pdf-lib');

/** Every page's size, in points. */
const sizesOf = (document: PDFDocument) => document.getPages().map((page) => page.getSize());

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

/**
 * The parts of a paper as one PDF. A part is read, its pages are taken over, and it is let go before the next one is drawn.
 * What is the same in several parts, such as the letters' shapes and the logo, is kept once.
 */
export class JoinedPdf {
	/** The first object with a content, by that content. */
	private readonly known = new Map<string, PDFRef>();

	private constructor(private readonly document: PDFDocument) {}

	static async begin(): Promise<JoinedPdf> {
		const { PDFDocument } = await library();
		return new JoinedPdf(await PDFDocument.create({ updateMetadata: false }));
	}

	/** Takes over a part's pages from `from` up to, and without, `to`. */
	async add(part: PrintedPart, from: number, to: number): Promise<void> {
		const { document } = this;
		if (document.getPageCount() === 0) {
			// The file's details are those the browser wrote into its first part: the title, which a reader shows, and the day.
			const { PDFDict } = await library();
			const { context } = part.document;
			const details = context.lookup(context.trailerInfo.Info, PDFDict);
			document.context.trailerInfo.Info = document.context.register(details.clone(document.context));
			document.catalog.getOrCreateViewerPreferences().setDisplayDocTitle(true);
		}
		const before = document.context.largestObjectNumber;
		const wanted = Array.from({ length: to - from }, (_, at) => from + at);
		for (const page of await document.copyPages(part.document, wanted)) document.addPage(page);
		await this.once(before);
	}

	/** Every page's size, in points. */
	sizes(): Array<{ width: number; height: number }> {
		return sizesOf(this.document);
	}

	/** Lays the pages of another PDF over these, one over each. */
	async over(pdf: Uint8Array): Promise<void> {
		const { PDFDocument } = await library();
		const numbers = await PDFDocument.load(pdf, { updateMetadata: false });
		const pages = this.document.getPages();
		if (numbers.getPageCount() !== pages.length)
			throw new Error(`${numbers.getPageCount()} page numbers for ${pages.length} pages`);
		const laid = await this.document.embedPdf(numbers, numbers.getPageIndices());
		for (const [at, page] of pages.entries()) page.drawPage(laid[at] as (typeof laid)[number]);
	}

	save(): Promise<Uint8Array> {
		return this.document.save({ addDefaultPage: false, updateFieldAppearances: false });
	}

	/** Lets go of each object after the number `before` that is the same as one the file has, and points to that one instead. */
	private async once(before: number): Promise<void> {
		const { PDFArray, PDFDict, PDFPageLeaf, PDFRawStream, PDFRef } = await library();
		const { context } = this.document;
		const added = () => context.enumerateIndirectObjects().filter(([ref]) => ref.objectNumber > before);
		const contentOf = (object: PDFObject): string | null => {
			if (object instanceof PDFRawStream)
				return `${object.dict} ${createHash('sha256').update(object.contents).digest('hex')}`;
			return object instanceof PDFDict && !(object instanceof PDFPageLeaf) ? object.toString() : null;
		};
		for (;;) {
			const same = new Map<PDFRef, PDFRef>();
			for (const [ref, object] of added()) {
				const content = contentOf(object);
				if (!content) continue;
				const first = this.known.get(content);
				if (!first) this.known.set(content, ref);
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
	}
}
