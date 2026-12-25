import type {
	BusinessSetOffShare,
	ExpenseBill,
	LedgerEntry,
	PaymentVoucher,
	PurchaseEntry,
	PurchaseReturn,
	SelfInvoice,
	SupplierPayment,
	SupplierStatementRow,
} from '@saha-textile/contracts';

import { billLeft, voucherSettledINR } from '../ledger/expense-bills';
import { istDay } from './fiscal-year';
import { fromPaise, toPaise } from './money';

/**
 * A supplier's account (s03): what we owe them, bill by bill and in total.
 *
 * The supplier's ledger, as the books keep it (a credit balance is what we owe):
 *   bill posted            +total
 *   payment                −amount     (a reversed payment adds it back)
 *   debit note sent        −total      (goods sent back or never received: we owe less)
 *   settled: credit note    0          (their credit note confirms the debit note)
 *   settled: later bill     0          (taken off another bill, already in the balance)
 *   settled: refund        +amount     (they paid the claim back in money)
 *   settled: written off   +amount     (they refused it; we owe what we deducted)
 *
 * All sums are worked in paise so a statement never drifts by a rupee.
 */

/** What is still to pay on one bill; negative when the supplier owes us on it. */
export function entryOutstanding(entry: Pick<PurchaseEntry, 'totals' | 'paidINR' | 'creditedINR'>): number {
	return fromPaise(toPaise(entry.totals.totalINR) - toPaise(entry.paidINR) - toPaise(entry.creditedINR ?? 0));
}

/** What is still to pay on a self-invoice: its taxable value (the tax on it is ours to pay to the Government). */
export function selfInvoiceLeft(invoice: Pick<SelfInvoice, 'taxableINR' | 'paidINR'>): number {
	return fromPaise(toPaise(invoice.taxableINR) - toPaise(invoice.paidINR));
}

/** One paper a supplier is owed on, whatever its kind. */
export interface PayablePaper {
	kind: 'purchaseEntry' | 'expenseBill' | 'selfInvoice';
	id: string;
	number: string | null;
	supplierId: string;
	supplierName: string;
	/** The supplier's own number; empty on a self-invoice that names none. */
	billNumber: string;
	billDate: string;
	dueOn: string;
	locationId: string | null;
	totalINR: number;
	/** What is still to pay on it; a minus when the supplier owes us on it (a debit note after its payment). */
	leftINR: number;
}

/**
 * Every paper that stands in the Suppliers ledger with what is left on it: posted purchase entries, posted expense
 * bills and issued self-invoices. A self-invoice made for a bill is that bill's tax document: the bill is what is owed.
 * Every screen that says what a supplier is owed reads this list, so all of them say one figure.
 */
export function payablePapers(books: {
	entries: readonly PurchaseEntry[];
	expenseBills: readonly ExpenseBill[];
	selfInvoices: readonly SelfInvoice[];
}): PayablePaper[] {
	return [
		...books.entries
			.filter((entry) => entry.status === 'posted')
			.map((entry) => ({
				kind: 'purchaseEntry' as const,
				id: entry.id,
				number: entry.number,
				supplierId: entry.supplierId,
				supplierName: entry.supplierName,
				billNumber: entry.billNumber,
				billDate: entry.billDate,
				dueOn: entry.dueOn,
				locationId: entry.locationId,
				totalINR: entry.totals.totalINR,
				leftINR: entryOutstanding(entry),
			})),
		...books.expenseBills
			.filter((bill) => bill.status === 'posted')
			.map((bill) => ({
				kind: 'expenseBill' as const,
				id: bill.id,
				number: bill.number,
				supplierId: bill.supplierId,
				supplierName: bill.supplierName,
				billNumber: bill.billNumber,
				billDate: bill.billDate,
				// A bill saved before due days falls due on its own day.
				dueOn: bill.dueOn ?? bill.billDate,
				locationId: bill.locationId,
				totalINR: bill.totalINR,
				leftINR: billLeft(bill),
			})),
		...books.selfInvoices
			.filter((invoice) => invoice.status === 'issued' && !invoice.expenseBillId)
			.map((invoice) => ({
				kind: 'selfInvoice' as const,
				id: invoice.id,
				number: invoice.number,
				supplierId: invoice.supplierId,
				supplierName: invoice.supplierName,
				billNumber: invoice.supplierBillNumber ?? '',
				// An issued self-invoice has its day; it falls due on it.
				billDate: String(invoice.date),
				dueOn: String(invoice.date),
				locationId: invoice.locationId,
				totalINR: invoice.taxableINR,
				leftINR: selfInvoiceLeft(invoice),
			})),
	];
}

