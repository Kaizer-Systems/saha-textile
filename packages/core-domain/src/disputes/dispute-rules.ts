import type { ChartTemplateLedger, OrderPayment, PaymentDispute } from '@saha-textile/contracts';

/**
 * Payment disputes and chargebacks (orders chat's three stages, 30 Nov 2026; ledgers agreed with the accounts chat). Pure:
 * the API asks these rules what a dispute's opening and closing post, and posts what they say. Gateway-neutral: a PayPal
 * dispute today, a card chargeback through the rupee gateway later.
 *
 * 1. Open: the gateway takes the disputed money from its balance at once (often below zero) before any investigation.
 *    It moves into "Held by payment gateways in disputes"; its fee is an expense.
 * 2. The gateway makes up its balance from later receipts or our bank: nothing on the order (the accounts side owns it).
 * 3. Close: won, the money comes back out of the hold; lost, the hold becomes the refund, settled on the side the customer
 *    was owed on (wallet money taken back first, then an advance, then a receivable).
 */

const paise = (rupees: number): number => Math.round(rupees * 100);
const rupees = (p: number): number => p / 100;

type CaseOfPayment = Pick<PaymentDispute, 'paymentId' | 'status'>;

/** The case of a payment still to be decided, a draft or an open one: one at a time for each payment (audit A-44). */
export function standingDispute<T extends CaseOfPayment>(disputes: readonly T[], paymentId: string): T | undefined {
	return disputes.find((one) => one.paymentId === paymentId && (one.status === 'draft' || one.status === 'open'));
}

/**
 * What a new case can still be about, in the payment's own currency: the payment less what lost cases took of it for
 * good (a won one gave its part back).
 */
export function disputableLeft(
	payment: Pick<OrderPayment, 'id' | 'amount'>,
	disputes: readonly (CaseOfPayment & Pick<PaymentDispute, 'amount'>)[],
): number {
	const lost = disputes.filter((one) => one.paymentId === payment.id && one.status === 'lost');
	return Math.max(0, rupees(lost.reduce((left, one) => left - paise(one.amount), paise(payment.amount))));
}

type CaseWithOthers = Pick<PaymentDispute, 'amount' | 'reportedAmount' | 'otherCases'>;
type OtherCase = NonNullable<PaymentDispute['otherCases']>[number];

/** Whether another case is told for the amount this one was told for, also when its draft is for less. */
const ofSameAmount = ({ amount, reportedAmount = amount }: CaseWithOthers, other: OtherCase): boolean =>
	paise(other.amount) === paise(reportedAmount);

/**
 * The cases kept on a payment's case that are about another part of the payment: they wait for it to close. One
 * chargeback told twice, as a dispute and as a reversed payment, names one amount both times, so it waits once, and not
 * at all when that is the amount of the case itself.
 */
export function casesWaiting(dispute: CaseWithOthers): OtherCase[] {
	const { otherCases = [] } = dispute;
	return otherCases.filter(
		(other, index) =>
			!ofSameAmount(dispute, other) &&
			otherCases.findIndex((one) => paise(one.amount) === paise(other.amount)) === index,
	);
}

/** The cases kept on a payment's case that are the same chargeback under another number: they end with it. */
export function casesToldTwice(dispute: CaseWithOthers): OtherCase[] {
	return (dispute.otherCases ?? []).filter((other) => ofSameAmount(dispute, other));
}

type CaseTold = Pick<PaymentDispute, 'caseId' | 'kind' | 'currency' | 'amount' | 'gatewayReason'>;

const saysTheSame = (before: CaseTold, now: CaseTold): boolean =>
	before.caseId === now.caseId &&
	before.kind === now.kind &&
	before.currency === now.currency &&
	paise(before.amount) === paise(now.amount) &&
	before.gatewayReason === now.gatewayReason;

/**
 * The record of a payment that already answers what its gateway says of a case; undefined when the case is new to us, or
 * staff discarded it and the gateway now says something else of it: another amount, kind or reason. So a notice sent
 * twice, and the check that reads the same list every hour, never bring a discarded case back, and news does. The day is
 * not news: a reversal that names none gets today's.
 */
