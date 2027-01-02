import { describe, expect, it } from 'vitest';

import {
	caseAnswered,
	casesToldTwice,
	casesWaiting,
	chargebackRecoveryPosting,
	chargebackWriteOffPosting,
	disputableLeft,
	DISPUTE_LEDGERS,
	disputedShareINR,
	disputedWithWaiting,
	disputeLostPosting,
	disputeOpenPosting,
	disputeWonPosting,
	lostSplit,
	standingDispute,
} from '../src/disputes/dispute-rules';

/** Payment disputes and chargebacks (30 Nov 2026): the three stages' books. */

const money = { role: 'gateway_clearing' };
const total = (rows: { debitPaise?: number; creditPaise?: number }[]) =>
	rows.reduce((sum, row) => sum + (row.debitPaise ?? 0) - (row.creditPaise ?? 0), 0);

describe('the cases of one payment (audit A-44)', () => {
	const case_ = (status: 'draft' | 'open' | 'won' | 'lost', amount = 40, paymentId = 'pay_1') => ({
		status,
		amount,
		paymentId,
	});

	it('finds the one still to be decided, a draft or an open one, and none of another payment', () => {
		expect(standingDispute([case_('won'), case_('draft')], 'pay_1')).toEqual(case_('draft'));
		expect(standingDispute([case_('lost'), case_('open')], 'pay_1')).toEqual(case_('open'));
		expect(standingDispute([case_('won'), case_('lost'), case_('open', 40, 'pay_2')], 'pay_1')).toBeUndefined();
	});

	it('leaves what lost cases have not taken of the payment, never less than nothing', () => {
		const payment = { id: 'pay_1', amount: 100.1 };
		expect(disputableLeft(payment, [])).toBe(100.1);
		expect(disputableLeft(payment, [case_('lost', 40.05), case_('won'), case_('lost', 60, 'pay_2')])).toBe(60.05);
		expect(disputableLeft(payment, [case_('lost', 60), case_('lost', 60)])).toBe(0);
	});

	it('keeps a case about another part waiting, and one chargeback told twice as the one it is', () => {
		const told = (caseId: string, amount: number) => ({ caseId, amount }) as never;
		const reversal = told('REV-1', 40);
		const other = told('PP-D-2', 15.55);
		const otherCases = [reversal, other, told('REV-2', 15.55), told('PP-D-3', 20)];
		expect(casesWaiting({ amount: 40 })).toEqual([]);
		expect(casesWaiting({ amount: 40, otherCases: [reversal] })).toEqual([]);
		expect(casesWaiting({ amount: 40, otherCases })).toEqual([other, told('PP-D-3', 20)]);
		expect(disputedWithWaiting({ amount: 40, otherCases: [reversal] })).toBe(40);
		expect(disputedWithWaiting({ amount: 40, otherCases })).toBe(75.55);
		expect(casesToldTwice({ amount: 40 })).toEqual([]);
		expect(casesToldTwice({ amount: 40, otherCases })).toEqual([reversal]);
		// A draft for less than the gateway named, as lost cases left no more: the same chargeback is known by what it named.
		expect(casesWaiting({ amount: 25, reportedAmount: 40, otherCases: [reversal] })).toEqual([]);
		expect(casesToldTwice({ amount: 25, reportedAmount: 40, otherCases: [reversal] })).toEqual([reversal]);
	});
});

