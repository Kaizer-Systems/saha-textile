import type { Location, StockTransfer, TaxRuleEntry } from '@saha-textile/contracts';
import { formatQuantity, formatRupees, transferLeftOn } from '@saha-textile/core-domain';

import type { DocumentData } from '../documents/document-data';

import { taxInvoiceData } from '../documents/tax-invoice-print';
import { branchTaxInvoice } from './branch-tax-invoice';

const addressOf = (location: Location) => [location.address, location.city, location.pin].filter(Boolean).join(', ');

/**
 * A transfer's print (accounts brief N7, N8). Within one GSTIN the pieces travel on a delivery challan (Rule 55): not a
 * sale. To another GSTIN they travel on a tax invoice at cost (IGST, or CGST and SGST within one State), the receiving
 * location as the buyer. Only a transfer that has left is printed, so its numbers and values are there. `rates`:
 * RS-HSN-RATES as installed, for an invoice from before each line's rate and tax were kept with it.
 */
export function transferDocument(
	transfer: StockTransfer,
	seller: { name: string; lines: string[] },
	from: Location,
	to: Location,
	rates: readonly TaxRuleEntry[],
): DocumentData {
	const invoice = transfer.branchInvoice;
	if (invoice) {
		const taxInvoice = branchTaxInvoice(
			transfer,
			invoice,
			{
				sellerName: seller.name,
				// A branch invoice exists only when both locations have their own GST registration.
				gstRegistrationId: from.gstRegistrationId as string,
				fromLocationId: from.id,
				fromAddress: addressOf(from),
				toName: `${to.name} (our branch)`,
				toAddress: addressOf(to),
			},
			rates,
		);
		return taxInvoiceData(taxInvoice, seller, 'original', null);
	}
	// Rule 55: the paper that travelled is dated the day the goods left, and so is every reprint.
	const leftOn = transferLeftOn(transfer);
	return {
		doc: 'deliveryChallan',
		title: 'Delivery challan',
		number: transfer.challanNumber as string,
		date: leftOn,
		seller,
		values: {
			challanNo: transfer.challanNumber as string,
			date: leftOn,
			purpose: `Stock transfer ${transfer.number} from ${from.name} to our own ${to.name}; not a sale`,
			// Nothing leaves without its seal number (N5).
			transport: [transfer.vehicle, `seal ${transfer.sealNumber}`].filter(Boolean).join(', '),
			...(transfer.ewayBillNumber ? { ewayBill: transfer.ewayBillNumber } : {}),
		},
		parties: { consignee: { heading: 'Consignee', lines: [to.name, addressOf(to)].filter(Boolean) } },
		rows: transfer.lines.map((line, at) => ({
			kind: 'line' as const,
			depth: 0 as const,
			cells: {
				index: String(at + 1),
				item: line.title,
				hsn: line.hsn ?? '',
				qty: formatQuantity(line.quantity, line.soldBy),
				value: formatRupees(line.valueINR as number),
			},
			sku: line.sku,
		})),
		totals: { totals: [{ label: 'Value of goods (at cost)', value: formatRupees(transfer.valueINR) }] },
		signatures: {},
	};
}