export function caseAnswered<T extends Pick<PaymentDispute, 'caseId' | 'status' | 'otherCases' | 'discards'>>(
	cases: readonly T[],
	told: CaseTold,
): T | undefined {
	const named = (one: { caseId: string }) => one.caseId === told.caseId;
	const notedOn = cases.filter(({ otherCases = [] }) => otherCases.some(named));
	const answered =
		cases.find((one) => named(one) && one.status !== 'discarded') ??
		notedOn.find(({ status }) => status === 'draft' || status === 'open') ??
		cases.find(({ discards = [], otherCases = [] }) =>
			[...discards, ...otherCases].some((before) => saysTheSame(before, told)),
		);
	if (answered) return answered;
	const discarded = cases.some(({ discards = [] }) => discards.some(named));
	return discarded ? undefined : notedOn.find(({ status }) => status !== 'discarded');
}

/** What a payment is disputed for in all while a case stands: the case's own amount, and of those that wait for it. */
export function disputedWithWaiting(dispute: CaseWithOthers): number {
	return rupees(casesWaiting(dispute).reduce((sum, one) => sum + paise(one.amount), paise(dispute.amount)));
}

type Ref = { role: string } | { id: string };
export interface DisputeRow {
	ledger: Ref;
	debitPaise?: number;
	creditPaise?: number;
}

/** The three ledgers disputes need, added to the shared chart as its own template version (CH-COMMON v7). */
export const DISPUTE_LEDGERS: ChartTemplateLedger[] = [
	{
		key: 'gateway_dispute_held',
		name: 'Held by payment gateways in disputes',
		groupKey: 'current_assets',
		handPosting: false,
		roles: ['gateway_dispute_held'],
		ruleSetCode: null,
		source: '',
	},
	{
		key: 'chargeback_receivable',
		name: 'Chargebacks due from customers',
		groupKey: 'sundry_debtors',
		handPosting: false,
		roles: ['chargeback_receivable'],
		ruleSetCode: null,
		source: '',
	},
	{
		key: 'bad_debts',
		name: 'Bad debts written off',
		groupKey: 'indirect_expenses',
		handPosting: false,
		roles: ['bad_debts'],
		ruleSetCode: null,
		source: '',
	},
];

/** A fee and the GST on it, out of the gateway's money: Gateway charges, input IGST only with the gateway's invoice. */
function feeRows(feeINR: number, feeGstINR: number, money: Ref, back: boolean): DisputeRow[] {
	const fee = paise(feeINR);
	const gst = paise(feeGstINR);
	if (fee + gst <= 0) return [];
	const side = (amount: number) => (back ? { creditPaise: amount } : { debitPaise: amount });
	const rows: DisputeRow[] = [];
	if (fee > 0) rows.push({ ledger: { role: 'gateway_charges' }, ...side(fee) });
	if (gst > 0) rows.push({ ledger: { role: 'input_igst' }, ...side(gst) });
	rows.push({ ledger: money, ...(back ? { debitPaise: fee + gst } : { creditPaise: fee + gst }) });
	return rows;
}

/** The gap between two rupee figures to Exchange gain or loss, on the side that balances `lossWhenPositive`. */
function differenceRow(lossWhenPositive: number): DisputeRow[] {
	const gap = paise(lossWhenPositive);
	if (gap > 0) return [{ ledger: { role: 'exchange_difference' }, debitPaise: gap }];
	if (gap < 0) return [{ ledger: { role: 'exchange_difference' }, creditPaise: -gap }];
	return [];
}

/** Stage 1: the rupees the gateway took move into the hold, out of the gateway's money; its fee is an expense. */
export function disputeOpenPosting(input: {
	heldINR: number;
	money: Ref;
	feeINR: number;
	feeGstINR: number;
}): DisputeRow[] {
	return [
		{ ledger: { role: 'gateway_dispute_held' }, debitPaise: paise(input.heldINR) },
		{ ledger: input.money, creditPaise: paise(input.heldINR) },
		...feeRows(input.feeINR, input.feeGstINR, input.money, false),
	];
}