/**
 * What a supplier is owed, the balance of their ledger: what is left on every paper, one overpaid counted as a minus,
 * with `accountINR`, the set-offs recorded on their account before set-offs settled bills (a minus).
 */
export function supplierOwedINR(papers: readonly Pick<PayablePaper, 'leftINR'>[], accountINR = 0): number {
	return fromPaise(papers.reduce((sum, paper) => sum + toPaise(paper.leftINR), toPaise(accountINR)));
}

/** Paid once nothing is left to pay; part paid once any money went; else unpaid. */
export function entryPaymentStatus(
	entry: Pick<PurchaseEntry, 'totals' | 'paidINR' | 'creditedINR'>,
): 'unpaid' | 'part_paid' | 'paid' {
	if (entryOutstanding(entry) <= 0.005) return 'paid';
	return entry.paidINR > 0 ? 'part_paid' : 'unpaid';
}

/** Net credit a set of returns gives one entry: sent debit notes less refunds and write-offs. */
export function returnsCredit(returns: readonly PurchaseReturn[]): number {
	let paise = 0;
	for (const doc of returns) {
		// B7-ED5: a cancelled return takes nothing off any more.
		if (doc.status === 'draft' || doc.status === 'cancelled') continue;
		paise += toPaise(doc.totalINR);
		for (const settlement of doc.settlements ?? []) {
			if (settlement.how === 'refund' || settlement.how === 'written_off') paise -= toPaise(settlement.amountINR);
		}
	}
	return fromPaise(paise);
}

/** Money paid on one entry, reversed payments left out. */
export function paymentsTotal(payments: readonly SupplierPayment[]): number {
	return fromPaise(payments.filter((row) => !row.reversedAt).reduce((sum, row) => sum + toPaise(row.amountINR), 0));
}

/**
 * The statement: every bill, debit note, settlement and payment in date order with a running
 * balance. Same-day rows go bills first, then debit notes, then money, so a bill paid the day
 * it arrived never shows a negative balance in between. Self-invoices made for their reverse-charge supplies, and
 * the payment vouchers that paid them, sit on the same statement (accounts brief D). A payment's row is what it settled,
 * the TDS kept back included, so the last balance is what is owed. A set-off against what the same business owes us is
 * one row on each paper it settled, on its day; its undo is another, on the day it was undone. One recorded before
 * set-offs settled bills is a row of the business's own account (`accountRows`).
 */
