import {
	TaxInvoice,
	type BranchInvoice,
	type StockTransfer,
	type TaxRuleEntry,
	type TransferLine,
} from '@saha-textile/contracts';
import { branchInvoice, gstinsInOneState } from '@saha-textile/core-domain';

/** Who a branch invoice is between: the sending location as the seller under its GSTIN, the receiving one as the buyer. */
export interface BranchParties {
	sellerName: string;
	gstRegistrationId: string;
	fromLocationId: string;
	fromAddress: string;
	toName: string;
	toAddress: string;
}

/**
 * A transfer's branch invoice as a tax invoice (accounts brief N8; REQUEST-37), for its print and for the sending
 * GSTIN's GSTR-1, where it is a B2B supply to the receiving GSTIN. Between two States it carries IGST; between two
 * GSTINs of one State, CGST and SGST. Its lines are worked out again from the transfer's lines at cost (each has its
 * value once dispatched) at the rates RS-HSN-RATES (`rates`, as installed) gives on the invoice's date, the totals taken
 * as issued.
 */
export function branchTaxInvoice(
	transfer: StockTransfer,
	invoice: BranchInvoice,
	parties: BranchParties,
	rates: readonly TaxRuleEntry[],
): TaxInvoice {
	const intraState = gstinsInOneState(invoice.fromGstin, invoice.toGstin);
	const built = branchInvoice(
		transfer.lines.map((l) => ({ sku: l.sku, hsn: l.hsn, quantity: l.quantity, valueINR: l.valueINR as number })),
		intraState,
		invoice.date,
		rates,
	);
	const toState = invoice.toGstin.slice(0, 2);
	return TaxInvoice.parse({
		id: transfer.id,
		number: invoice.number,
		date: invoice.date,
		gstRegistrationId: parties.gstRegistrationId,
		gstin: invoice.fromGstin,
		locationId: parties.fromLocationId,
		orderId: transfer.id,
		orderNumber: transfer.number,
		seller: {
			name: parties.sellerName,
			gstin: invoice.fromGstin,
			address: parties.fromAddress,
			stateCode: invoice.fromGstin.slice(0, 2),
		},
		buyer: { name: parties.toName, gstin: invoice.toGstin, address: parties.toAddress, stateCode: toState },
		placeOfSupply: toState,
		interState: !intraState,
		// Every line had its HSN and rate when it left (dispatch refuses otherwise), so they pair one to one.
		lines: built.lines.map((line, at) => ({
			lineId: (transfer.lines[at] as TransferLine).lineId,
			sku: line.sku,
			title: (transfer.lines[at] as TransferLine).title,
			hsn: line.hsn as string,
			quantity: line.quantity,
			unitPriceINR: line.valueINR / line.quantity,
			ratePercent: line.ratePercent,
			taxableINR: line.valueINR,
			igstINR: line.igstINR,
			cgstINR: line.cgstINR,
			sgstINR: line.sgstINR,
			totalINR: Math.round((line.valueINR + line.igstINR + line.cgstINR + line.sgstINR) * 100) / 100,
		})),
		taxableINR: invoice.taxableINR,
		cgstINR: invoice.cgstINR,
		sgstINR: invoice.sgstINR,
		igstINR: invoice.igstINR,
		roundOffINR: 0,
		totalINR: invoice.totalINR,
		createdAt: transfer.updatedAt,
	});
}