describe('what a gateway says of a case we may know already', () => {
	const told = (caseId: string, over: Record<string, unknown> = {}) =>
		({ caseId, kind: 'dispute', currency: 'GBP', amount: 40, gatewayReason: 'NOT_RECEIVED', ...over }) as never;
	const record = (caseId: string, status: string, over: Record<string, unknown> = {}) =>
		({ caseId, status, ...over }) as never;
	const discarded = record('PP-D-1', 'discarded', { discards: [told('PP-D-1'), told('REV-1')] });

	it('is answered by the case’s own record unless staff discarded it, whatever is said of it now', () => {
		expect(caseAnswered([], told('PP-D-1'))).toBeUndefined();
		for (const status of ['draft', 'open', 'won', 'lost']) {
			const own = record('PP-D-1', status);
			expect(caseAnswered([record('PP-D-9', 'won'), own], told('PP-D-1', { amount: 90 }))).toBe(own);
		}
	});

	it('is answered by the record of a discarded case when it says the same again, also of a number discarded with it', () => {
		expect(caseAnswered([discarded], told('PP-D-1'))).toBe(discarded);
		expect(caseAnswered([discarded], told('REV-1'))).toBe(discarded);
	});

	it('is news when it names another amount, currency, kind or reason', () => {
		const news = [
			{ amount: 40.01 },
			{ currency: 'USD' },
			{ kind: 'chargeback' },
			{ gatewayReason: 'UNAUTHORISED' },
		];
		for (const over of news) {
			expect(caseAnswered([discarded], told('PP-D-1', over))).toBeUndefined();
			expect(caseAnswered([discarded], told('REV-1', over))).toBeUndefined();
		}
		// Discarded again: what was said both times is answered.
		const again = record('PP-D-1', 'discarded', { discards: [told('PP-D-1'), told('PP-D-1', { amount: 60 })] });
		expect(caseAnswered([again], told('PP-D-1', { amount: 60 }))).toBe(again);
		expect(caseAnswered([again], told('PP-D-1'))).toBe(again);
	});

	it('waits on the case that stands, and counts as answered once that one is decided', () => {
		const otherCases = [told('PP-D-1', { amount: 60 })];
		const noted = (status: string) => record('PP-D-2', status, { otherCases });
		for (const status of ['draft', 'open']) {
			const standing = noted(status);
			expect(caseAnswered([discarded, standing], told('PP-D-1', { amount: 75 }))).toBe(standing);
		}
		const closed = noted('won');
		expect(caseAnswered([discarded, closed], told('PP-D-1', { amount: 60 }))).toBe(closed);
		expect(caseAnswered([discarded, closed], told('PP-D-1', { amount: 75 }))).toBeUndefined();
	});

	it('a case only noted on another one: known by a decided one as before, new when that one was discarded', () => {
		const otherCases = [told('REV-9')];
		const lost = record('PP-D-3', 'lost', { otherCases });
		expect(caseAnswered([lost], told('REV-9', { amount: 75 }))).toBe(lost);
		const gone = record('PP-D-3', 'discarded', { otherCases, discards: [told('PP-D-3')] });
		expect(caseAnswered([gone], told('REV-9'))).toBe(gone);
		expect(caseAnswered([gone], told('REV-9', { amount: 75 }))).toBeUndefined();
	});
});

