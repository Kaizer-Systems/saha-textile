import type { Supplier, SupplierOnPaper } from '@saha-textile/contracts';

/** What a purchase paper prints of the party it goes to: the block kept on the paper, or the supplier record. */
export type PartyOnPaper = Pick<SupplierOnPaper, 'legalName' | 'gstin' | 'stateCode' | 'stateName' | 'address'> &
	Partial<Pick<SupplierOnPaper, 'phone' | 'email'>>;

/**
 * C-04: the supplier as a purchase paper is issued to them, from their record as it stands at that moment. Copied
 * value: kept as issued on purpose (the caller writes it in the transaction that posts or sends the paper, and nothing
 * refreshes it), so a re-print after the supplier is renamed, moves or changes GSTIN still shows the party it went to.
 */
export function supplierOnPaper(
	supplier: Pick<Supplier, 'legalName' | 'gstin' | 'stateCode' | 'stateName' | 'address' | 'phone' | 'email'>,
	copied: SupplierOnPaper['copied'],
): SupplierOnPaper {
	return {
		legalName: supplier.legalName,
		gstin: supplier.gstin,
		stateCode: supplier.stateCode,
		stateName: supplier.stateName,
		address: { line: supplier.address.line, city: supplier.address.city, pin: supplier.address.pin },
		phone: supplier.phone,
		email: supplier.email,
		copied,
	};
}

/**
 * The party a purchase paper prints: the block kept on it when it has one (posted, sent), else the supplier's record
 * as it is today (a draft, a paper issued before the block existed and not yet given one), else none.
 */
export function partyOnPaper(
	kept: SupplierOnPaper | null | undefined,
	supplier: PartyOnPaper | null,
): PartyOnPaper | null {
	return kept ?? supplier;
}
