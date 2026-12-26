import type { PurchaseTaxType, SupplierKind } from '@saha-textile/contracts';

import { purchaseTaxType } from './purchase-entry-math';

/** What either form types about a party's GST standing. */
export interface PartyGstInput {
	kind: SupplierKind;
	gstin: string | null;
	pan: string | null;
	stateCode: string;
}

/** A party's GST standing as it is stored. */
export type PartyGst = PartyGstInput;

/** What either form types about the party as a supplier. */
export interface SupplierSideInput extends PartyGstInput {
	paymentTermsDays: number;
	usesItemCodes: boolean;
}

/** The supplier side as it is stored on the party's record. */
export interface SupplierSide extends PartyGst {
	paymentTermsDays: number;
	usesItemCodes: boolean;
	taxType: PurchaseTaxType;
}

/** Characters 3 to 12 of a GSTIN are its holder's PAN (the GSTIN's own make-up). */
const panOfGstin = (gstin: string): string => gstin.slice(2, 12);

/**
 * A party's GST standing, built the same way whichever form saves it: a registered party's State and PAN come from
 * its GSTIN, and an unregistered party keeps no GSTIN, whatever was typed.
 */
export function partyGst(input: PartyGstInput): PartyGst {
	return {
		kind: input.kind,
		gstin: input.kind === 'unregistered' ? null : input.gstin,
		pan: input.gstin ? panOfGstin(input.gstin) : input.pan,
		stateCode: input.gstin ? input.gstin.slice(0, 2) : input.stateCode,
	};
}

/**
 * The supplier side of a party, built the same way for the Suppliers form and the Businesses form (they write one
 * record): its GST standing (`partyGst`), its terms, and the tax type, worked out from the kind and the two States,
 * never typed.
 *
 * Copied value: `taxType` is a copy of (kind, the party's State, `homeState`), written again at every save of the
 * party. It is a preview only: a bill whose receiving location has a GST registration works the tax type out again
 * from that registration's State.
 */
export function supplierSide(input: SupplierSideInput, homeState: string): SupplierSide {
	const gst = partyGst(input);
	return {
		...gst,
		paymentTermsDays: input.paymentTermsDays,
		usesItemCodes: input.usesItemCodes,
		taxType: purchaseTaxType(gst.kind, gst.stateCode, homeState),
	};
}

/** The fields a party needs before the purchases module can bill it, in the order the forms ask for them. */
const SUPPLIER_SIDE_FIELDS = ['kind', 'paymentTermsDays', 'usesItemCodes', 'taxType'] as const;

/**
 * Which supplier-side fields a stored party lacks (none: it is complete). A party saved before the Businesses form
 * kept them has no kind and no terms; nothing is assumed for it, so it is refused in words until someone saves them.
 */
export function supplierSideMissing(row: Readonly<Record<string, unknown>>): string[] {
	return SUPPLIER_SIDE_FIELDS.filter((field) => row[field] === undefined || row[field] === null);
}
