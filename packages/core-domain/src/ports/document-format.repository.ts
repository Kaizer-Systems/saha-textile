import type {
	DocumentFormat,
	DocumentKind,
	DocumentOutput,
	DocumentSignature,
	IssuedDocument,
} from '@saha-textile/contracts';

/**
 * Settings › Document formats (`documentFormats`; bundle builder brief F, approved 2026-11-22). Exactly one active
 * format per document: `switchOn` turns the chosen one on and the document's other formats off in one transaction.
 */
export interface DocumentFormatRepository {
	list(): Promise<DocumentFormat[]>;
	findById(id: string): Promise<DocumentFormat | null>;
	/**
	 * The format a document prints with now (§9: of this output; a statement has a PDF and an Excel one); null only
	 * before the release step has seeded ours.
	 */
	findActive(doc: DocumentKind, output?: DocumentOutput): Promise<DocumentFormat | null>;
	create(format: DocumentFormat): Promise<DocumentFormat>;
	/** Saves when the stored version is still `expectedVersion`; null when someone saved in between. */
	update(format: DocumentFormat, expectedVersion: number): Promise<DocumentFormat | null>;
	switchOn(id: string, by: string): Promise<{ on: DocumentFormat; off: DocumentFormat | null } | null>;
	/** Brief 26 N12: a format no longer wanted (never the active one or a document's last). */
	remove(id: string): Promise<void>;
}

/** Brief 26 N12: documents as issued, by person, newest first. */
export interface IssuedDocumentRepository {
	listFor(employeeId: string): Promise<IssuedDocument[]>;
	save(document: IssuedDocument): Promise<IssuedDocument>;
}

/** PD6 (payroll documents brief, approved 2 Dec 2026): signatures saved for document formats, newest first. */
export interface DocumentSignatureRepository {
	list(): Promise<DocumentSignature[]>;
	findById(id: string): Promise<DocumentSignature | null>;
	create(signature: DocumentSignature): Promise<DocumentSignature>;
}
