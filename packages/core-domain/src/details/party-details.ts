import type {
	Business,
	Order,
	OrderAddress,
	OrderAddresses,
	PartyDetails,
	Supplier,
	SupplierOnPaper,
} from '@saha-textile/contracts';

import { gstStateName } from '../company/gst-identity';
import { type DetailFields, type DetailMoment, detailOn, detailsDiffer } from './dated-details';

/** What papers print of a business or a supplier. */
export type PartyFields = DetailFields<PartyDetails>;
/** The same with what a purchase paper prints beside it, as the record holds it. */
export type PartyOnRecord = PartyFields & Pick<SupplierOnPaper, 'stateName' | 'phone' | 'email'>;

/** The contact a business's messages go to. */
export const accountsContact = ({ contacts }: Pick<Business, 'contacts'>) =>
	contacts.find((contact) => contact.isAccounts) ?? contacts[0] ?? null;

/** A business as its papers print it. */
export function businessOnRecord(business: Business): PartyOnRecord {
	const contact = accountsContact(business);
	return {
		legalName: business.legalName,
		gstin: business.gstin,
		pan: business.pan,
		stateCode: business.stateCode,
		address: business.registeredAddress,
		stateName: business.stateName,
		phone: contact?.mobile ? `+${contact.mobile.countryCallingCode} ${contact.mobile.number}` : null,
		email: contact?.email ?? null,
	};
}

/** A supplier as its papers print it; the tax type is on none of them. */
export const supplierOnRecord = (supplier: Omit<Supplier, 'taxType'>): PartyOnRecord => ({
	legalName: supplier.legalName,
	gstin: supplier.gstin,
	pan: supplier.pan,
	stateCode: supplier.stateCode,
	address: supplier.address,
	stateName: supplier.stateName,
	phone: supplier.phone,
	email: supplier.email,
});

/** Only the fields a change is asked for. */
export const partyFields = ({ legalName, gstin, pan, stateCode, address }: PartyFields): PartyFields => ({
	legalName,
	gstin,
	pan,
	stateCode,
	address,
});

/** A business with the details of a day, for a paper that reads them from the record: a receipt on its account. */
export function businessOn(business: Business, when: DetailMoment): Business {
	const row = detailOn(business.details ?? [], when);
	if (!row) return business;
	const { legalName, gstin, pan, stateCode, address } = row;
	return { ...business, legalName, gstin, pan, stateCode, registeredAddress: address };
}

const plain = (text: string | null | undefined): string => (text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const movesAway = (was: PartyFields, is: PartyFields): boolean =>
	detailsDiffer(was.address, is.address) || was.stateCode !== is.stateCode;
const isAt = (held: OrderAddress, { address }: PartyFields): boolean =>
	!held.line2 &&
	plain(held.line1) === plain(address.line) &&
	plain(held.city) === plain(address.city) &&
	plain(held.postalCode) === plain(address.pin);

/** An address of the order written to the business by its old name, to its new one; a person's name there stays. */
const renamed = (held: OrderAddress, was: PartyFields, is: PartyFields): OrderAddress =>
	was.legalName !== is.legalName && plain(held.fullName) === plain(was.legalName)
		? { ...held, fullName: is.legalName }
		: held;

/** An address of the order at the business's old registered address, as its new one; any other address stays. */
function movedTo(held: OrderAddress, was: PartyFields, is: PartyFields): OrderAddress {
	if (!isAt(held, was) || !movesAway(was, is)) return held;
	const { landmark: _landmark, subdivisionCode: _subdivision, savedAddressId: _saved, ...rest } = held;
	return {
		...rest,
		savedAddressId: null,
		line1: is.address.line,
		city: is.address.city,
		postalCode: is.address.pin,
		state: gstStateName(is.stateCode) ?? held.state,
		gstStateCode: is.stateCode,
	};
}

/**
 * An open order with its business's new name and GSTIN, and with its new address where the order was billed to the old
 * registered one. The invoice made from it prints these and works out the tax from that address; what the buyer pays
 * stays, since prices include the tax. What the order said until then stays beside it, for a receipt made before.
 */
export function orderForBuyer(order: Order, was: PartyFields, is: PartyFields, at: string): Order {
	const { buyer, addresses } = order;
	if (!buyer) return order;
	const before = { until: at, name: buyer.name, gstin: buyer.gstin, billing: addresses?.billing ?? null };
	return {
		...order,
		buyer: { ...buyer, name: is.legalName, gstin: is.gstin },
		buyerBefore: [...(order.buyerBefore ?? []), before],
		...(addresses ? { addresses: addressesFor(addresses, was, is) } : {}),
	};
}

/** The goods still go where they were to go: only what is billed follows the registered address. */
function addressesFor(addresses: OrderAddresses, was: PartyFields, is: PartyFields): OrderAddresses {
	const { billing, delivery, invoice } = addresses;
	const billed = (held: OrderAddress) => renamed(movedTo(held, was, is), was, is);
	return {
		...addresses,
		// An order saved before the billing address was kept on its own has none.
		...(billing ? { billing: billed(billing) } : {}),
		delivery: renamed(delivery, was, is),
		billingSameAsDelivery:
			addresses.billingSameAsDelivery && !(billing && isAt(billing, was) && movesAway(was, is)),
		...(invoice?.address ? { invoice: { ...invoice, address: billed(invoice.address) } } : {}),
	};
}

/** An order with the buyer it had at a moment, for a paper made then: the receipt of a payment. */
export function orderAt(order: Order, moment: string): Order {
	const then = (order.buyerBefore ?? []).find(({ until }) => moment < until);
	if (!then || !order.buyer) return order;
	const { name, gstin, billing } = then;
	return {
		...order,
		buyer: { ...order.buyer, name, gstin },
		...(billing && order.addresses ? { addresses: { ...order.addresses, billing } } : {}),
	};
}
