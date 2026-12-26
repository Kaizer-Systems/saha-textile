import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import type { Client } from './faults.ts';

/** How a CCAvenue payment ends on the simulator's payment page (or in a queued plan). */
export const CCAVENUE_OUTCOMES = [
	'success',
	'failure',
	'cancel',
	'pending',
	'timeout',
	'fraud',
	'noRecord',
	'abandon',
] as const;
export type CcavenueOutcome = (typeof CCAVENUE_OUTCOMES)[number];

/** How a PayPal payment ends on the simulator's approval page (or in a queued plan). */
export const PAYPAL_OUTCOMES = ['approve', 'approvePending', 'approveDeclined', 'cancel', 'abandon'] as const;
export type PayPalOutcome = (typeof PAYPAL_OUTCOMES)[number];

/** A planned payment: the next one on a gateway, or the one whose attempt id starts with `match`. */
export interface Plan {
	gateway: 'ccavenue' | 'paypal';
	outcome: CcavenueOutcome | PayPalOutcome;
	/** Only the payment whose attempt id starts with this (an order number, say); none: the next payment. */
	match: string | null;
	/** CCAvenue: how long the payment page waits before the browser goes back (a late return). */
	returnDelayMs: number;
	/** CCAvenue: send the server-to-server notice this long after paying (a late callback); null: none. */
	notifyAfterMs: number | null;
	/** CCAvenue: the amount the gateway says was paid, when it is not the amount asked (paise). */
	paidMinor: number | null;
	/** CCAvenue: how the shopper paid. */
	way: PaymentWay;
}

export const PAYMENT_WAYS = ['upi', 'card', 'netBanking', 'wallet'] as const;
export type PaymentWay = (typeof PAYMENT_WAYS)[number];

export interface CcavenueOrder {
	orderId: string;
	tracking: string;
	amountMinor: number;
	/** What CCAvenue says was paid (the amount asked unless a plan says otherwise). */
	paidMinor: number;
	redirectUrl: string;
	cancelUrl: string;
	/** The browser return's order_status (Success, Failure, Aborted, Timeout). */
	hostedStatus: string;
	/** What the Status API answers: Initiated, Awaited, Successful, Unsuccessful, Aborted, Timeout… */
	apiStatus: string;
	/** The Status API answers "no record" while this is true (HDFC's 5–10 minute delay). */
	hidden: boolean;
	fraud: 'NR' | 'High';
	bankResponse: string;
	failureMessage: string;
	way: PaymentWay;
	createdAt: string;
	paidOutIn: string | null;
}

export interface Refund {
	gateway: 'ccavenue' | 'paypal';
	id: string;
	/** Our refund reference (CCAvenue) or PayPal-Request-Id (PayPal). */
	reference: string;
	/** CCAvenue's tracking id or PayPal's capture id. */
	paymentReference: string;
	amountMinor: number;
	status: string;
	at: string;
}

export interface PayPalOrderRecord {
	id: string;
	requestId: string | null;
	customId: string;
	currency: string;
	value: string;
	returnUrl: string;
	cancelUrl: string;
	/** CREATED, PAYER_ACTION_REQUIRED, APPROVED, COMPLETED, VOIDED. */
	status: string;
	/** What capturing does once approved: COMPLETED, PENDING, or DECLINED (PayPal refuses the capture). */
	captureAs: 'COMPLETED' | 'PENDING' | 'DECLINED';
	captureId: string | null;
	captureStatus: string | null;
	createdAt: string;
	paidOutIn: string | null;
}

export interface QuickInvoice {
	gateway: 'ccavenue' | 'paypal';
	/** PayPal: the invoice lets the payer pay part of it (`configuration.partial_payment.allow_partial_payment`). */
	partial?: boolean;
	id: string;
	number: string;
	/** PayPal: `detail.reference`, our order number, which its invoice search filters by. */
	reference?: string;
	currency: string;
	amount: string;
	status: string;
	payments: InvoicePayment[];
	createdAt: string;
	/**
	 * CCAvenue: the end of the link's own validity (`valid_for` / `valid_type` when it was made). CCAvenue has no call to
	 * cancel a Quick Invoice, so the link stays payable until then whatever the shop did with its request.
	 */
	validUntil?: string | null;
}

