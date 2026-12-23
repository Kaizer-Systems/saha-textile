import { ruleEntryRows } from '../bank/reconcile-rules';
import type { RemittanceFigures } from '../shipping/export';
import type { LedgerRef, MoneyRow } from './money-postings';

/**
 * Money from abroad (locations and money brief §5, decision 7, approved 7 Dec 2026): a transfer from a buyer abroad,
 * typed from the bank's credit advice. Pure; worked in whole units so a figure never drifts by a paisa:
 * - what reached the bank is (amount sent − the foreign banks' charges) × the bank's rate − our bank's charge, as the
 *   bank's statement shows it ($1,200 − $15 at ₹84.6125, less ₹590, is ₹99,675.81);
 * - the bank is debited with that; the charges on both sides are Bank charges, and the GST in our bank's charge (18%,
 *   as the bank's own charges rule takes it) is input CGST and SGST;
 * - the customer is credited with the invoice's rupee value it settles, on their advance or their debt as any receipt;
 * - what the money was worth at the bank's rate, against that rupee value, is Exchange gain or loss (the ledger PayPal
 *   refunds use).
 */

/** The GST in our bank's charge: banks charge 18%, as Settings › Bank's built-in bank charges rule takes it. */
export const BANK_CHARGE_GST_PERCENT = 18;

/**
 * The receipt of a transfer from abroad. `countsForINR` is the invoice's rupee value it settles; `toAdvanceINR` the
 * part of it held as the customer's advance (all of it before the invoice), as `receiptPosting` splits a receipt.
 */
export function foreignReceiptPosting(input: {
	figures: RemittanceFigures;
	countsForINR: number;
	toAdvanceINR: number;
	landed: LedgerRef;
}): MoneyRow[] {
	const { figures } = input;
	const owed = Math.round(input.countsForINR * 100);
	const advance = Math.min(owed, Math.max(0, Math.round(input.toAdvanceINR * 100)));
	// Our bank's charge with its GST taken out, as the bank charges rule does: the charge first, then CGST and SGST.
	const [ourCharge, ...ourTax] = ruleEntryRows('bank_charge', figures.ourChargesPaise, BANK_CHARGE_GST_PERCENT);
	const gap = figures.grossPaise - owed;
	const rows: MoneyRow[] = [
		{ ledger: input.landed, debitPaise: figures.creditedPaise },
		{ ledger: { role: 'bank_charges' }, debitPaise: figures.foreignChargesPaise + (ourCharge?.debitPaise ?? 0) },
		...ourTax,
		{ ledger: { role: 'customer_advances' }, creditPaise: advance },
		{ ledger: { role: 'debtors_control' }, creditPaise: owed - advance },
		gap > 0
			? { ledger: { role: 'exchange_difference' }, creditPaise: gap }
			: { ledger: { role: 'exchange_difference' }, debitPaise: -gap },
	];
	return rows.filter((row) => (row.debitPaise ?? 0) + (row.creditPaise ?? 0) > 0);
}
