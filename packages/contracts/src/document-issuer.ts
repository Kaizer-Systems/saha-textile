import { z } from 'zod';

import { Id, IsoDateTime } from './common';

/**
 * Locations brief §9b (9.2, approved 7 Dec 2026): every document prints the details of the location it belongs to,
 * never a fixed text in its format and never the location the person printing it works at. These are those details
 * as a document prints them: from its location (address, State, phone, email, jurisdiction, Shops & Establishment
 * number, the name on its documents, who signs), its GST registration (GSTIN and the name registered on it) and the
 * company (legal and trade name, PAN; a location without its own phone or email prints the company's).
 *
 * An issued document keeps a copy of them as they were the day it was issued (`asOf`), so a later change to a
 * location never changes a document already issued.
 */
export const DocumentIssuer = z.object({
	/** The location it belongs to; null for a company-wide document (Form 16, a journal). */
	locationId: Id.nullable(),
	locationName: z.string(),
	/** The location's "Name on its documents": the company's, or its own under the company's. */
	nameOnDocuments: z.enum(['company', 'location']),
	legalName: z.string(),
	/** The names the company had before, the newest first, where the law has them printed beside the present one that day. */
	formerNames: z.array(z.string()).optional(),
	tradeName: z.string(),
	/** The address's own lines, then the city and PIN apart. */
	addressLines: z.array(z.string()),
	city: z.string(),
	pin: z.string(),
	stateCode: z.string(),
	stateName: z.string(),
	gstin: z.string().nullable(),
	/** The legal name on the GST registration (printed beside the GSTIN when it differs from the company's). */
	registeredName: z.string(),
	phone: z.string(),
	email: z.string(),
	/** "Kolkata": printed as "Subject to Kolkata jurisdiction". */
	jurisdiction: z.string(),
	shopsEstablishmentNo: z.string(),
	pan: z.string().nullable(),
	/** The saved signature its documents stamp (Document formats' signatures); null: the format's own. */
	signature: z.object({ id: z.string(), name: z.string(), title: z.string() }).nullable(),
	/** The moment these details are as of: the document's issue (or, for one never issued, its printing). */
	asOf: IsoDateTime,
});
export type DocumentIssuer = z.infer<typeof DocumentIssuer>;

/** §9b: an issued document's details as kept: the document (kind and id) and the copy. */
export const IssuedDetails = z.object({
	key: z.string().min(3).max(160),
	issuer: DocumentIssuer,
	keptAt: IsoDateTime,
});
export type IssuedDetails = z.infer<typeof IssuedDetails>;
