import {
	foreignPaymentPosting,
	paidBeforeBillPosting,
	supplierPaymentPosting,
	type TransactionContext,
} from '@saha-textile/core-domain';

import type { LedgerService, PostingRequest } from './ledger.service';

/** The ledger of money paid ahead to suppliers (CH-COMMON v10), made at first use on books set up before it. */
export const ADVANCES_TO_SUPPLIERS = ['advances_to_suppliers', 'Advances to suppliers', 'loans_and_advances'] as const;

/** The bill a payment is for: the key its entry stands under, the day it carries on paper, and how a narration names it. */
export interface PaidBill {
	key: string;
	day: string;
	called: string;
}

/** Money that left for a bill. `settledINR`: what it takes off a bill from abroad, at the bill's own rate. */
export interface BillPayment {
	paidOn: string;
	amountINR: number;
	tdsINR: number;
	settledINR?: number | null;
	from: { role: string } | { id: string };
}

/**
 * What a payment of a bill posts (date rules, B-04): against the supplier, once the books owe them for the bill. Money that
 * left before that day is an advance on its own day, set against the bill on the day the bill's own entry stands (the day the
 * goods came for a purchase, the bill's day for an expense, or the first open day when that month was shut). An older payment
 * keeps the entry it has: this is only asked as one is recorded.
 */
export async function billPaymentLines(
	ledger: Pick<LedgerService, 'voucherByKey' | 'ensureRoleLedger'>,
	bill: PaidBill,
	payment: BillPayment,
	locationId: string,
	context: TransactionContext,
	by: string | null,
): Promise<Pick<PostingRequest, 'lines' | 'then'>> {
	const placed = <Line extends object>(lines: readonly Line[]) => lines.map((line) => ({ ...line, locationId }));
	// Null while the books catch up and haven't reached the bill: the day it carries then stands for its entry's.
	const owedFrom = (await ledger.voucherByKey(bill.key, context))?.date ?? bill.day;
	if (payment.paidOn >= owedFrom)
		return {
			lines: placed(
				payment.settledINR
					? foreignPaymentPosting(payment.settledINR, payment.amountINR, payment.from)
					: supplierPaymentPosting(payment.amountINR, payment.from, payment.tdsINR),
			),
		};
	const advances = await ledger.ensureRoleLedger(...ADVANCES_TO_SUPPLIERS, by);
	const { paid, against } = paidBeforeBillPosting(payment, advances, payment.from);
	return {
		lines: placed(paid),
		then: {
			date: owedFrom,
			narration: `Paid ahead on ${payment.paidOn}, set against ${bill.called}`,
			lines: placed(against),
		},
	};
}