describe('a dispute’s books', () => {
	it('adds the three ledgers in their agreed groups', () => {
		expect(DISPUTE_LEDGERS.map((l) => [l.key, l.groupKey])).toEqual([
			['gateway_dispute_held', 'current_assets'],
			['chargeback_receivable', 'sundry_debtors'],
			['bad_debts', 'indirect_expenses'],
		]);
	});

	it('opens: the rupees taken into the hold, the fee an expense with GST only when there is any', () => {
		const open = disputeOpenPosting({ heldINR: 10_300, money, feeINR: 1_250, feeGstINR: 225 });
		expect(open).toEqual([
			{ ledger: { role: 'gateway_dispute_held' }, debitPaise: 1_030_000 },
			{ ledger: money, creditPaise: 1_030_000 },
			{ ledger: { role: 'gateway_charges' }, debitPaise: 125_000 },
			{ ledger: { role: 'input_igst' }, debitPaise: 22_500 },
			{ ledger: money, creditPaise: 147_500 },
		]);
		expect(total(open)).toBe(0);
		expect(disputeOpenPosting({ heldINR: 100, money, feeINR: 0, feeGstINR: 0 })).toHaveLength(2);
		expect(disputeOpenPosting({ heldINR: 100, money, feeINR: 0, feeGstINR: 18 }).map((r) => r.ledger)).toEqual([
			{ role: 'gateway_dispute_held' },
			money,
			{ role: 'input_igst' },
			money,
		]);
	});

	it('closes won: the money back out of the hold, a gap to Exchange gain or loss, a refunded fee reversed', () => {
		const loss = disputeWonPosting({
			heldINR: 10_300,
			backINR: 10_100,
			money,
			feeBackINR: 1_250,
			feeGstBackINR: 0,
		});
		expect(loss).toEqual([
			{ ledger: money, debitPaise: 1_010_000 },
			{ ledger: { role: 'gateway_dispute_held' }, creditPaise: 1_030_000 },
			{ ledger: { role: 'exchange_difference' }, debitPaise: 20_000 },
			{ ledger: { role: 'gateway_charges' }, creditPaise: 125_000 },
			{ ledger: money, debitPaise: 125_000 },
		]);
		expect(total(loss)).toBe(0);
		const gain = disputeWonPosting({ heldINR: 10_000, backINR: 10_050, money, feeBackINR: 0, feeGstBackINR: 0 });
		expect(gain.at(-1)).toEqual({ ledger: { role: 'exchange_difference' }, creditPaise: 5_000 });
		expect(total(gain)).toBe(0);
		expect(disputeWonPosting({ heldINR: 100, backINR: 100, money, feeBackINR: 0, feeGstBackINR: 0 })).toHaveLength(
			2,
		);
	});

	it('closes lost: the wallet first, then the advance, then a credit note, the rest owed by the customer', () => {
		expect(lostSplit({ owedINR: 10_000, walletLeftINR: 3_000, advanceINR: 0, creditNoteINR: 0 })).toEqual({
			walletINR: 3_000,
			advanceINR: 0,
			creditNoteINR: 0,
			receivableINR: 7_000,
		});
		expect(lostSplit({ owedINR: 10_000, walletLeftINR: 0, advanceINR: 10_000, creditNoteINR: 0 })).toEqual({
			walletINR: 0,
			advanceINR: 10_000,
			creditNoteINR: 0,
			receivableINR: 0,
		});
		expect(lostSplit({ owedINR: 5_000, walletLeftINR: 9_000, advanceINR: 1_000, creditNoteINR: 4_000 })).toEqual({
			walletINR: 5_000,
			advanceINR: 0,
			creditNoteINR: 0,
			receivableINR: 0,
		});
		expect(
			lostSplit({ owedINR: 5_000, walletLeftINR: -1, advanceINR: 0, creditNoteINR: 5_000 }).creditNoteINR,
		).toBe(5_000);
		const rows = disputeLostPosting({
			heldINR: 10_300,
			split: { walletINR: 3_000, advanceINR: 0, creditNoteINR: 2_000, receivableINR: 5_000 },
			walletLedger: { id: 'led_wallet' },
		});
		expect(rows).toEqual([
			{ ledger: { id: 'led_wallet' }, debitPaise: 300_000 },
			{ ledger: { role: 'debtors_control' }, debitPaise: 200_000 },
			{ ledger: { role: 'chargeback_receivable' }, debitPaise: 500_000 },
			{ ledger: { role: 'gateway_dispute_held' }, creditPaise: 1_030_000 },
			{ ledger: { role: 'exchange_difference' }, debitPaise: 30_000 },
		]);
		expect(total(rows)).toBe(0);
		const advance = disputeLostPosting({
			heldINR: 9_900,
			split: { walletINR: 0, advanceINR: 10_000, creditNoteINR: 0, receivableINR: 0 },
			walletLedger: { id: 'led_wallet' },
		});
		expect(advance[0]).toEqual({ ledger: { role: 'customer_advances' }, debitPaise: 1_000_000 });
		expect(total(advance)).toBe(0);
	});

	it('recovers from the customer and writes off what can’t be, both off the receivable', () => {
		expect(chargebackRecoveryPosting(2_500, { id: 'led_hdfc' })).toEqual([
			{ ledger: { id: 'led_hdfc' }, debitPaise: 250_000 },
			{ ledger: { role: 'chargeback_receivable' }, creditPaise: 250_000 },
		]);
		expect(chargebackWriteOffPosting(4_500)).toEqual([
			{ ledger: { role: 'bad_debts' }, debitPaise: 450_000 },
			{ ledger: { role: 'chargeback_receivable' }, creditPaise: 450_000 },
		]);
	});

	it('counts a dispute over part of a payment as the same share of its rupees', () => {
		const payment = { amount: 100, amountINR: 10_600 };
		expect(disputedShareINR(payment, 100)).toBe(10_600);
		expect(disputedShareINR(payment, 120)).toBe(10_600);
		expect(disputedShareINR(payment, 25)).toBe(2_650);
	});
});
