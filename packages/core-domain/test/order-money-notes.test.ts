import { describe, expect, it } from 'vitest';

import {
	type MoneyNote,
	type OrderMoneyInput,
	noteRefundableINR,
	orderMoney,
	orderSummary,
} from '../src/orders/order-money';

/**
 * The truth table of credit notes and the money they really gave back. A note first lowers what the buyer owes; its
 * refund gives back at most what was received above the order's worth, and only that is counted afterwards.
 *
 * One order of ₹10,000 in every row: never paid, part paid (₹8,000), paid in full, paid ahead (₹12,000), with one note,
 * two notes, a note after a part refund, and a debit note after each way the money can go back.
 */
const TOTAL = 10_000;
const FIRST = 4_000;
const SECOND = 3_000;

type Way = 'money' | 'set_off' | 'account';
/** Ways that take the money away for good, whatever happens to the note later; `account` keeps it with the buyer's account. */
const WAYS: readonly Way[] = ['money', 'set_off', 'account'];

const order = (receivedINR: number, creditNotes: readonly MoneyNote[] = [], more: Partial<OrderMoneyInput> = {}) =>
	orderMoney({
		cancelled: false,
		lines: [{ lineTotalINR: TOTAL, quantity: 4 }],
		couponINR: 0,
		shippingINR: 0,
		payments: receivedINR ? [{ id: 'p1', amountINR: receivedINR, state: 'received' }] : [],
		creditNotes,
		...more,
	});

const issued = (totalINR: number): MoneyNote => ({
	status: 'issued',
	undone: false,
	piecesCancelled: false,
	totalINR,
	refund: 'due',
});

/** The note's refund, for what the rule lets it give back; a note with nothing to give stays as it is. */
function refunded(note: MoneyNote, amountINR: number, way: Way = 'money'): MoneyNote {
	if (!amountINR) return note;
	return {
		...note,
		refund: way === 'account' ? 'kept' : 'paid',
		gaveBackINR: way === 'account' ? 0 : amountINR,
		onAccountINR: way === 'account' ? amountINR : 0,
	};
}
const undone = (note: MoneyNote): MoneyNote => ({ ...note, undone: true });

