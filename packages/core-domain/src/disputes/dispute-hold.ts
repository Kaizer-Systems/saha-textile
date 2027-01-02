import type { Order, PaymentDispute, StatusBlockReason } from '@saha-textile/contracts';

/**
 * A payment dispute or chargeback holds its order (audit A-46). The gateway has the money while the case is open, and
 * keeps it when the case is lost, so nothing of the order is checked on a stock-out note, invoiced, packed or sent
 * meanwhile. The same for every gateway: a hold knows only its dispute.
 *
 * - A draft from a gateway's notice, or a case recorded by hand, holds the order from that moment.
 * - Confirming a draft changes nothing: staff who let the order go before that meant it.
 * - Won, or a draft discarded: the hold ends.
 * - Lost: the order waits while money is still to come for it, whatever was let go while the case was open.
 * - Let go by staff, with a reason: that dispute holds the order no more.
 */
export type DisputeHold = NonNullable<Order['disputeHolds']>[number];

/** What happened to a dispute, as its hold reads it. */
export type DisputeHoldStep = 'draft' | 'recorded' | 'won' | 'lost' | 'letGo' | 'discarded';

export function disputeHoldsAfter(
	holds: readonly DisputeHold[] | undefined,
	dispute: Pick<PaymentDispute, 'id' | 'caseId'>,
	step: DisputeHoldStep,
	at: string,
): DisputeHold[] {
	const mine = holds?.find((hold) => hold.disputeId === dispute.id);
	const others = (holds ?? []).filter((hold) => hold.disputeId !== dispute.id);
	if (step === 'won' || step === 'letGo' || step === 'discarded') return others;
	return [
		...others,
		{
			disputeId: dispute.id,
			caseId: dispute.caseId,
			state: step === 'lost' ? 'lost' : 'open',
			since: mine?.since ?? at,
		},
	];
}

/** The payment statuses that still wait for money; an order paid once more after a lost case reads "part refunded". */
const WAITS_FOR_MONEY: readonly Order['paymentStatus'][] = ['unpaid', 'request_sent', 'pending_at_bank', 'part_paid'];

/** Why the order may not be checked, invoiced, packed or sent now, by its disputes; null when none holds it. */
export function disputeHoldReason(
	order: Pick<Order, 'disputeHolds' | 'paymentStatus'>,
): Extract<StatusBlockReason, 'disputeOpen' | 'disputeLost'> | null {
	const holds = order.disputeHolds ?? [];
	if (holds.some((hold) => hold.state === 'open')) return 'disputeOpen';
	return holds.length > 0 && WAITS_FOR_MONEY.includes(order.paymentStatus) ? 'disputeLost' : null;
}

/** What a lost dispute still leaves the buyer owing: the receivable less what came back and what was written off. */
export function disputeOwedINR(dispute: Pick<PaymentDispute, 'status' | 'close' | 'recoveries' | 'writeOff'>): number {
	if (dispute.status !== 'lost' || !dispute.close) return 0;
	const back = dispute.recoveries.reduce((sum, recovery) => sum + Math.round(recovery.amountINR * 100), 0);
	const off = dispute.writeOff?.approvedAt ? Math.round(dispute.writeOff.amountINR * 100) : 0;
	return Math.max(0, Math.round(dispute.close.receivableINR * 100) - back - off) / 100;
}