/** A payment on a payment request. */
export interface InvoicePayment {
	reference: string;
	amount: string;
	/** COMPLETED / Successful; PayPal: PENDING while an e-cheque clears, FAILED if it bounced. */
	status: string;
	at: string;
	/** PayPal e-cheque: when a PENDING payment clears, and how (COMPLETED or FAILED). */
	clearsAt?: string;
	then?: 'COMPLETED' | 'FAILED';
	/** PayPal e-cheque: whether PayPal lists the PENDING payment among the invoice's payments (undocumented by PayPal). */
	listed?: boolean;
}

export interface Dispute {
	id: string;
	captureId: string;
	currency: string;
	value: string;
	reason: string;
	stage: 'INQUIRY' | 'CHARGEBACK';
	createdAt: string;
}

/** A message placed in a Gmail mailbox (`messages.import`): one row each time the API placed it. */
export interface PlacedMail {
	id: string;
	/** The mailbox's address. */
	mailbox: string;
	/** Its Message-ID header, as sent. */
	messageId: string;
	at: string;
}

export interface LogEntry {
	at: string;
	gateway: 'ccavenue' | 'paypal' | 'gmail' | 'simulator';
	operation: string;
	detail: string;
	/** Who called, for PayPal's API: its server SDK or a plain REST client (`faults.ts` `clientOf`). */
	client?: Client;
}

export interface SimulatorState {
	sequence: number;
	plans: Plan[];
	ccavenue: Record<string, CcavenueOrder>;
	paypal: Record<string, PayPalOrderRecord>;
	refunds: Refund[];
	invoices: Record<string, QuickInvoice>;
	disputes: Dispute[];
	mail: PlacedMail[];
	/** Webhook transmissions the simulator signed, so it can vouch for them when the API asks. */
	transmissions: Record<string, string>;
	/** Access tokens handed out to PayPal clients. */
	tokens: string[];
	/** CCAvenue's refund status for new refunds: TS-REFC (done), TS-REFA (pending), TS-REFF (failed). */
	ccavenueRefundStatus: string;
	log: LogEntry[];
}

export function emptyState(): SimulatorState {
	return {
		sequence: 1,
		plans: [],
		ccavenue: {},
		paypal: {},
		refunds: [],
		invoices: {},
		disputes: [],
		mail: [],
		transmissions: {},
		tokens: [],
		ccavenueRefundStatus: 'TS-REFC',
		log: [],
	};
}

const LOG_LIMIT = 500;

/** The simulator's memory, kept in a JSON file between starts when one is named. */
export class StateStore {
	readonly file: string | null;
	state: SimulatorState;

	constructor(file: string | null) {
		this.file = file;
		this.state =
			file && existsSync(file)
				? { ...emptyState(), ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<SimulatorState>) }
				: emptyState();
	}

	/** A new number, unique in this state: CCAvenue tracking ids, PayPal ids. */
	next(): number {
		const value = this.state.sequence;
		this.state.sequence += 1;
		return value;
	}

	log(gateway: LogEntry['gateway'], operation: string, detail: string, client?: Client): void {
		this.state.log.push({ at: new Date().toISOString(), gateway, operation, detail, client });
		if (this.state.log.length > LOG_LIMIT) this.state.log.splice(0, this.state.log.length - LOG_LIMIT);
	}

	save(): void {
		if (this.file) writeFileSync(this.file, JSON.stringify(this.state, null, '\t'));
	}

	reset(): void {
		this.state = emptyState();
		this.save();
	}

	/** The plan for a payment (its own first, then the next unaimed one), taken off the list. */
	takePlan(gateway: Plan['gateway'], attemptId: string): Plan | null {
		const plans = this.state.plans;
		const own = plans.findIndex(
			(plan) => plan.gateway === gateway && plan.match && attemptId.startsWith(plan.match),
		);
		const at = own >= 0 ? own : plans.findIndex((plan) => plan.gateway === gateway && !plan.match);
		return at < 0 ? null : (plans.splice(at, 1)[0] as Plan);
	}

	/** What has been refunded so far on a payment, in minor units. */
	refundedOn(gateway: Refund['gateway'], paymentReference: string): number {
		return this.state.refunds
			.filter(
				(refund) =>
					refund.gateway === gateway &&
					refund.paymentReference === paymentReference &&
					refund.status !== 'TS-REFF',
			)
			.reduce((sum, refund) => sum + refund.amountMinor, 0);
	}
}
