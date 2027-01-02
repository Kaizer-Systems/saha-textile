import { istDay } from '@saha-textile/core-domain';

/** A dispute as the order's draft takes it: what the API reads of a PayPal event, none of PayPal's own shapes in it. */
export interface PayPalDisputeNotice {
	gateway: 'paypal';
	caseId: string;
	/** The capture the dispute is about. */
	paymentReference: string;
	amount: number;
	currency: string;
	reason: string;
	kind: 'dispute' | 'chargeback';
	source: 'webhook';
	openedOn: string;
}

/** The parts of a PayPal webhook event a dispute notice reads. */
export interface PayPalDisputeEvent {
	event_type?: string;
	resource?: {
		id?: string;
		dispute_id?: string;
		reason?: string;
		create_time?: string;
		dispute_life_cycle_stage?: string;
		dispute_amount?: { currency_code?: string; value?: string };
		amount?: { currency_code?: string; value?: string };
		disputed_transactions?: Array<{ seller_transaction_id?: string }>;
		links?: Array<{ rel?: string; href?: string }>;
	};
}

/** The events that open (or tell of) a dispute or chargeback on one of our payments. */
export function isDisputeEvent(type: string): boolean {
	return type.startsWith('CUSTOMER.DISPUTE.') || type === 'PAYMENT.CAPTURE.REVERSED';
}

/**
 * What a PayPal dispute event or a capture reversal says, for a draft staff confirm (30 Nov 2026). A dispute names the
 * capture it is about; a reversal (a bank chargeback) links up to it. Null when the event lacks what a draft needs.
 */
export function paypalDisputeNotice(event: PayPalDisputeEvent, now: Date): PayPalDisputeNotice | null {
	const resource = event.resource ?? {};
	const reversal = event.event_type === 'PAYMENT.CAPTURE.REVERSED';
	const caseId = reversal ? resource.id : resource.dispute_id;
	const capture = reversal
		? resource.links?.find((link) => link.rel === 'up')?.href?.split('/captures/')[1]
		: resource.disputed_transactions?.[0]?.seller_transaction_id;
	const money = reversal ? resource.amount : resource.dispute_amount;
	const amount = Number(money?.value);
	if (!caseId || !capture || !money?.currency_code || !(amount > 0)) return null;
	const created = Date.parse(resource.create_time ?? '');
	return {
		gateway: 'paypal',
		caseId,
		paymentReference: capture,
		amount,
		currency: money.currency_code,
		reason: resource.reason ?? (reversal ? 'CHARGEBACK' : ''),
		kind: reversal || resource.dispute_life_cycle_stage === 'CHARGEBACK' ? 'chargeback' : 'dispute',
		source: 'webhook',
		// PayPal writes its time in UTC; the draft's day is India's, as the entry it becomes is posted on it.
		// A clock at PayPal that runs ahead of ours never puts it on a day still to come.
		openedOn: istDay(created < now.getTime() ? new Date(created) : now),
	};
}
