import type { InvoiceAddress, Order, ShippingSettings, TaxInvoice } from '@saha-textile/contracts';

import { OUTSIDE_INDIA_STATE } from '../company/gst-identity';
import type { EDocLine, EDocParty, EDocSale, GovSupplyType } from '../edocs/edoc-rules';
import { billedAddressOf, shippedAddressOf } from './invoice-addresses';
import { documentQuantity } from './tax-invoice-rules';

const paise = (inr: number): number => Math.round(inr * 100);
const rupees = (p: number): number => p / 100;

/** One address as the government's system takes it, whole; a PIN typed with a space is the same PIN. */
const partyAt = (
	address: InvoiceAddress,
	who: Pick<EDocParty, 'gstin' | 'legalName' | 'phone' | 'email'>,
): EDocParty => ({
	...who,
	line1: address.line1,
	line2: address.line2,
	city: address.city,
	pin: address.postalCode.replace(/\s+/g, ''),
	stateCode: address.stateCode ?? '',
});

/**
 * The address an invoice is made out to. The invoice keeps it; for one made before it did, the order still tells it by
 * the rule the invoice was made with, and it is believed only when its State is the invoice's place of supply. Null when
 * it isn't: which address the invoice was made out to is then not known, and never guessed.
 */
function billedToOf(
	invoice: Pick<TaxInvoice, 'billedTo' | 'placeOfSupply'>,
	order: Pick<Order, 'addresses' | 'buyer'>,
	settings: Pick<ShippingSettings, 'abroadPolicy' | 'homeCountry'>,
): InvoiceAddress | null {
	if (invoice.billedTo) return invoice.billedTo;
	const billed = billedAddressOf(order, settings);
	return billed.status === 'found' && billed.address.stateCode === invoice.placeOfSupply ? billed.address : null;
}

/**
 * The buyer of an order's invoice as its e-invoice and e-way bill name them: the invoice's buyer at the address it is
 * made out to, whole, and the parcel's address as "Ship to" when it goes to another one in India. Street, place, PIN and
 * State of a block always come from one address. A parcel abroad has no "Ship to": what it says waits for the CA (B3.2).
 * Whoever receives the parcel is sent as unregistered ("URP"), because an order asks for no GST number of theirs. Null
 * when the billed address isn't known (`billedToOf`).
 */
export function eDocBuyerOf(
	invoice: Pick<TaxInvoice, 'buyer' | 'billedTo' | 'shippedTo' | 'placeOfSupply'>,
	order: Pick<Order, 'addresses' | 'buyer'>,
	settings: Pick<ShippingSettings, 'abroadPolicy' | 'homeCountry'>,
): { buyer: EDocParty; shipTo: EDocParty | null } | null {
	const billed = billedToOf(invoice, order, settings);
	if (!billed) return null;
	// An invoice that keeps its addresses names the parcel's own one beside the billed one, or none on purpose.
	const shipped = invoice.billedTo ? invoice.shippedTo : shippedAddressOf(order, billed, settings.homeCountry);
	return {
		buyer: partyAt(billed, {
			gstin: invoice.buyer.gstin,
			legalName: invoice.buyer.name,
			phone: order.buyer?.mobile?.number ?? null,
			email: order.buyer?.email ?? null,
		}),
		shipTo: shipped ? partyAt(shipped, { gstin: null, legalName: shipped.name }) : null,
	};
}

/** The services code for delivery charged on an invoice (courier services, SAC 996812). */
export const DELIVERY_SAC = '996812';

/**
 * A tax invoice as the government's e-invoice sees it (accounts brief D1 + addendum 2): the same lines, numbers and
 * totals, so the IRN is for exactly the invoice we printed. Prices on our invoices include GST, so each line sends
 * its taxable value as the unit price times quantity. Delivery, when the invoice charges it, is one service line at
 * the tax the invoice put on it (the difference between the invoice's totals and its goods lines).
 */
export function saleFromTaxInvoice(
	invoice: TaxInvoice,
	parties: { seller: EDocParty; buyer: EDocParty; shipTo?: EDocParty | null; dispatchFrom?: EDocParty | null },
): EDocSale {
	const lines: EDocLine[] = invoice.lines.map((line) => ({
		description: line.title.slice(0, 300),
		hsn: line.hsn,
		isService: false,
		qty: documentQuantity(line),
		unit: line.unit === 'MTR' ? 'm' : 'pc',
		unitPriceINR: line.quantity > 0 ? rupees(Math.round(paise(line.taxableINR) / documentQuantity(line))) : 0,
		grossINR: line.taxableINR,
		discountINR: 0,
		taxableINR: line.taxableINR,
		gstRatePercent: line.ratePercent,
		igstINR: line.igstINR,
		cgstINR: line.cgstINR,
		sgstINR: line.sgstINR,
		cessINR: 0,
		totalINR: line.totalINR,
	}));
	if (invoice.shippingINR > 0) {
		const sum = (pick: (l: EDocLine) => number) => lines.reduce((s, l) => s + paise(pick(l)), 0);
		const taxable = paise(invoice.taxableINR) - sum((l) => l.taxableINR);
		const cgst = paise(invoice.cgstINR) - sum((l) => l.cgstINR);
		const sgst = paise(invoice.sgstINR) - sum((l) => l.sgstINR);
		const igst = paise(invoice.igstINR) - sum((l) => l.igstINR);
		const rate = Math.max(0, ...invoice.lines.map((l) => l.ratePercent));
		lines.push({
			description: 'Delivery charges',
			hsn: DELIVERY_SAC,
			isService: true,
			qty: 1,
			unit: 'pc',
			unitPriceINR: rupees(taxable),
			grossINR: rupees(taxable),
			discountINR: 0,
			taxableINR: rupees(taxable),
			gstRatePercent: rate,
			igstINR: rupees(igst),
			cgstINR: rupees(cgst),
			sgstINR: rupees(sgst),
			cessINR: 0,
			totalINR: rupees(taxable + cgst + sgst + igst),
		});
	}
	/** An export with IGST charged (no LUT) is EXPWP; one under a LUT or bond, without IGST, is EXPWOP. */
	const supplyType: GovSupplyType =
		invoice.placeOfSupply === OUTSIDE_INDIA_STATE
			? Math.round(invoice.igstINR * 100) > 0
				? 'EXPWP'
				: 'EXPWOP'
			: 'B2B';
	return {
		documentType: 'taxInvoice',
		number: invoice.number,
		date: invoice.date,
		seller: parties.seller,
		buyer: parties.buyer,
		placeOfSupply: invoice.placeOfSupply,
		shipTo: parties.shipTo ?? null,
		dispatchFrom: parties.dispatchFrom ?? null,
		supplyType,
		reverseCharge: false,
		lines,
		totals: {
			taxableINR: invoice.taxableINR,
			cgstINR: invoice.cgstINR,
			sgstINR: invoice.sgstINR,
			igstINR: invoice.igstINR,
			cessINR: 0,
			discountINR: 0,
			otherINR: 0,
			roundOffINR: invoice.roundOffINR,
			totalINR: invoice.totalINR,
		},
	};
}