/**
 * Stage 3, won: what the gateway gives back comes out of the hold; a gap between the two is Exchange gain or loss, and
 * a fee the gateway refunds goes back the way it came.
 */
export function disputeWonPosting(input: {
	heldINR: number;
	backINR: number;
	money: Ref;
	feeBackINR: number;
	feeGstBackINR: number;
}): DisputeRow[] {
	return [
		{ ledger: input.money, debitPaise: paise(input.backINR) },
		{ ledger: { role: 'gateway_dispute_held' }, creditPaise: paise(input.heldINR) },
		...differenceRow(input.heldINR - input.backINR),
		...feeRows(input.feeBackINR, input.feeGstBackINR, input.money, true),
	];
}

/** Stage 3, lost: where the customer's owed rupees come from, in turn (accounts chat, 30 Nov). */
export interface LostSplit {
	walletINR: number;
	advanceINR: number;
	creditNoteINR: number;
	receivableINR: number;
}

/**
 * What a lost dispute settles, in this order: money that also went to the customer's wallet and is still there (taken back),
 * the payment still held as an advance (not invoiced), a credit note when the goods came back, and the rest is owed by
 * the customer (a receivable, recovered or written off later). Never more than `owedINR` in all.
 */
export function lostSplit(input: {
	owedINR: number;
	walletLeftINR: number;
	advanceINR: number;
	creditNoteINR: number;
}): LostSplit {
	let left = paise(input.owedINR);
	const take = (available: number): number => {
		const part = Math.max(0, Math.min(left, paise(available)));
		left -= part;
		return part;
	};
	const wallet = take(input.walletLeftINR);
	const advance = take(input.advanceINR);
	const creditNote = take(input.creditNoteINR);
	return {
		walletINR: rupees(wallet),
		advanceINR: rupees(advance),
		creditNoteINR: rupees(creditNote),
		receivableINR: rupees(left),
	};
}

/**
 * Stage 3, lost: the hold is spent: each part the customer was owed is settled on its own side, and the gap between the
 * rupees held and the rupees owed is Exchange gain or loss.
 */
export function disputeLostPosting(input: { heldINR: number; split: LostSplit; walletLedger: Ref }): DisputeRow[] {
	const { split } = input;
	const owed = split.walletINR + split.advanceINR + split.creditNoteINR + split.receivableINR;
	const rows: DisputeRow[] = [];
	const debit = (ledger: Ref, amount: number) => {
		if (paise(amount) > 0) rows.push({ ledger, debitPaise: paise(amount) });
	};
	debit(input.walletLedger, split.walletINR);
	debit({ role: 'customer_advances' }, split.advanceINR);
	debit({ role: 'debtors_control' }, split.creditNoteINR);
	debit({ role: 'chargeback_receivable' }, split.receivableINR);
	rows.push({ ledger: { role: 'gateway_dispute_held' }, creditPaise: paise(input.heldINR) });
	return [...rows, ...differenceRow(input.heldINR - owed)];
}

/** Money the customer later pays back on a lost dispute: into the bank or cash ledger, off the receivable. */
export function chargebackRecoveryPosting(amountINR: number, into: Ref): DisputeRow[] {
	return [
		{ ledger: into, debitPaise: paise(amountINR) },
		{ ledger: { role: 'chargeback_receivable' }, creditPaise: paise(amountINR) },
	];
}

/** What can't be recovered, written off in full (GST included: no GST relief for bad debts). */
export function chargebackWriteOffPosting(amountINR: number): DisputeRow[] {
	return [
		{ ledger: { role: 'bad_debts' }, debitPaise: paise(amountINR) },
		{ ledger: { role: 'chargeback_receivable' }, creditPaise: paise(amountINR) },
	];
}

/** The rupees a dispute over part of a payment stands for: the same share of the payment's rupees. */
export function disputedShareINR(payment: { amount: number; amountINR: number }, disputedAmount: number): number {
	if (paise(disputedAmount) >= paise(payment.amount)) return payment.amountINR;
	return rupees(Math.round((paise(disputedAmount) / paise(payment.amount)) * paise(payment.amountINR)));
}
