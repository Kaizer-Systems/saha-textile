import type { InvoiceAddress, Order, ShippingSettings } from '@saha-textile/contracts';

import { gstStateCodeOf, OUTSIDE_INDIA_STATE } from '../company/gst-identity';
import { countryAbroad } from '../shipping/abroad';
import { exportOn, isExport } from '../shipping/export';
import { decideInvoiceAddress, type InvoiceAddressLike } from '../shipping/invoice-address';

/**
 * The two addresses of an order's tax invoice, by one rule for everything that names them: the invoice as it is made,
 * its print, and its e-invoice and e-way bill. Pure. Each address comes back whole, so a street, a PIN and a State of two
 * different addresses never stand together.
 */

type AddressSettings = Pick<ShippingSettings, 'abroadPolicy' | 'homeCountry'>;
type OrderParties = Pick<Order, 'addresses' | 'buyer'>;
/** An address as an order holds it; one saved long ago may lack any part but its name. */
type HeldAddress = Pick<InvoiceAddressLike, 'fullName'> & Partial<InvoiceAddressLike>;

export type BilledAddress =
	| {
			status: 'found';
			address: InvoiceAddress;
			/** Decision 7: goods going abroad while export is on; their invoice goes out as an export. */
			exporting: boolean;
	  }
	/** An order saved before addresses were kept. */
	| { status: 'none' }
	/** No address in India to make the invoice out to, or goods going abroad while nothing is sent there. */
	| { status: 'refused'; problem: 'invoice_address_needed' | 'delivery_abroad' };

const kept = (held: HeldAddress, stateCode: string | null): InvoiceAddress => ({
	name: held.fullName,
	line1: held.line1 ?? '',
	line2: held.line2 || null,
	city: held.city ?? '',
	postalCode: held.postalCode ?? '',
	stateCode,
});
const stateOf = (held: HeldAddress): string | null => held.gstStateCode ?? gstStateCodeOf(held.state);

/**
 * The address an order's invoice is made out to and its GST State, by the same rule as checkout and the order page
 * (decideInvoiceAddress). A buyer without a GST number whose own parcel goes to another State is billed at the delivery
 * address. Else, under export off: the billing address in India, else the delivery address in India, else the Indian
 * address staff added or the one given at checkout; none of those refuses the invoice. Place of supply 96 is only for
 * standard export, for goods going abroad (decision 7); goods staying at home under it are billed as any sale.
 */
export function billedAddressOf(order: OrderParties, settings: AddressSettings): BilledAddress {
	const addresses = order.addresses;
	if (!addresses?.delivery) return { status: 'none' };
	// "Same as delivery" orders saved before billing was kept on its own.
	const billing = addresses.billing ?? addresses.delivery;
	// An address saved before the country was kept is in the home country.
	const withCountry = <T extends { country?: string; countryCode?: string | null }>(a: T) => ({
		...a,
		country: countryAbroad(a, settings.homeCountry) ?? settings.homeCountry,
	});
	const exporting = isExport(settings.abroadPolicy, settings.homeCountry, withCountry(addresses.delivery).country);
	const decision = decideInvoiceAddress({
		policy: exportOn(settings.abroadPolicy) && !exporting ? 'indiaOnly' : settings.abroadPolicy,
		homeCountry: settings.homeCountry,
		buyerGstin: order.buyer?.gstin ?? null,
		billing: withCountry(billing),
		delivery: withCountry(addresses.delivery),
		givenAtCheckout: addresses.addressInIndia ?? null,
		addedByStaff: addresses.invoice?.source === 'staff' ? addresses.invoice.address : null,
	});
	if (decision.status === 'needed') return { status: 'refused', problem: 'invoice_address_needed' };
	if (decision.status === 'notAllowed') {
		if (decision.reason === 'deliveryAbroadRefused') return { status: 'refused', problem: 'delivery_abroad' };
		// Only standard export with the goods going abroad comes here (goods at home were decided as India only).
		return { status: 'found', address: kept(addresses.delivery, OUTSIDE_INDIA_STATE), exporting: true };
	}
	return { status: 'found', address: kept(decision.address, stateOf(decision.address)), exporting: false };
}

const plain = (text: string | null): string => (text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const samePlace = (a: InvoiceAddress, b: InvoiceAddress): boolean =>
	(['line1', 'line2', 'city', 'postalCode'] as const).every((part) => plain(a[part]) === plain(b[part]));

/**
 * Where the parcel goes, when that is another address in India than the one billed; null for the same place (whoever is
 * named there) and for a parcel abroad, whose "Shipped to" stays an open question for the CA (B3.2).
 */
export function shippedAddressOf(
	order: Pick<Order, 'addresses'>,
	billed: InvoiceAddress,
	homeCountry: string,
): InvoiceAddress | null {
	const delivery = order.addresses?.delivery;
	if (!delivery || countryAbroad(delivery, homeCountry)) return null;
	const address = kept(delivery, stateOf(delivery));
	return samePlace(address, billed) ? null : address;
}

/** An address as the papers print it on one line. */
export const invoiceAddressText = (address: InvoiceAddress): string =>
	[address.line1, address.line2, address.city, address.postalCode].filter(Boolean).join(', ');