export function supplierStatement(input: {
	entries: readonly PurchaseEntry[];
	payments: readonly SupplierPayment[];
	returns: readonly PurchaseReturn[];
	selfInvoices?: readonly SelfInvoice[];
	/** Every payment voucher of the supplier's: those for self-invoices and those for expense bills. */
	selfInvoicePayments?: readonly PaymentVoucher[];
	expenseBills?: readonly ExpenseBill[];
	/** The supplier side of the business's account: set-offs recorded before they settled bills, and their undoing. */
	accountRows?: readonly LedgerEntry[];
}): SupplierStatementRow[] {
	type Row = Omit<SupplierStatementRow, 'balanceINR'> & { order: number; billPaise: number; creditPaise: number };
	const rows: Row[] = [];
	const push = (row: Omit<Row, 'billINR' | 'paidOrCreditedINR'>) =>
		rows.push({ ...row, billINR: fromPaise(row.billPaise), paidOrCreditedINR: fromPaise(row.creditPaise) });
	const pushSetOffs = (shares: readonly BusinessSetOffShare[] | undefined, paper: string) => {
		for (const share of shares ?? []) {
			const row = { documentId: share.setOffId, documentNumber: share.number };
			push({
				...row,
				date: share.date,
				kind: 'business_set_off',
				details: `Set-off, settles ${paper}`,
				order: 3,
				billPaise: 0,
				creditPaise: toPaise(share.amountINR),
			});
			if (share.undone)
				push({
					...row,
					documentNumber: share.undone.number ?? share.number,
					date: share.undone.on,
					kind: 'business_set_off_undone',
					details: `Set-off undone: ${share.undone.reason}`,
					order: 4,
					billPaise: toPaise(share.amountINR),
					creditPaise: 0,
				});
		}
	};

	for (const entry of input.entries) {
		if (entry.status !== 'posted' && entry.status !== 'void') continue;
		push({
			date: entry.billDate,
			kind: 'bill',
			documentId: entry.id,
			documentNumber: entry.number ?? entry.billNumber,
			details: `Bill ${entry.billNumber}`,
			order: 0,
			billPaise: toPaise(entry.totals.totalINR),
			creditPaise: 0,
		});
		pushSetOffs(entry.businessSetOffs, entry.number ?? entry.billNumber);
		if (entry.status === 'void' && entry.voidedAt) {
			push({
				date: istDay(entry.voidedAt),
				kind: 'credit_note',
				documentId: entry.id,
				documentNumber: entry.number ?? entry.billNumber,
				details: `Voided: ${entry.voidReason ?? ''}`.trim(),
				order: 1,
				billPaise: 0,
				creditPaise: toPaise(entry.totals.totalINR),
			});
		}
	}
	for (const doc of input.returns) {
		if (doc.status === 'draft' || !doc.sentAt) continue;
		push({
			date: istDay(doc.sentAt),
			kind: 'debit_note',
			documentId: doc.id,
			documentNumber: doc.number ?? '',
			details: doc.purchaseEntryNumber ? `Against ${doc.purchaseEntryNumber}` : '',
			order: 1,
			billPaise: 0,
			creditPaise: toPaise(doc.totalINR),
		});
		// B7-ED5: cancelled with nothing settled, what the debit note took off comes back on the day of the undo.
		if (doc.status === 'cancelled' && doc.cancellation)
			push({
				date: doc.cancellation.on,
				kind: 'debit_note_cancelled',
				documentId: doc.id,
				documentNumber: doc.number ?? '',
				details: doc.cancellation.reason,
				order: 2,
				billPaise: toPaise(doc.totalINR),
				creditPaise: 0,
			});
		for (const settlement of doc.settlements ?? []) {
			const amount = toPaise(settlement.amountINR);
			if (settlement.how === 'refund' || settlement.how === 'written_off') {
				push({
					date: settlement.date,
					kind: settlement.how === 'refund' ? 'refund_received' : 'claim_written_off',
					documentId: doc.id,
					documentNumber: doc.number ?? '',
					details: settlement.reference ?? '',
					order: 2,
					billPaise: amount,
					creditPaise: 0,
				});
			} else {
				push({
					date: settlement.date,
					kind: 'credit_note',
					documentId: doc.id,
					documentNumber: doc.number ?? '',
					details:
						settlement.how === 'credit_note'
							? `Their credit note ${settlement.reference ?? ''}`.trim()
							: `Taken off a later bill ${settlement.reference ?? ''}`.trim(),
					order: 2,
					billPaise: 0,
					creditPaise: 0,
				});
			}
		}
	}
	for (const payment of input.payments) {
		push({
			date: payment.paidOn,
			kind: 'payment',
			documentId: payment.purchaseEntryId,
			documentNumber: payment.reference ?? '',
			details: payment.mode,
			order: 3,
			billPaise: 0,
			creditPaise: toPaise(payment.amountINR) + toPaise(payment.tdsINR),
		});
		if (payment.reversedAt) {
			push({
				date: istDay(payment.reversedAt),
				kind: 'payment_reversed',
				documentId: payment.purchaseEntryId,
				documentNumber: payment.reference ?? '',
				details: payment.reverseReason ?? '',
				order: 4,
				billPaise: toPaise(payment.amountINR) + toPaise(payment.tdsINR),
				creditPaise: 0,
			});
		}
	}

	for (const invoice of input.selfInvoices ?? []) {
		if (!invoice.number || !invoice.date) continue;
		const row = { documentId: invoice.id, documentNumber: invoice.number, details: invoice.rule.name };
		push({
			...row,
			date: invoice.date,
			kind: 'self_invoice',
			order: 0,
			billPaise: toPaise(invoice.taxableINR),
			creditPaise: 0,
		});
		pushSetOffs(invoice.businessSetOffs, invoice.number);
		if (invoice.cancelledAt)
			push({
				...row,
				date: istDay(invoice.cancelledAt),
				kind: 'self_invoice_cancelled',
				details: invoice.cancelReason ?? '',
				order: 1,
				billPaise: 0,
				creditPaise: toPaise(invoice.taxableINR),
			});
	}
	for (const voucher of (input.selfInvoicePayments ?? []).filter((pv) => pv.against.kind === 'selfInvoice')) {
		const row = { documentId: voucher.id, documentNumber: voucher.number };
		push({
			...row,
			date: voucher.date,
			kind: 'self_invoice_payment',
			details: voucher.against.number,
			order: 3,
			billPaise: 0,
			creditPaise: toPaise(voucherSettledINR(voucher)),
		});
		if (voucher.cancelledAt)
			push({
				...row,
				date: istDay(voucher.cancelledAt),
				kind: 'self_invoice_payment_cancelled',
				details: voucher.cancelReason ?? '',
				order: 4,
				billPaise: toPaise(voucherSettledINR(voucher)),
				creditPaise: 0,
			});
	}

	// Brief 25 EB: a posted expense bill is owed to the supplier like a purchase bill; a cancelled one is taken back. The
	// list arrives newest first, and the bills of one day read in number order.
	const expenseBills = (input.expenseBills ?? []).flatMap((bill) =>
		bill.number ? [{ ...bill, number: bill.number }] : [],
	);
	for (const bill of expenseBills.sort((a, b) => a.number.localeCompare(b.number))) {
		const row = { documentId: bill.id, documentNumber: bill.number, details: `Bill ${bill.billNumber}` };
		push({
			...row,
			date: bill.billDate,
			kind: 'expense_bill',
			order: 0,
			billPaise: toPaise(bill.totalINR),
			creditPaise: 0,
		});
		pushSetOffs(bill.businessSetOffs, bill.number);
		for (const note of bill.creditNotes ?? [])
			push({
				...row,
				date: note.date,
				kind: 'credit_note',
				details: `Their credit note ${note.number}`,
				order: 2,
				billPaise: 0,
				creditPaise: toPaise(note.totalINR),
			});
		for (const use of bill.setOffs ?? [])
			push({
				...row,
				date: use.date,
				kind: 'advance_set_off',
				order: 3,
				billPaise: 0,
				creditPaise: toPaise(use.amountINR),
			});
		if (bill.cancelledAt)
			push({
				...row,
				date: istDay(bill.cancelledAt),
				kind: 'expense_bill_cancelled',
				details: bill.cancelReason ?? '',
				order: 1,
				billPaise: 0,
				creditPaise: toPaise(bill.totalINR),
			});
	}
	for (const voucher of (input.selfInvoicePayments ?? []).filter((pv) => pv.against.kind === 'expenseBill')) {
		const row = { documentId: voucher.id, documentNumber: voucher.number };
		push({
			...row,
			date: voucher.date,
			kind: 'expense_bill_payment',
			details: voucher.against.number,
			order: 3,
			billPaise: 0,
			creditPaise: toPaise(voucherSettledINR(voucher)),
		});
		if (voucher.cancelledAt)
			push({
				...row,
				date: istDay(voucher.cancelledAt),
				kind: 'expense_bill_payment_cancelled',
				details: voucher.cancelReason ?? '',
				order: 4,
				billPaise: toPaise(voucherSettledINR(voucher)),
				creditPaise: 0,
			});
	}

	for (const row of input.accountRows ?? []) {
		const undoes = row.amountINR > 0;
		push({
			date: istDay(row.at),
			kind: undoes ? 'business_set_off_undone' : 'business_set_off',
			documentId: row.documentId,
			documentNumber: row.documentNumber ?? '',
			details: row.note ?? '',
			order: undoes ? 4 : 3,
			billPaise: undoes ? toPaise(row.amountINR) : 0,
			creditPaise: undoes ? 0 : -toPaise(row.amountINR),
		});
	}

	rows.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
	let balance = 0;
	return rows.map(({ order: _order, billPaise, creditPaise, ...row }) => {
		balance += billPaise - creditPaise;
		return { ...row, balanceINR: fromPaise(balance) };
	});
}
