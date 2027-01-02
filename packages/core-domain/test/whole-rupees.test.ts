import type { GiftCardLot } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { drawLots } from '../src/gift-cards/gift-card-rules';
import { creditNoteProblems, invoiceLeft, noteTotals } from '../src/invoicing/credit-note-rules';
import {
	closingInvoiceTotals,
	invoicesBefore,
	type InvoiceTotals,
	runningInvoiceTotals,
} from '../src/invoicing/tax-invoice-rules';
import { orderBalance } from '../src/orders/balance';
import { type MoneyNote, type OrderMoneyInput, orderMoney, orderSummary } from '../src/orders/order-money';
import { checkRequestAmount } from '../src/orders/payment-policies';
import {
	balanceTake,
	closingTotalPaise,
	runningTotalPaise,
	wholeRupeePaise,
	wholeRupees,
} from '../src/orders/whole-rupees';
import { walletTake } from '../src/wallet/wallet-rules';

/**
 * The truth table of the whole-rupee rule (owner, 19 Dec 2026; Order to Invoice brief, pictures 25 to 28): what a
 * buyer is asked to pay is a whole rupee, half up, the paise in a Round off row; an order from before the rule keeps
 * its paise; the last invoice of an order closes it to the rupee; a credit note follows its invoice; balances pay whole
 * rupees.
 */
const line = (lineTotalINR: number, quantity = 1, leftOut = 0, couponINR = 0) => ({
	lineTotalINR,
	quantity,
	couponINR,
	...(leftOut ? { leftOut: [{ quantity: leftOut }] } : {}),
});
const paid = (id: string, amountINR: number) => ({ id, amountINR, state: 'received' as const });
const base = (input: Partial<OrderMoneyInput>): OrderMoneyInput => ({
	cancelled: false,
	wholeRupees: true,
	lines: [],
	couponINR: 0,
	shippingINR: 0,
	payments: [],
	...input,
});
const note = (totalINR: number, refund: MoneyNote['refund'], extra: Partial<MoneyNote> = {}): MoneyNote => ({
	status: 'issued',
	undone: false,
	piecesCancelled: false,
	totalINR,
	refund,
	...extra,
});

describe('the rounding itself', () => {
	it('rounds under 50 paise down and 50 paise and over up, with the round off that takes it there', () => {
		const table: [number, number, number][] = [
			[1_784.25, 1_784, -0.25],
			[1_499.5, 1_500, 0.5],
			[441.49, 441, -0.49],
			[11_547.9, 11_548, 0.1],
			[1_795, 1_795, 0],
			[0.5, 1, 0.5],
			[0.49, 0, -0.49],
			[0, 0, 0],
			[10_000.005, 10_000, -0.01],
		];
		for (const [exact, total, roundOff] of table)
			expect([exact, wholeRupees(exact)]).toEqual([exact, { totalINR: total, roundOffINR: roundOff }]);
	});

	it('rounds a negative amount like its positive', () => {
		expect(wholeRupeePaise(-50)).toBe(-100);
		expect(wholeRupeePaise(-49)).toBe(-0);
		expect(wholeRupeePaise(149)).toBe(100);
		expect(wholeRupeePaise(150)).toBe(200);
	});
});

