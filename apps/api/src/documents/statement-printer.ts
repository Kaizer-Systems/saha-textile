import type { DocumentBlock, DocumentKind, DocumentOutput } from '@saha-textile/contracts';

/**
 * Locations brief §9 (9.1, approved 7 Dec 2026): the statements print with formats from Settings › Document formats,
 * but their figures come from the books (the reports module). The builder reaches the statement printer through this
 * token, which the reports module provides, so the documents module never imports reports.
 */
export const STATEMENT_PRINTER = Symbol('StatementPrinter');

export interface StatementPrinter {
	preview(
		doc: Extract<DocumentKind, 'profitAndLoss' | 'balanceSheet' | 'plByLocation'>,
		output: DocumentOutput,
		blocks: readonly DocumentBlock[],
	): Promise<{
		html: string;
		file: () => Promise<{ fileName: string; contentType: string; data: Uint8Array }>;
	}>;
}
