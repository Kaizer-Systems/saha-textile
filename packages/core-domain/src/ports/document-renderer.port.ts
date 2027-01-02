/**
 * Business documents as PDF (owner decision 2026-11-17: headless Chromium through Playwright).
 * Purchase orders today; debit notes, delivery challans, tax invoices, report exports and label
 * sheets later. Core hands over finished HTML and the files it may load; the adapter decides how
 * the PDF is made, so a move to another engine touches only the adapter and one binding.
 */
export interface DocumentAsset {
	/** The path the HTML uses, e.g. `fonts/inter.woff2` or `logo.png`. */
	path: string;
	contentType: string;
	data: Uint8Array;
}

/** A paper as it is drawn. */
export interface DocumentPages {
	/**
	 * A whole HTML document. Nothing outside `assets` is fetched: the network stays closed. A long one says where it may be cut
	 * (`cutBetweenRows`, `onItsOwnPage`): it is drawn in parts then, and comes as one PDF all the same.
	 */
	html: string;
	/**
	 * A band repeated at the foot of every page (accounts brief addendum 2, AE4: the e-invoice's signed QR, IRN and
	 * acknowledgement). Self-contained HTML with inline styles; `pageNumber` / `totalPages` spans are filled in.
	 * The document's own bottom margin must leave room for it.
	 */
	footerHtml?: string;
}

export interface DocumentRenderRequest extends DocumentPages {
	/**
	 * Further papers in the same file, each from a new page. A paper's name above its pages, its foot, its page count, the size of
	 * its paper and its signature belong to that paper alone, so each is drawn by itself.
	 */
	more?: readonly DocumentPages[];
	assets: readonly DocumentAsset[];
	/** Which paper it is, for the log of one that couldn't be drawn (`taxInvoice`, `labels`, `export`): never a name. */
	kind: string;
	/** Shown by PDF readers and kept in the file's details: of several papers in one file it names them all. */
	title: string;
	author: string;
	page: {
		size: 'A4' | 'A5';
		landscape: boolean;
		/** Millimetres; the HTML's own `@page` rules win when it sets them. */
		marginMm: { top: number; right: number; bottom: number; left: number };
	};
}

/**
 * Why a PDF wasn't drawn: `document_too_large`, what drew it stopped, as it does when the server's memory runs out;
 * `document_too_slow`, it took longer than one document may.
 */
export type DocumentRenderFault = 'document_too_large' | 'document_too_slow';

/** A PDF that couldn't be drawn, by name. Any other fault keeps its own error. */
export class DocumentRenderError extends Error {
	constructor(
		readonly fault: DocumentRenderFault,
		/** What the log says beside the name, such as the memory it had taken; never shown to a person. */
		readonly detail = '',
	) {
		super(fault);
		this.name = 'DocumentRenderError';
	}
}

/** Whoever waits for a document. */
export interface DocumentAsker {
	/** Aborted once nobody waits any more: what is left of a long document isn't drawn then. An `AbortSignal` is one. */
	gone?: {
		readonly aborted: boolean;
		addEventListener(name: 'abort', left: () => void, options: { once: boolean }): void;
	};
	/** How long they wait, in milliseconds; a long document that can't be ready by then is refused at once. */
	waitsMs?: number;
}

export interface DocumentRendererPort {
	/** Throws `DocumentRenderError` when the document is more than the server can draw. */
	renderPdf(request: DocumentRenderRequest, asker?: DocumentAsker): Promise<Uint8Array>;
}