describe('an order placed under the rule', () => {
	// Pictures 25 to 28: ₹1,795 − ₹89.75 + ₹79 = ₹1,784.25, so 25 paise come off.
	const picture = base({ lines: [line(1_795, 1, 0, 89.75)], couponINR: 89.75, shippingINR: 79 });

	it('asks for a whole rupee and shows the paise as its round off', () => {
		const money = orderMoney(picture);
		expect([money.totalINR, money.roundOffINR, money.dueINR, money.worthINR]).toEqual([1_784, -0.25, 1_784, 1_784]);
		const settled = orderMoney({ ...picture, payments: [paid('p1', 1_784)] });
		expect([settled.dueINR, settled.toRefundINR, settled.owedBackINR]).toEqual([0, 0, 0]);
		expect(orderSummary(settled, false)).toMatchObject({ totalINR: 1_784, roundOffINR: -0.25, dueINR: 0 });
	});

	it('rounds up at 50 paise: picture 18, a credit order of ₹11,547.90', () => {
		const money = orderMoney(base({ lines: [line(11_547.9, 6)] }));
		expect([money.totalINR, money.roundOffINR, money.dueINR]).toEqual([11_548, 0.1, 11_548]);
	});

	it('shows no round off when the exact total is already whole', () => {
		const money = orderMoney(base({ lines: [line(2_100)], shippingINR: 79 }));
		expect([money.totalINR, money.roundOffINR]).toEqual([2_179, 0]);
		expect(orderSummary(money, false).roundOffINR).toBeUndefined();
	});

	it('leaves an order from before the rule exactly as it was, paise and all', () => {
		const old = orderMoney({ ...picture, wholeRupees: false, payments: [paid('p1', 1_784.25)] });
		expect([old.totalINR, old.roundOffINR, old.dueINR, old.worthINR]).toEqual([1_784.25, 0, 0, 1_784.25]);
		const plain = orderBalance({ lineTotalsINR: [1_795], couponINR: 89.75, shippingINR: 79, payments: [] });
		expect([plain.totalINR, plain.dueINR, plain.roundOffINR]).toEqual([1_784.25, 1_784.25, undefined]);
		const placed = orderBalance({
			lineTotalsINR: [1_795],
			couponINR: 89.75,
			shippingINR: 79,
			payments: [],
			wholeRupees: true,
		});
		expect([placed.totalINR, placed.dueINR, placed.roundOffINR]).toEqual([1_784, 1_784, -0.25]);
	});

	it('adds gift cards bought as they are: only the goods, coupons and delivery are rounded', () => {
		const money = orderMoney(base({ lines: [line(999.6)], giftCardsINR: 500 }));
		expect([money.totalINR, money.roundOffINR, money.invoicesINR]).toEqual([1_500, 0.4, 1_000]);
	});

	it('works the round off out again when a line is added to an open order', () => {
		const before = orderMoney(base({ lines: [line(100.25)] }));
		const after = orderMoney(base({ lines: [line(100.25), line(50.25)] }));
		expect([before.totalINR, before.roundOffINR]).toEqual([100, -0.25]);
		expect([after.totalINR, after.roundOffINR]).toEqual([151, 0.5]);
	});

	it('a cancelled order is worth nothing and owes back every rupee it took', () => {
		const money = orderMoney({ ...picture, cancelled: true, payments: [paid('p1', 1_784)] });
		expect([money.worthINR, money.owedBackINR, money.toRefundINR, money.dueINR]).toEqual([0, 1_784, 1_784, 0]);
	});
});

describe('pieces left out of a whole-rupee order', () => {
	it('holds whole rupees for the buyer: what was paid less what the order now comes to', () => {
		// ₹1,000.40 + ₹852.20 = ₹1,852.60, paid as ₹1,853. The second saree can't go.
		const money = orderMoney(base({ lines: [line(1_000.4), line(852.2, 1, 1)], payments: [paid('p1', 1_853)] }));
		expect(money).toMatchObject({
			totalINR: 1_853,
			leftOutINR: 852.2,
			worthINR: 1_000,
			invoicesINR: 1_000,
			roundOffINR: -0.4,
			heldINR: 853,
			owedBackINR: 853,
			toRefundINR: 0,
			dueINR: 0,
		});
	});

	it('never holds a paisa more or less than is owed back, whichever way the two roundings fall', () => {
		// Every pair of paise: the kept piece's and the left-out piece's.
		for (let kept = 0; kept < 100; kept += 7)
			for (let left = 0; left < 100; left += 3) {
				const exact = 1_000 + kept / 100 + 500 + left / 100;
				const total = wholeRupees(exact).totalINR;
				const money = orderMoney(
					base({
						lines: [line(1_000 + kept / 100), line(500 + left / 100, 1, 1)],
						payments: [paid('p1', total)],
					}),
				);
				expect([kept, left, money.heldINR, money.toRefundINR, money.dueINR]).toEqual([
					kept,
					left,
					total - money.worthINR,
					0,
					0,
				]);
				expect(Number.isInteger(money.heldINR)).toBe(true);
				expect(Number.isInteger(money.worthINR)).toBe(true);
			}
	});

	it('part of a line left out: the round off is the order as it now stands', () => {
		// Three sarees at ₹633.45 with a coupon of ₹100.35 on the line; one left out.
		const money = orderMoney(
			base({ lines: [line(1_900.35, 3, 1, 100.35)], couponINR: 100.35, payments: [paid('p1', 1_800)] }),
		);
		// What stays: ₹1,800.00 − ₹600.00 = ₹1,200.00.
		expect([money.totalINR, money.leftOutINR, money.worthINR, money.heldINR, money.roundOffINR]).toEqual([
			1_800, 600, 1_200, 600, 0,
		]);
	});
});

