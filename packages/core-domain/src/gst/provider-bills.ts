import type { ExpenseBill, FeeInvoice, PaymentVoucher, PettyExpense } from '@saha-textile/contracts';

import type { Rule37Bill } from './credit-moves';
import { anyHead, eachHead, nilHeads } from './credit-moves';
import type { BooksBill, TaxHeads } from './gstr2b-rules';
import { creditFromDay, expenseBill, expenseUnpaid } from './supplier-bills';

/**
 * The supplier's documents that are no purchase entry and no expense bill of their own, read as bills GSTR-2B may list
 * (review R2-02, R4-14): a provider's monthly invoice for the charges it keeps or debits, and a bill paid from petty
 * cash. Pure; amounts are paise.
 */

const paise = (inr: number): number => Math.round(inr * 100);

/** The input tax a fee invoice booked itself: every charge kept from payouts or debited, none still to be paid. */
export function feeInvoiceOwnTax(invoice: Pick<FeeInvoice, 'lines' | 'interState'>): TaxHeads {
	const gst = invoice.lines
		.filter((line) => line.how !== 'toBePaid')
		.reduce((sum, line) => sum + paise(line.gstINR), 0);
	if (invoice.interState) return { ...nilHeads(), igst: gst };
	const sgst = Math.floor(gst / 2);
	return { igst: 0, cgst: gst - sgst, sgst };
}

/**
 * A provider's matched fee invoice as the one bill its supplier reports. Its charges still to be paid stand in an expense
 * bill of the same number (`owed`): the two are one document, so that bill is never looked for beside it. Null before
 * it is matched, with no GSTIN on it, or with no tax.
 */
export function feeInvoiceBill(invoice: FeeInvoice, owed: ExpenseBill | null): BooksBill | null {
	if (invoice.status !== 'matched' || !invoice.supplierGstin) return null;
	const own = feeInvoiceOwnTax(invoice);
	const bill = owed?.status === 'posted' ? expenseBill(owed) : null;
	const tax = eachHead((head) => own[head] + (bill?.[head] ?? 0));
	if (!anyHead(tax) && !bill?.blocked) return null;
	return {
		entryId: invoice.id,
		entryNumber: bill?.entryNumber ?? '',
		supplierGstin: invoice.supplierGstin.toUpperCase(),
		supplierName: invoice.supplierName,
		billNumber: invoice.number,
		billDate: invoice.date,
		creditFrom: invoice.date,
		taxable:
			invoice.lines
				.filter((line) => line.how !== 'toBePaid')
				.reduce((sum, line) => sum + paise(line.taxableINR), 0) + (bill?.taxable ?? 0),
		...tax,
		...(bill?.blocked ? { blocked: bill.blocked } : {}),
	};
}

/**
 * Rule 37's view of a fee invoice with charges still to be paid: what was kept or debited is paid on the invoice's day,
 * the rest as its expense bill is.
 */
export function feeInvoiceUnpaid(
	invoice: FeeInvoice,
	owed: ExpenseBill,
	vouchers: readonly PaymentVoucher[],
	dueOn: string,
): Rule37Bill {
	const settled = invoice.lines
		.filter((line) => line.how !== 'toBePaid')
		.reduce((sum, line) => sum + paise(line.taxableINR) + paise(line.gstINR), 0);
	const rest = expenseUnpaid(owed, vouchers, dueOn);
	return {
		...rest,
		entryId: invoice.id,
		totalPaise: rest.totalPaise + settled,
		payments: [{ paidOn: invoice.date, paise: settled }, ...rest.payments],
	};
}

/**
 * A bill paid from petty cash that names our GSTIN: its tax went to the input tax ledgers, or stayed in the expense as
 * never credit (s.17(5)). Null for one with no GST bill, or whose bill doesn't name us: its supplier reports it to nobody.
 * One paid before the question was asked claimed it. What it bought was received when it was paid for.
 */
export function pettyBill(expense: Pick<PettyExpense, 'id' | 'number' | 'date' | 'gst'>): BooksBill | null {
	const gst = expense.gst;
	const blocked = gst?.credit === 'blocked';
	if (!gst || (blocked && !gst.showsOurGstin)) return null;
	const tax = { igst: gst.igstPaise, cgst: gst.cgstPaise, sgst: gst.sgstPaise };
	if (!anyHead(tax)) return null;
	return {
		entryId: expense.id,
		entryNumber: expense.number,
		supplierGstin: gst.supplierGstin.toUpperCase(),
		supplierName: gst.supplierName,
		billNumber: gst.billNumber,
		billDate: gst.billDate,
		creditFrom: creditFromDay(gst.billDate, expense.date),
		taxable: gst.taxablePaise,
		...(blocked ? { ...nilHeads(), blocked: tax } : tax),
	};
}
