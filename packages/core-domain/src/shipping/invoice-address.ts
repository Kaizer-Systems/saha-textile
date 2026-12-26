import type { AbroadOrderPolicy } from '@saha-textile/contracts';

import { gstStateCodeOf } from '../company/gst-identity';

/**
 * Which address the GST invoice is made out to, by the named "orders sent abroad" path
 * (owner, 2026-11-19). Saha Textile runs `exportOffIndianInvoice`; nothing here is specific to
 * one business, only to the path chosen in settings.
 */

export interface InvoiceAddressLike {
	fullName: string;
	line1: string;
	line2?: string | null;
	city: string;
	state?: string | null;
	postalCode: string;
	/** ISO 3166-1 alpha-2. The "Address in India" step has no country field; it is the home country. */
	country: string;
	/** The State's GST code as the address check gave it; read from the State's name when it wasn't kept. */
	gstStateCode?: string | null;
}

export type InvoiceAddressSource = 'billing' | 'delivery' | 'givenAtCheckout' | 'addedByStaff';

export interface InvoiceAddressInput {
	policy: AbroadOrderPolicy;
	homeCountry: string;
	/** The buyer's GST number, when they gave one: a registered buyer has a rule of its own (CA B1.4, still open). */
	buyerGstin: string | null;
	billing: InvoiceAddressLike;
	delivery: InvoiceAddressLike;
	/** The optional "Address in India" from checkout, as typed (may be partial). */
	givenAtCheckout: Partial<InvoiceAddressLike> | null;
	/** Added by staff on the order after contacting the shopper. Wins over the checkout one. */
	addedByStaff: Partial<InvoiceAddressLike> | null;
}

export type InvoiceAddressDecision =
	| { status: 'ready'; source: InvoiceAddressSource; address: InvoiceAddressLike }
	/** Staff-only "Invoice address needed": the order can't be marked Packed until it is ready. */
	| { status: 'needed'; partial: Partial<InvoiceAddressLike> | null; missing: InvoiceAddressField[] }
	/** `standardExport` is designed but not built; `indiaOnly` never accepts a delivery abroad. */
	| { status: 'notAllowed'; reason: 'standardExportNotBuilt' | 'deliveryAbroadRefused' };

export type InvoiceAddressField = 'fullName' | 'line1' | 'city' | 'state' | 'postalCode';

const same = (a: string, b: string): boolean => a.trim().toUpperCase() === b.trim().toUpperCase();
const filled = (value: string | null | undefined): boolean => typeof value === 'string' && value.trim().length > 0;

/** What an address in the home country still lacks: name, street, city, state, and a 6-digit PIN code. */
export function missingInvoiceFields(address: Partial<InvoiceAddressLike> | null): InvoiceAddressField[] {
	const missing: InvoiceAddressField[] = [];
	if (!filled(address?.fullName)) missing.push('fullName');
	if (!filled(address?.line1)) missing.push('line1');
	if (!filled(address?.city)) missing.push('city');
	if (!filled(address?.state)) missing.push('state');
	if (!/^\d{6}$/.test((address?.postalCode ?? '').replace(/\s+/g, ''))) missing.push('postalCode');
	return missing;
}

export function isCompleteIndianAddress(address: Partial<InvoiceAddressLike> | null): boolean {
	return missingInvoiceFields(address).length === 0;
}

// Only ever called for a complete address (isCompleteIndianAddress), so every field read here is filled.
const asHome = (address: Partial<InvoiceAddressLike>, homeCountry: string): InvoiceAddressLike => ({
	fullName: (address.fullName as string).trim(),
	line1: (address.line1 as string).trim(),
	line2: address.line2 ?? null,
	city: (address.city as string).trim(),
	state: address.state as string,
	postalCode: (address.postalCode as string).replace(/\s+/g, ''),
	country: homeCountry,
});

const stateOf = (address: InvoiceAddressLike): string | null => address.gstStateCode ?? gstStateCodeOf(address.state);
const oneName = (name: string): string => name.trim().replace(/\s+/g, ' ');

/**
 * IGST Act s.10(1)(ca) as CBIC Circular 209/3/2024-GST reads it (CA B1.1, verified by the developer, 26 Dec 2026): a
 * buyer without a GST number whose goods go to another State than their billing address is taxed where the goods go, and
 * the supplier may record the delivery address as the buyer's. So the invoice is made out to it, and its State is the
 * place of supply.
 *
 * Two cases keep the billing address until the CA answers them: a buyer with a GST number (B1.4), and a parcel to
 * somebody else, which may be a gift (B1.3, s.10(1)(b)). An order says nothing about gifts, so another name on the
 * delivery address is how one is told.
 */
function taxedWhereDelivered({ buyerGstin, billing, delivery }: InvoiceAddressInput): boolean {
	if (buyerGstin || !same(oneName(billing.fullName), oneName(delivery.fullName))) return false;
	const deliveryState = stateOf(delivery);
	return deliveryState !== null && deliveryState !== stateOf(billing);
}

export function decideInvoiceAddress(input: InvoiceAddressInput): InvoiceAddressDecision {
	const { policy, homeCountry, billing, delivery } = input;
	const deliveryHome = same(delivery.country, homeCountry);

	if (policy === 'standardExport') return { status: 'notAllowed', reason: 'standardExportNotBuilt' };
	if (deliveryHome && taxedWhereDelivered(input)) return { status: 'ready', source: 'delivery', address: delivery };
	if (policy === 'indiaOnly') {
		return deliveryHome
			? { status: 'ready', source: 'billing', address: billing }
			: { status: 'notAllowed', reason: 'deliveryAbroadRefused' };
	}

	// exportOffIndianInvoice: every order is invoiced to an address in the home country.
	if (same(billing.country, homeCountry)) return { status: 'ready', source: 'billing', address: billing };
	if (deliveryHome) return { status: 'ready', source: 'delivery', address: delivery };
	if (input.addedByStaff && isCompleteIndianAddress(input.addedByStaff)) {
		return { status: 'ready', source: 'addedByStaff', address: asHome(input.addedByStaff, homeCountry) };
	}
	if (input.givenAtCheckout && isCompleteIndianAddress(input.givenAtCheckout)) {
		return { status: 'ready', source: 'givenAtCheckout', address: asHome(input.givenAtCheckout, homeCountry) };
	}
	const partial = input.addedByStaff ?? input.givenAtCheckout;
	return { status: 'needed', partial, missing: missingInvoiceFields(partial) };
}

/**
 * Whether checkout shows the optional "Address in India" step: only when no address there exists yet,
 * and the shop's "Ask for an address in the home country" switch is on (brief io01, on by default).
 */
export function asksForAddressInHomeCountry(
	policy: AbroadOrderPolicy,
	homeCountry: string,
	billingCountry: string,
	deliveryCountry: string,
	askForHomeAddress = true,
): boolean {
	return (
		askForHomeAddress &&
		policy === 'exportOffIndianInvoice' &&
		!same(billingCountry, homeCountry) &&
		!same(deliveryCountry, homeCountry)
	);
}