describe('the tax invoices of a whole-rupee order', () => {
	const totals = (exactINR: number): InvoiceTotals => ({
		taxableINR: exactINR,
		cgstINR: 0,
		sgstINR: 0,
		igstINR: 0,
		shippingINR: 0,
		...wholeRupees(exactINR),
	});

	/** The order's invoices as they are made, one place after another, each from its exact amount. */
	const issueAll = (exactINR: readonly number[]): InvoiceTotals[] => {
		const issued: InvoiceTotals[] = [];
		for (const exact of exactINR) issued.push(runningInvoiceTotals(totals(exact), issued));
		return issued;
	};
	const sumOf = (invoices: readonly InvoiceTotals[]) => invoices.reduce((sum, row) => sum + row.totalINR, 0);
	/** Checks one order in paise: its invoices add up to what it asks, each a whole rupee with a round off under ₹1. */
	const holds = (places: readonly number[]): string | null => {
		let exact = 0;
		let stated = 0;
		for (const paise of places) {
			const total = runningTotalPaise(paise, { exactPaise: exact, totalPaise: stated });
			if (total % 100 !== 0 || total < 0 || Math.abs(total - paise) >= 100) return `${places} gives ${total}`;
			exact += paise;
			stated += total;
		}
		return stated === wholeRupeePaise(exact) ? null : `${places} add up to ${stated}`;
	};

	it('four places of ₹1,000.25 and three of ₹1,000.48: ₹4,002 paid, ₹4,002 invoiced', () => {
		const invoices = issueAll([1_000.25, 1_000.48, 1_000.48, 1_000.48]);
		expect(invoices.map((row) => [row.totalINR, row.roundOffINR])).toEqual([
			[1_000, -0.25],
			[1_001, 0.52],
			[1_000, -0.48],
			[1_001, 0.52],
		]);
		const order = orderMoney(base({ lines: [line(1_000.25), line(1_000.48), line(1_000.48), line(1_000.48)] }));
		expect([order.totalINR, sumOf(invoices)]).toEqual([4_002, 4_002]);
	});

	it('adds up to what the order asks from 1 to 6 places, with every round off under a rupee', () => {
		const wrong: string[] = [];
		const check = (places: readonly number[]) => {
			const problem = holds(places);
			if (problem && wrong.length < 5) wrong.push(problem);
		};
		// Every paisa of one, two and three places.
		for (let a = 0; a < 100; a += 1) {
			check([100_000 + a]);
			for (let b = 0; b < 100; b += 1) {
				check([100_000 + a, 50_000 + b]);
				for (let c = 0; c < 100; c += 1) check([100_000 + a, 50_000 + b, 20_000 + c]);
			}
		}
		// Four to six places: the paise around every turn of the rounding, in every order.
		const turns = [0, 1, 25, 48, 49, 50, 51, 52, 75, 99];
		const deeper = (places: number[], left: number) => {
			if (places.length >= 4) check(places);
			if (left) for (const paise of turns) deeper([...places, 100_000 + paise], left - 1);
		};
		deeper([], 6);
		expect(wrong).toEqual([]);
	});

	it('a place that sends almost nothing never gets a negative invoice', () => {
		expect(issueAll([999.99, 0.01, 0.6]).map((row) => row.totalINR)).toEqual([1_000, 0, 1]);
		expect(runningTotalPaise(10, { exactPaise: 10_000, totalPaise: 10_200 })).toBe(0);
	});

	it('matches the order money rule with a coupon, delivery on the first invoice, and part of a line left out', () => {
		// Two sarees at ₹50.005 each (₹100.01), one left out; ₹633.45 less a coupon of ₹31.67; ₹79 delivery.
		const lines = [line(100.01, 2, 1), line(633.45, 1, 0, 31.67), line(1_000.48)];
		const order = orderMoney(base({ lines, couponINR: 31.67, shippingINR: 79 }));
		// What stays of the first line is the line less the left-out share, as the rule takes it (₹50.01 of ₹100.01).
		const invoices = issueAll([50 + 79, 601.78, 1_000.48]);
		expect(sumOf(invoices)).toBe(order.invoicesINR);
		expect(invoices.every((row) => Math.abs(row.roundOffINR) < 1)).toBe(true);
	});

	it('takes the invoices before it at what they really state, so an order begun by the older rule still closes', () => {
		// Two places rounded by themselves (₹100 each of ₹100.49); the third puts the sum right.
		const alone = [wholeRupees(100.49), wholeRupees(100.49)];
		expect(invoicesBefore(alone)).toEqual({ exactPaise: 20_098, totalPaise: 20_000 });
		const third = runningInvoiceTotals(totals(100.49), alone);
		expect(200 + third.totalINR).toBe(orderMoney(base({ lines: Array(3).fill(line(100.49)) })).totalINR);
	});

	it('a credit note that takes all of any such invoice still ends it at nothing', () => {
		for (const row of issueAll([1_000.25, 1_000.48, 1_000.48, 1_000.48, 99.99, 0.51])) {
			const exact = Math.round((row.totalINR - row.roundOffINR) * 100);
			if (row.totalINR > 0) expect(closingTotalPaise(exact, row.totalINR * 100)).toBe(row.totalINR * 100);
		}
	});

	it('one invoice comes to the order’s own total', () => {
		const order = orderMoney(base({ lines: [line(1_795, 1, 0, 89.75)], couponINR: 89.75, shippingINR: 79 }));
		const invoice = closingInvoiceTotals(totals(1_784.25), order.invoicesINR);
		expect([invoice.totalINR, invoice.roundOffINR]).toEqual([1_784, -0.25]);
	});

	it('the second invoice’s round off takes the difference, always under a rupee', () => {
		const table: [number, number, number, number, number][] = [
			// first place, second place, first invoice, second invoice, its round off
			[100.49, 100.49, 100, 101, 0.51],
			[100.5, 100.5, 101, 100, -0.5],
			[100.25, 100.25, 100, 101, 0.75],
			[2_100, 1_800, 2_100, 1_800, 0],
			[999.99, 0.01, 1_000, 0, -0.01],
		];
		for (const [a, b, first, second, roundOff] of table) {
			const order = orderMoney(base({ lines: [line(a), line(b)] }));
			const one = closingInvoiceTotals(totals(a), null);
			// The last row leaves nothing for the second invoice: no figure to close to, so it rounds by itself.
			const closeTo = Math.round(order.invoicesINR * 100 - one.totalINR * 100) / 100;
			const two = closingInvoiceTotals(totals(b), closeTo);
			expect([a, b, one.totalINR, two.totalINR, two.roundOffINR]).toEqual([a, b, first, second, roundOff]);
			if (second > 0) expect(one.totalINR + two.totalINR).toBe(order.totalINR);
		}
	});

	it('never moves an invoice by more than a rupee, and leaves any other invoice to round itself', () => {
		expect(closingInvoiceTotals(totals(100.49), 103).totalINR).toBe(100);
		expect(closingInvoiceTotals(totals(100.49), 98).totalINR).toBe(100);
		expect(closingInvoiceTotals(totals(100.49), 101.5).totalINR).toBe(100);
		expect(closingInvoiceTotals(totals(100.49), null)).toMatchObject({ totalINR: 100, roundOffINR: -0.49 });
		expect(closingTotalPaise(10_049, 10_100)).toBe(10_100);
		expect(closingTotalPaise(10_049, 10_200)).toBe(10_000);
		expect(closingTotalPaise(10_049, 0)).toBe(10_000);
	});

	it('pieces cancelled after their invoice: the order stays equal to its papers to the rupee', () => {
		// Two places, ₹100.49 each (two sarees of ₹50.245 at the first): ₹200.98, paid as ₹201. One saree of the first
		// place is cancelled after its invoice (₹100) on a credit note of ₹50 (its lines come to ₹50.25).
		const cancelled = note(50, 'due', { piecesCancelled: true, exactINR: 50.25 });
		const money = orderMoney(
			base({ lines: [line(50.24), line(100.49)], payments: [paid('p1', 201)], creditNotes: [cancelled] }),
		);
		// Invoices must come to ₹201 together (the first is ₹100, so the second closes at ₹101); less the note: ₹151.
		expect([money.invoicesINR, money.worthINR, money.owedBackINR, money.notesRefundableINR]).toEqual([
			201, 151, 50, 50,
		]);
		expect([money.toRefundINR, money.dueINR]).toEqual([0, 0]);
		const refunded = orderMoney(
			base({
				lines: [line(50.24), line(100.49)],
				payments: [paid('p1', 201)],
				creditNotes: [{ ...cancelled, refund: 'paid' }],
			}),
		);
		expect([refunded.goneBackINR, refunded.owedBackINR, refunded.dueINR]).toEqual([50, 0, 0]);
	});

	it('a return’s credit note lowers the order by the note’s own whole-rupee total', () => {
		const money = orderMoney(
			base({ lines: [line(100.49), line(100.49)], payments: [paid('p1', 201)], creditNotes: [note(100, 'due')] }),
		);
		expect([money.worthINR, money.owedBackINR, money.notesRefundableINR, money.toRefundINR]).toEqual([
			101, 100, 100, 0,
		]);
	});
});