describe('credit notes and what they gave back: the truth table', () => {
	/** received → what the first note may give back, then the second after it, and what is due with neither refunded. */
	const rows = [
		{ paid: 'never paid', received: 0, first: 0, second: 0, dueAfterFirst: 6_000, dueAfterBoth: 3_000 },
		{ paid: 'part paid', received: 8_000, first: 2_000, second: 3_000, dueAfterFirst: 0, dueAfterBoth: 0 },
		{ paid: 'fully paid', received: 10_000, first: 4_000, second: 3_000, dueAfterFirst: 0, dueAfterBoth: 0 },
		{ paid: 'paid ahead', received: 12_000, first: 4_000, second: 3_000, dueAfterFirst: 0, dueAfterBoth: 0 },
	] as const;

	for (const row of rows) {
		for (const way of WAYS) {
			it(`${row.paid}, one note, given back by ${way}`, () => {
				const before = order(row.received, [issued(FIRST)]);
				expect(noteRefundableINR(before, FIRST)).toBe(row.first);
				expect(before.dueINR).toBe(row.dueAfterFirst);
				const after = order(row.received, [refunded(issued(FIRST), row.first, way)]);
				expect(after.goneBackINR).toBe(row.first);
				expect(after.dueINR).toBe(row.dueAfterFirst);
				// Money paid ahead is still to refund; the note took only its own.
				expect(after.toRefundINR).toBe(Math.max(0, row.received - TOTAL));
			});

			it(`${row.paid}, a second note after the first was given back by ${way}`, () => {
				const first = refunded(issued(FIRST), row.first, way);
				const before = order(row.received, [first, issued(SECOND)]);
				expect(noteRefundableINR(before, SECOND)).toBe(row.second);
				const after = order(row.received, [first, refunded(issued(SECOND), row.second, way)]);
				expect(after.goneBackINR).toBe(row.first + row.second);
				expect(after.dueINR).toBe(row.dueAfterBoth);
				expect(after.toRefundINR).toBe(Math.max(0, row.received - TOTAL));
			});

			it(`${row.paid}, a debit note after the money went back by ${way}`, () => {
				const note = undone(refunded(issued(FIRST), row.first, way));
				const after = order(row.received, [note]);
				// The order is worth its full price again; what left it stays counted, what stood on the account returns.
				const left = way === 'account' ? 0 : row.first;
				expect(after.worthINR).toBe(TOTAL);
				expect(after.goneBackINR).toBe(left);
				expect(after.dueINR).toBe(Math.max(0, TOTAL - (row.received - left)));
				expect(after.toRefundINR).toBe(Math.max(0, row.received - TOTAL - left));
			});
		}

		it(`${row.paid}, a debit note with nothing given back`, () => {
			const after = order(row.received, [undone(issued(FIRST))]);
			expect(after.goneBackINR).toBe(0);
			expect(after.dueINR).toBe(Math.max(0, TOTAL - row.received));
		});
	}

	it('a second return on a part-paid order gives back its whole note (₹14,040 with ₹2,000 paid by cheque that failed)', () => {
		const three = (creditNotes: readonly MoneyNote[]) =>
			order(12_040, creditNotes, { lines: [{ lineTotalINR: 14_040, quantity: 3 }] });
		expect(noteRefundableINR(three([issued(4_680)]), 4_680)).toBe(2_680);
		expect(noteRefundableINR(three([refunded(issued(4_680), 2_680), issued(4_680)]), 4_680)).toBe(4_680);
	});

	it('money paid by mistake after a part refund is to refund, never taken for the note’s', () => {
		const note = refunded(issued(FIRST), 2_000);
		expect(order(8_000, [note]).toRefundINR).toBe(0);
		expect(order(9_000, [note]).toRefundINR).toBe(1_000);
	});

	it('a note given back in two steps: the rest is what is left of the note, never its whole total again', () => {
		// ₹1,500 of the ₹4,000 set off against another order; the rest still due.
		const part: MoneyNote = { ...issued(FIRST), gaveBackINR: 1_500 };
		const before = order(TOTAL, [part]);
		expect(before).toMatchObject({ goneBackINR: 1_500, onItsWayINR: 2_500, notesRefundableINR: 2_500, dueINR: 0 });
		expect(noteRefundableINR(before, FIRST - 1_500)).toBe(2_500);
		// Paid ahead by ₹2,000 as well: the note waits for its own rest only, and the ₹2,000 has no document yet.
		expect(order(12_000, [part])).toMatchObject({ notesRefundableINR: 2_500, toRefundINR: 2_000 });
	});

	it('a refund saved before its amount was kept reads as it did: up to the note’s total, never more than was over', () => {
		const old: MoneyNote = { ...issued(FIRST), refund: 'paid' };
		expect(order(TOTAL, [old])).toMatchObject({ goneBackINR: 4_000, dueINR: 0, toRefundINR: 0 });
		expect(order(8_000, [old])).toMatchObject({ goneBackINR: 2_000, dueINR: 0, toRefundINR: 0 });
		expect(order(0, [{ ...old, refund: 'kept' }])).toMatchObject({ goneBackINR: 0, dueINR: 6_000 });
		expect(order(8_000, [undone(old)])).toMatchObject({ goneBackINR: 0, dueINR: 2_000 });
	});

	it('is the business account’s own arithmetic: bought, less paid, less notes in force, plus what went back', () => {
		for (const received of [0, 3_500, 8_000, 10_000, 12_000])
			for (const way of WAYS)
				for (const firstUndone of [false, true]) {
					const firstBack = noteRefundableINR(order(received, [issued(FIRST)]), FIRST);
					const first = refunded(issued(FIRST), firstBack, way);
					const one = firstUndone ? undone(first) : first;
					const secondBack = noteRefundableINR(order(received, [one, issued(SECOND)]), SECOND);
					const money = order(received, [one, refunded(issued(SECOND), secondBack, way)]);
					const left = (firstUndone && way === 'account' ? 0 : firstBack) + secondBack;
					const account = TOTAL - received - (firstUndone ? 0 : FIRST) - SECOND + left;
					expect(money.dueINR - money.owedBackINR).toBe(account);
					expect(Math.min(money.dueINR, money.owedBackINR)).toBe(0);
				}
	});

	it('on a cancelled order what the notes gave back has gone, and the rest is owed back', () => {
		const note = { ...refunded(issued(FIRST), 4_000), piecesCancelled: true };
		expect(order(TOTAL, [note], { cancelled: true })).toMatchObject({
			worthINR: 0,
			goneBackINR: 4_000,
			owedBackINR: 6_000,
			toRefundINR: 6_000,
		});
	});

	it('the order keeps what its waiting notes may give back, 0 when they only lowered what is owed', () => {
		const summary = (received: number, notes: readonly MoneyNote[]) => orderSummary(order(received, notes), false);
		expect(summary(0, [issued(FIRST)])).toMatchObject({ notesDueINR: 0, dueINR: 6_000 });
		expect(summary(8_000, [issued(FIRST)])).toMatchObject({ notesDueINR: 2_000 });
		expect(summary(8_000, [refunded(issued(FIRST), 2_000)])).not.toHaveProperty('notesDueINR');
		expect(summary(8_000, [])).not.toHaveProperty('notesDueINR');
	});

	it('what another note of the order is sending now is not offered twice', () => {
		const money = order(8_000, [issued(FIRST), issued(SECOND)]);
		const each = noteRefundableINR(money, SECOND);
		expect(each).toBeGreaterThan(0);
		expect(noteRefundableINR(money, SECOND, each)).toBe(Math.min(SECOND, money.owedBackINR - each));
		expect(noteRefundableINR(money, SECOND, money.owedBackINR)).toBe(0);
	});
});
