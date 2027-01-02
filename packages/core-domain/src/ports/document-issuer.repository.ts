import type { DocumentIssuer, IssuedDetails } from '@saha-textile/contracts';

/**
 * Locations brief §9b (9.2, approved 7 Dec 2026): each issued document's details as kept (`documentIssuers`), by
 * the document's kind and id. Written once; a later change to a location never changes a copy already kept.
 */
export interface DocumentIssuerRepository {
	/** The copy kept, and how many corrected slips have put the paper right until now (`DetailPapersPort.putRight`). */
	find(key: string): Promise<{ kept: IssuedDetails | null; slips: number }>;
	/**
	 * Keeps the copy unless one is kept already, and returns the one kept. One kept before the document was issued came
	 * from a draft's print and gives way. Null, and nothing is kept, when a slip put the paper right after `slips` was
	 * read: the details have to be read again.
	 */
	keep(
		key: string,
		issuer: DocumentIssuer,
		when: { at: string; issuedAt: string; slips: number },
	): Promise<IssuedDetails | null>;
}
