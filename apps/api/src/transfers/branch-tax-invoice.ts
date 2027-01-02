import {
	TaxInvoice,
	type BranchInvoice,
	type BranchInvoiceLineTax,
	type StockTransfer,
	type TaxRuleEntry,
} from '@saha-textile/contracts';
import { branchInvoice, gstinsInOneState, roundMoney } from '@saha-textile/core-domain';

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
 * GSTINs of one State, CGST and SGST. Its totals and each line's rate and tax are the ones kept when the goods left, so a
 * rate list corrected since changes neither the paper nor the return. An invoice from before its lines were kept has them
 * worked out again from the transfer's lines at cost, at the rates RS-HSN-RATES (`rates`, as installed) gives on its date.
 */
export function branchTaxInvoice(
	transfer: StockTransfer,
	invoice: BranchInvoice,
	parties: BranchParties,
	rates: readonly TaxRuleEntry[],
): TaxInvoice {
	const intraState = gstinsInOneState(invoice.fromGstin, invoice.toGstin);
	// Each line has its HSN and its value since it left (dispatch refuses otherwise).
	const sent = transfer.lines.map((line) => ({ ...line, valueINR: line.valueINR as number }));
	const kept = invoice.lines && new Map(invoice.lines.map((line) => [line.lineId, line]));
	const taxed = kept
		? sent.map((line) => ({ ...line, ...(kept.get(line.lineId) as BranchInvoiceLineTax) }))
		: branchInvoice(sent, intraState, invoice.date, rates).lines;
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
		lines: taxed.map((line) => ({
			lineId: line.lineId,
			sku: line.sku,
			title: line.title,
			hsn: line.hsn as string,
			quantity: line.quantity,
			unitPriceINR: line.valueINR / line.quantity,
			ratePercent: line.ratePercent,
			taxableINR: line.valueINR,
			igstINR: line.igstINR,
			cgstINR: line.cgstINR,
			sgstINR: line.sgstINR,
			totalINR: roundMoney(line.valueINR + line.igstINR + line.cgstINR + line.sgstINR),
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
