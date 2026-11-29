/**
 * "Refunded in PayPal" (wallet brief W11, CA A2.5 (a), approved 29 Nov 2026), with the accounts chat's ledger rules:
 * the money side comes out of where PayPal took it (its clearing ledger, or the bank it debited); what the customer was
 * owed is settled on the side its document left it (their debt after a credit note, their advance after a cancellation,
 * the customer's wallet after a wallet refund); the difference goes to Exchange gain or loss; PayPal's fee is Gateway charges,
 * with its GST as input IGST only when PayPal's tax invoice shows it.
 */

const paise = (rupees: number): number => Math.round(rupees * 100);

type Ref = { role: string } | { id: string };
export interface PaypalRefundRow {
	ledger: Ref;
	debitPaise?: number;
	creditPaise?: number;
}

/** PayPal's own rate on the refund: rupees debited per unit of the buyer's currency, to 4 places. */
export function paypalRefundRate(amount: number, rupeesDebitedINR: number): number {
	return Math.round((rupeesDebitedINR / amount) * 10_000) / 10_000;
}

/** Rupees debited less what was owed (a loss when positive), to the paisa. */
export function paypalRefundDifference(rupeesDebitedINR: number, owedINR: number): number {
	return (paise(rupeesDebitedINR) - paise(owedINR)) / 100;
}

export function paypalRefundPosting(input: {
	owedINR: number;
	owedFrom: Ref;
	rupeesDebitedINR: number;
	takenFrom: Ref;
	feeINR: number;
	feeGstINR: number;
}): PaypalRefundRow[] {
	const rows: PaypalRefundRow[] = [
		{ ledger: input.owedFrom, debitPaise: paise(input.owedINR) },
		{ ledger: input.takenFrom, creditPaise: paise(input.rupeesDebitedINR) },
	];
	const difference = paise(input.rupeesDebitedINR) - paise(input.owedINR);
	if (difference > 0) rows.push({ ledger: { role: 'exchange_difference' }, debitPaise: difference });
	if (difference < 0) rows.push({ ledger: { role: 'exchange_difference' }, creditPaise: -difference });
	const fee = paise(input.feeINR);
	const gst = paise(input.feeGstINR);
	if (fee > 0) rows.push({ ledger: { role: 'gateway_charges' }, debitPaise: fee });
	if (gst > 0) rows.push({ ledger: { role: 'input_igst' }, debitPaise: gst });
	if (fee + gst > 0) rows.push({ ledger: input.takenFrom, creditPaise: fee + gst });
	return rows;
}
