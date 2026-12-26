import { lateDocumentPlan } from './ledger-rules';

/**
 * IB-3: the day a voucher's planned reversal ("Reverse on") is booked: the day planned, while its month takes the
 * entry; else the first day of the first later month, up to today's, that takes all of it. A reversal is one entry: when
 * a filed return holds back only its input tax, the whole of it waits for the month that claims, never split in two.
 * Null when no month up to today's takes it: the voucher stays due.
 */
export function plannedReversalDay(input: Parameters<typeof lateDocumentPlan>[0]): string | null {
	const plan = lateDocumentPlan(input);
	if (!plan?.claimMonth) return plan?.postOn ?? null;
	return lateDocumentPlan({ ...input, day: `${plan.claimMonth}-01` })?.postOn ?? null;
}
