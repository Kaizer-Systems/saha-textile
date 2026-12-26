import type { PaymentState, RefundState } from '@saha-textile/core-domain';

/**
 * The two `order_status` vocabularies stay separate, as CCAvenue prints them. Anything not
 * listed becomes `review`, so a status CCAvenue adds later can never read as paid.
 */
const HOSTED_STATES = new Map<string, PaymentState>([
	['Success', 'authorized'],
	['Failure', 'failed'],
	['Aborted', 'cancelled'],
	['Invalid', 'failed'],
	['Timeout', 'failed'],
]);

const MERCHANT_API_STATES = new Map<string, PaymentState>([
	['Initiated', 'pending'],
	['Awaited', 'pending'],
	['Successful', 'authorized'],
	['Shipped', 'captured'],
	['Aborted', 'cancelled'],
	['Cancelled', 'cancelled'],
	['Auto-Cancelled', 'cancelled'],
	['Unsuccessful', 'failed'],
	['Invalid', 'failed'],
	['Timeout', 'failed'],
	['Refunded', 'refunded'],
	['Systemrefund', 'refunded'],
	['Auto-Reversed', 'refunded'],
	['Fraud', 'review'],
	['Chargeback', 'review'],
]);

const REFUND_STATES = new Map<string, RefundState>([
	['TS-REFC', 'completed'],
	['TS-REFA', 'pending'],
	['TS-REFF', 'failed'],
	['TS-REFD', 'declined'],
]);

export const hostedState = (status: string): PaymentState => HOSTED_STATES.get(status) ?? 'review';

/** A high fraud rating, however CCAvenue spells its case or spaces it, holds the attempt for an operator. */
export function merchantApiState(status: string, fraudStatus: string | null | undefined): PaymentState {
	if (fraudStatus?.trim().toLowerCase() === 'high') return 'review';
	return MERCHANT_API_STATES.get(status) ?? 'review';
}

/**
 * `Initiated`: the customer reached the billing page and nothing was sent to a bank (HDFC treats it as not paid).
 * `Awaited`, the other pending status, waits for a bank's answer, so money may be on its way.
 */
export const onlyOpened = (status: string, state: PaymentState): boolean =>
	state === 'pending' && status === 'Initiated';

export const refundState = (status: string): RefundState => REFUND_STATES.get(status) ?? 'review';