describe('a credit note follows its invoice (OS-15)', () => {
	const lines = (...exact: number[]) =>
		exact.map((taxableINR) => ({ taxableINR, cgstINR: 0, sgstINR: 0, igstINR: 0 }));

	it('rounds its own total when it takes only part of the invoice', () => {
		expect(noteTotals(lines(50.25))).toMatchObject({ totalINR: 50, roundOffINR: -0.25 });
		const left = invoiceLeft({ totalINR: 100, roundOffINR: -0.5 }, []);
		expect(left).toEqual({ leftINR: 100, leftExactINR: 100.5, before: { exactPaise: 0, totalPaise: 0 } });
		expect(noteTotals(lines(50.25), left)).toMatchObject({ totalINR: 50, roundOffINR: -0.25 });
	});

	it('takes exactly what is left when it takes everything, whichever way the invoice was rounded', () => {
		// An invoice whose round off was moved to close its order: lines ₹100.50, total ₹100.
		const down = invoiceLeft({ totalINR: 100, roundOffINR: -0.5 }, []);
		expect(noteTotals(lines(100.5), down)).toMatchObject({ totalINR: 100, roundOffINR: -0.5 });
		// Lines ₹100.49, total ₹101.
		const up = invoiceLeft({ totalINR: 101, roundOffINR: 0.51 }, []);
		expect(noteTotals(lines(100.49), up)).toMatchObject({ totalINR: 101, roundOffINR: 0.51 });
		// In two notes: the first rounds itself, the second takes the rest. Together: the invoice, to the rupee.
		const first = noteTotals(lines(50.25), down);
		const rest = invoiceLeft({ totalINR: 100, roundOffINR: -0.5 }, [first]);
		expect(rest).toEqual({ leftINR: 50, leftExactINR: 50.25, before: { exactPaise: 5_025, totalPaise: 5_000 } });
		const second = noteTotals(lines(50.25), rest);
		expect([first.totalINR, second.totalINR, second.roundOffINR]).toEqual([50, 50, -0.25]);
	});

	it('never states more than the invoice has left', () => {
		// ₹100.60 on an invoice of ₹201 (two pieces of ₹100.60, rounded down by its closing): a first note of ₹101,
		// then the second may only state the ₹100 left.
		const invoice = { totalINR: 201, roundOffINR: -0.2 };
		const first = noteTotals(lines(100.6), invoiceLeft(invoice, []));
		const second = noteTotals(lines(100.6), invoiceLeft(invoice, [first]));
		expect([first.totalINR, second.totalINR]).toEqual([101, 100]);
	});

	it('rounds the running total of its notes, never each one alone', () => {
		// Ten pieces of ₹499.60, one by one: each alone was ₹500, ₹4 more than the invoice of ₹4,996 in the end.
		const invoice = { totalINR: 4_996, roundOffINR: 0 };
		const notes: ReturnType<typeof noteTotals>[] = [];
		for (let piece = 0; piece < 10; piece += 1) notes.push(noteTotals(lines(499.6), invoiceLeft(invoice, notes)));
		expect(notes.map((note) => note.totalINR)).toEqual([500, 499, 500, 499, 500, 500, 499, 500, 499, 500]);
		expect(notes.every((note) => Math.abs(note.roundOffINR) < 1)).toBe(true);
		expect(notes.reduce((sum, note) => sum + note.totalINR, 0)).toBe(4_996);
	});

	it('puts right in its own Round off what the notes before it had rounded alone', () => {
		// Three notes of an earlier release, each rounded alone to ₹500, stand as they were issued: ₹1,500 for ₹1,498.80.
		const invoice = { totalINR: 4_996, roundOffINR: 0 };
		const alone = [1, 2, 3].map(() => noteTotals(lines(499.6)));
		expect(alone.map((note) => note.totalINR)).toEqual([500, 500, 500]);
		const next = noteTotals(lines(499.6), invoiceLeft(invoice, alone));
		expect(next).toMatchObject({ taxableINR: 499.6, totalINR: 498, roundOffINR: -1.6 });
		// The rest of the pieces together: all that the invoice states less all its notes.
		const rest = noteTotals(lines(2_997.6), invoiceLeft(invoice, [...alone, next]));
		expect(rest).toMatchObject({ totalINR: 2_998, roundOffINR: 0.4 });
	});

	it('a draft for more than is left says what was asked, until it is refused', () => {
		const invoice = { totalINR: 14_040, roundOffINR: 0 };
		const left = invoiceLeft(invoice, [{ totalINR: 9_000, roundOffINR: 0 }]);
		expect(noteTotals(lines(9_000), left)).toMatchObject({ totalINR: 9_000, roundOffINR: 0 });
		expect(noteTotals(lines(5_040), left)).toMatchObject({ totalINR: 5_040, roundOffINR: 0 });
	});

	it('states nothing for pieces of ₹0, and nothing once its papers gave everything back', () => {
		const invoice = { totalINR: 1, roundOffINR: -0.2 };
		const some = { totalINR: 1, roundOffINR: 0.4 };
		expect(noteTotals(lines(0), invoiceLeft(invoice, [some]))).toMatchObject({ totalINR: 0, roundOffINR: 0 });
		expect(noteTotals(lines(0.6), invoiceLeft(invoice, [some]))).toMatchObject({ totalINR: 0, roundOffINR: -0.6 });
		// Papers that state more than their invoice leave nothing, never less than nothing.
		const more = { totalINR: 2, roundOffINR: 0.9 };
		expect(noteTotals(lines(0.1), invoiceLeft(invoice, [more]))).toMatchObject({ totalINR: 0, roundOffINR: -0.1 });
	});

	it('an invoice rounded down can be credited in full, and a note for more than was invoiced is still refused', () => {
		// Picture 25's order on one invoice: lines ₹1,784.25, total ₹1,784.
		const invoice = { totalINR: 1_784, roundOffINR: -0.25, lines: [{ lineId: 'a', quantity: 1 }] };
		const input = {
			invoice: invoice as never,
			creditedINR: 0,
			creditedExactINR: 0,
			creditedPieces: new Map<string, number>(),
			kind: 'not_sent' as const,
		};
		const whole = [{ lineId: 'a', quantity: 1, totalINR: 1_784.25, delivery: false }];
		expect(creditNoteProblems({ ...input, lines: whole })).toEqual([]);
		expect(noteTotals(lines(1_784.25), invoiceLeft(invoice, []))).toMatchObject({ totalINR: 1_784 });
		const more = [{ lineId: 'a', quantity: 1, totalINR: 1_784.26, delivery: false }];
		expect(creditNoteProblems({ ...input, lines: more })).toEqual(['more_than_invoiced']);
		// Without the exact figures the check is the stated one, as before.
		const { creditedExactINR: _exact, ...stated } = input;
		expect(creditNoteProblems({ ...stated, lines: whole })).toEqual(['more_than_invoiced']);
	});
});

