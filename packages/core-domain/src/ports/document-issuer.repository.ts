import type { DocumentIssuer, IssuedDetails } from '@saha-textile/contracts';

/**
 * Locations brief §9b (9.2, approved 7 Dec 2026): each issued document's details as kept (`documentIssuers`), by
 * the document's kind and id. Written once; a later change to a location never changes a copy already kept.
 */
export interface DocumentIssuerRepository {
	find(key: string): Promise<IssuedDetails | null>;
	/** Keeps the copy unless one is kept already, and returns the one kept. */
	keep(key: string, issuer: DocumentIssuer, at: string): Promise<IssuedDetails>;
}
