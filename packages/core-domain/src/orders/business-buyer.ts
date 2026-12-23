/**
 * Buying as a business at the shop checkout (owner OD7, 27 Nov): a Personal / Business choice. A business billed in
 * the home country may give its GSTIN (optional; its first two digits must be the billing address's GST State
 * code); a business billed abroad may give its own tax ID for the invoice instead (no GST input credit). Live GSTIN
 * name lookup comes later.
 */

/** What the shopper chose at checkout. The GSTIN arrives already checked for shape, State and check digit. */
export interface BusinessBuyerChoice {
	kind: 'personal' | 'business';
	businessName?: string;
	gstin?: string | null;
	taxId?: string | null;
}

/** The business details an order keeps for its invoice; all null for a personal order. */
export interface BusinessBuyerDetails {
	businessName: string | null;
	gstin: string | null;
	taxId: string | null;
}

export type BusinessBuyerProblem = 'gstin_abroad' | 'tax_id_in_home_country' | 'gstin_state_mismatch';

/** The billing address as far as this rule needs it. */
export interface BusinessBuyerBilling {
	countryCode: string;
	gstStateCode: string | null;
}

export const PERSONAL_BUYER: Readonly<BusinessBuyerDetails> = { businessName: null, gstin: null, taxId: null };

/**
 * The business details to keep, or why they can't be right: a GSTIN only for a home-country billing address and in
 * its State, a foreign tax ID only for one abroad.
 */
export function businessBuyer(
	choice: BusinessBuyerChoice,
	billing: BusinessBuyerBilling,
	homeCountry: string,
): { problem: BusinessBuyerProblem } | { details: BusinessBuyerDetails } {
	if (choice.kind === 'personal') return { details: { ...PERSONAL_BUYER } };
	const gstin = choice.gstin?.trim().toUpperCase() || null;
	const taxId = choice.taxId?.trim() || null;
	const home = billing.countryCode.toUpperCase() === homeCountry.toUpperCase();
	if (home && taxId) return { problem: 'tax_id_in_home_country' };
	if (!home && gstin) return { problem: 'gstin_abroad' };
	if (gstin && gstin.slice(0, 2) !== billing.gstStateCode) return { problem: 'gstin_state_mismatch' };
	return { details: { businessName: choice.businessName?.trim() || null, gstin, taxId } };
}

/** The name a tax invoice bills: the business when there is one, else the buyer. */
export function invoiceBuyerName(buyer: { name: string; businessName?: string | null }): string {
	return buyer.businessName || buyer.name;
}

/**
 * OD7 B5 (approved 30 Nov): the order's business in one line, as the order email shows it, "Rang Mahal Textiles · GSTIN
 * 29AAKFR1234M1ZU" (a tax ID abroad, the name alone with neither); null for a personal order.
 */
export function businessLine(
	buyer: { businessName?: string | null; gstin?: string | null; taxId?: string | null } | null | undefined,
): string | null {
	if (!buyer?.businessName) return null;
	if (buyer.gstin) return `${buyer.businessName} · GSTIN ${buyer.gstin}`;
	return buyer.taxId ? `${buyer.businessName} · Tax ID ${buyer.taxId}` : buyer.businessName;
}