describe('balances pay whole rupees', () => {
	it('a wallet or held money takes all that is due when it covers it, else its whole rupees', () => {
		const table: [number, number, number][] = [
			[120.37, 441, 120],
			[500, 441, 441],
			[441, 441, 441],
			[500.37, 441.25, 441.25],
			[0.9, 10, 0],
			[0, 441, 0],
			[-5, 441, 0],
			[100, -1, 0],
		];
		for (const [balance, due, takes] of table) {
			expect([balance, due, walletTake(balance, due)]).toEqual([balance, due, takes]);
			expect(balanceTake(balance, due)).toBe(takes);
		}
	});

	const today = '2026-12-23';
	const lot = (id: string, leftINR: number, kind: GiftCardLot['kind'] = 'loaded', expiresOn = '2027-06-30') =>
		({
			id,
			cardId: 'gc_1',
			customerId: 'cus_1',
			kind,
			amountINR: 5_000,
			leftINR,
			expiresOn,
			addedOn: '2026-01-12',
			why: { rule: 'validity', months: 12 },
			source: { orderId: null, orderNumber: null, document: null },
			lapsedOn: null,
			reminded: [],
			createdAt: '2026-01-12T05:00:00.000Z',
		}) as GiftCardLot;
	const drawn = (lots: GiftCardLot[], duePaise: number, promoCap = duePaise) =>
		drawLots(lots, duePaise, today, promoCap).map((draw) => [draw.lot.id, draw.paise]);

	it('gift card money that cannot cover the order is taken in whole rupees; its paise stay on the lot', () => {
		expect(drawn([lot('a', 120.37)], 44_100)).toEqual([['a', 12_000]]);
		expect(drawn([lot('a', 50.5, 'loaded', '2027-01-01'), lot('b', 60.75)], 44_100)).toEqual([
			['a', 5_050],
			['b', 6_050],
		]);
		expect(drawn([lot('a', 50.9, 'loaded', '2027-01-01'), lot('b', 0.3)], 44_100)).toEqual([
			['a', 5_090],
			['b', 10],
		]);
		// The paise to leave are more than the last lot holds: they come off the one before too.
		expect(drawn([lot('a', 50.9, 'loaded', '2027-01-01'), lot('b', 0.05)], 44_100)).toEqual([['a', 5_000]]);
	});

	it('gift card money that covers the order takes exactly what is due', () => {
		expect(drawn([lot('a', 500.37)], 44_100)).toEqual([['a', 44_100]]);
		expect(drawn([lot('a', 400.5, 'loaded', '2027-01-01'), lot('b', 100.75)], 44_100)).toEqual([
			['a', 40_050],
			['b', 4_050],
		]);
	});

	it('promotional money is a discount in whole rupees, so the total after it stays whole', () => {
		const promo = lot('promo', 100.5, 'promotional', '2026-12-31');
		// Alone, and not covering: ₹100 of it.
		expect(drawn([promo], 44_100)).toEqual([['promo', 10_000]]);
		// With sold money behind it: ₹100 off, and the sold money pays the rest in full.
		expect(drawn([promo, lot('a', 500)], 44_100)).toEqual([
			['promo', 10_000],
			['a', 34_100],
		]);
		// Capped by the goods (₹80.40 of goods after coupons): ₹80 of it.
		expect(drawn([promo, lot('a', 500)], 44_100, 8_040)).toEqual([
			['promo', 8_000],
			['a', 36_100],
		]);
	});
});

describe('a payment link', () => {
	const balance = (dueINR: number) =>
		orderBalance({ lineTotalsINR: [dueINR], couponINR: 0, shippingINR: 0, payments: [] });

	it('asks for whole rupees, or for all that is due as it is', () => {
		expect(checkRequestAmount(balance(1_784), 500)).toBeNull();
		expect(checkRequestAmount(balance(1_784), 1_784)).toBeNull();
		expect(checkRequestAmount(balance(1_784), 500.5)).toBe('wholeRupees');
		expect(checkRequestAmount(balance(1_784), 1_785)).toBe('moreThanDue');
		expect(checkRequestAmount(balance(0), 1)).toBe('nothingDue');
		// An order from before the rule, with paise due: all of it may be asked; a part is whole rupees.
		expect(checkRequestAmount(balance(441.25), 441.25)).toBeNull();
		expect(checkRequestAmount(balance(441.25), 200.5)).toBe('wholeRupees');
		expect(checkRequestAmount(balance(441.25), 200)).toBeNull();
		// The rest of a link the wallet part-paid is the system's, not typed.
		expect(checkRequestAmount(balance(441.25), 200.5, false)).toBeNull();
	});
});
