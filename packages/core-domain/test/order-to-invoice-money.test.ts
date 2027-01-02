import { describe, expect, it } from 'vitest';

import {
	creditNotePosting,
	deliveryBackLine,
	moneyTakenBefore,
	noteTotals,
	notSentLines,
	piecesGoneBefore,
	restockCost,
	takesPiecesOffOrder,
} from '../src/invoicing/credit-note-rules';
import { splitTax } from '../src/invoicing/tax-invoice-rules';
import { holdLeftPaise, holdReleasePaise, invoiceOnAccount } from '../src/orders/account-hold';
import { noteMoney, orderMoney } from '../src/orders/order-money';
import {
	dispatchWay,
	invoicedPieces,
	lineDecided,
	noteLines,
	noteNothingToInvoice,
	orderBrought,
	sameParcelPossible,
	swapsShort,
	undecidedLines,
} from '../src/orders/stock-out-notes';

/**
 * Order to Invoice, the money and the "once" rules of the audit verdict's server findings (23 Dec 2026): a line is
 * invoiced once (OS-05), made-to-order lines are on the note (OS-02), a note with nothing to invoice (OS-06), a swap
 * needs a spare (OS-12), the credit note for pieces invoiced and never sent (OS-03, OS-04), and the business account of
 * an order on account (OS-09). Amounts are worked through by hand in each case.
 */

/** A tax invoice of 2 sarees at ₹2,100 each and ₹100 delivery, 5% GST inside the State: ₹4,300. */
const saree = (lineId: string, quantity: number, eachINR: number) => ({
	lineId,
	sku: `ST-${lineId}`,
	title: 'Cream Kalamkari Print Saree',
	hsn: '5407',
	quantity,
	unit: 'PCS' as const,
	unitPriceINR: eachINR,
	ratePercent: 5,
	...splitTax(eachINR * quantity, 5, false),
});
const invoiceOf = (lines: ReturnType<typeof saree>[], deliveryINR: number) => {
	const delivery = deliveryINR ? splitTax(deliveryINR, 5, false) : null;
	const sum = (field: 'taxableINR' | 'cgstINR' | 'sgstINR' | 'igstINR') =>
		Math.round([...lines, ...(delivery ? [delivery] : [])].reduce((total, row) => total + row[field] * 100, 0)) /
		100;
	return {
		lines,
		shippingINR: deliveryINR,
		taxableINR: sum('taxableINR'),
		cgstINR: sum('cgstINR'),
		sgstINR: sum('sgstINR'),
		igstINR: sum('igstINR'),
		totalINR: lines.reduce((total, row) => total + row.totalINR, 0) + deliveryINR,
	};
};
const none = new Map<string, never>();

describe('OS-03, OS-04: the credit note for pieces invoiced and never sent', () => {
	const invoice = invoiceOf([saree('a', 2, 2_100)], 100);

	it('the whole invoice before anything left: every piece and the delivery, to the rupee, goods back at cost', () => {
		const lines = notSentLines(invoice, [{ lineId: 'a', quantity: 2, unitCostINR: 900, sold: true }], none, none, {
			credit: true,
		});
		expect(
			lines.map((l) => [l.lineId, l.quantity, l.totalINR, l.outcome, l.unitCostINR, l.piecesCancelled]),
		).toEqual([
			['a', 2, 4_200, 'restock', 900, 2],
			['delivery', 1, 100, null, null, undefined],
		]);
		const totals = noteTotals(lines);
		// The note takes back exactly what the invoice charged, tax head by tax head.
		expect(totals).toMatchObject({
			taxableINR: invoice.taxableINR,
			cgstINR: invoice.cgstINR,
			sgstINR: invoice.sgstINR,
			totalINR: 4_300,
		});
		// 2 pieces at their recorded cost of ₹900: ₹1,800 back into Stock in hand, out of Cost of goods sold.
		expect(restockCost(lines)).toBe(1_800);
		const posting = creditNotePosting({ totals, restockCostINR: restockCost(lines), commercial: false });
		expect(posting).toContainEqual({ role: 'stock_in_hand', debitPaise: 180_000 });
		expect(posting).toContainEqual({ role: 'cost_of_goods_sold', creditPaise: 180_000 });
		expect(posting).toContainEqual({ role: 'debtors_control', creditPaise: 430_000 });
		const debit = posting.reduce((sum, row) => sum + (row.debitPaise ?? 0), 0);
		const credit = posting.reduce((sum, row) => sum + (row.creditPaise ?? 0), 0);
		expect(debit).toBe(credit);
	});

	it('one waiting piece after a parcel left: half the line, no delivery', () => {
		const lines = notSentLines(invoice, [{ lineId: 'a', quantity: 1, unitCostINR: 900, sold: true }], none, none, {
			credit: false,
		});
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({ quantity: 1, totalINR: 2_100, outcome: 'restock', piecesCancelled: 1 });
		expect(restockCost(lines)).toBe(900);
	});

	it('the second piece after the first was credited takes exactly what is left of the line', () => {
		const first = notSentLines(invoice, [{ lineId: 'a', quantity: 1, unitCostINR: 900, sold: true }], none, none, {
			credit: false,
		});
		const before = [{ kind: 'not_sent' as const, lines: first }];
		const second = notSentLines(
			invoice,
			[{ lineId: 'a', quantity: 1, unitCostINR: 900, sold: true }],
			piecesGoneBefore(before),
			moneyTakenBefore(before),
			{ credit: false },
		);
		const total = (rows: typeof first, field: 'totalINR' | 'taxableINR') =>
			rows.reduce((sum, row) => sum + row[field], 0);
		expect(total(first, 'totalINR') + total(second, 'totalINR')).toBe(4_200);
		expect(total(first, 'taxableINR') + total(second, 'taxableINR')).toBeCloseTo(
			invoice.lines.reduce((sum, row) => sum + row.taxableINR, 0),
			2,
		);
	});

	it('a piece an older invoice billed before its parcel was sold moves no stock (the cancel lets go of it)', () => {
		const lines = notSentLines(invoice, [{ lineId: 'a', quantity: 2, unitCostINR: 900, sold: false }], none, none, {
			credit: true,
		});
		expect(lines[0]).toMatchObject({ outcome: null, unitCostINR: null, totalINR: 4_200 });
		expect(restockCost(lines)).toBe(0);
	});

	it('delivery: none billed, or some of it credited before, makes no delivery line', () => {
		expect(deliveryBackLine(invoiceOf([saree('a', 2, 2_100)], 0))).toBeNull();
		expect(deliveryBackLine(invoice, 40)).toBeNull();
		expect(deliveryBackLine(invoice)).toMatchObject({ totalINR: 100, ratePercent: 5, delivery: true });
	});

	it('the order money rule: a cancelled, invoiced order owes its note back and nothing else', () => {
		const note = { status: 'issued', kind: 'not_sent', reason: 'x', debitNoteId: null, totalINR: 4_300, lines: [] };
		expect(takesPiecesOffOrder(note as never)).toBe(true);
		const input = {
			cancelled: true,
			lines: [{ lineTotalINR: 4_200, quantity: 2 }],
			couponINR: 0,
			shippingINR: 100,
			payments: [{ id: 'pay_1', amountINR: 4_300, state: 'received' as const }],
		};
		// Issued, its refund still due: all ₹4,300 is on its way back on the note; no voucher is owed beside it.
		const due = orderMoney({
			...input,
			creditNotes: [noteMoney({ ...note, refund: { status: 'due' } } as never)],
		});
		expect(due).toMatchObject({ worthINR: 0, receivedINR: 4_300, onItsWayINR: 4_300, toRefundINR: 0, dueINR: 0 });
		// Refunded from the note: gone back, nothing owed.
		const paid = orderMoney({
			...input,
			creditNotes: [noteMoney({ ...note, refund: { status: 'paid' } } as never)],
		});
		expect(paid).toMatchObject({ goneBackINR: 4_300, onItsWayINR: 0, owedBackINR: 0, toRefundINR: 0 });
	});

	it('the order money rule: a waiting piece cancelled after a parcel left is never taken off twice', () => {
		// 3 sarees at ₹2,100 paid ₹6,300; one waiting piece cancelled: the line shrinks to 2, a ₹2,100 note is issued.
		const note = { status: 'issued', kind: 'not_sent', reason: 'x', debitNoteId: null, totalINR: 2_100, lines: [] };
		const money = orderMoney({
			cancelled: false,
			lines: [{ lineTotalINR: 4_200, quantity: 2 }],
			couponINR: 0,
			shippingINR: 0,
			payments: [{ id: 'pay_1', amountINR: 6_300, state: 'received' as const }],
			creditNotes: [noteMoney({ ...note, refund: { status: 'due' } } as never)],
		});
		expect(money).toMatchObject({
			worthINR: 4_200,
			creditedINR: 0,
			onItsWayINR: 2_100,
			toRefundINR: 0,
			dueINR: 0,
			heldINR: 0,
		});
	});
});

describe('OS-09: an order on account is charged from its invoices; its own row is a hold', () => {
	const hold = (amountINR: number, id = 'led_1') => ({
		id,
		kind: 'orderOnAccount' as const,
		amountINR,
		documentType: 'order',
		documentId: 'ord_1',
		reversalOf: null,
	});
	const release = (amountINR: number, id: string) => ({ ...hold(-amountINR, id), kind: 'orderHoldRelease' as const });

	it('three sarees on credit, one left out: the account ends at the invoice, not the order', () => {
		// Order ₹9,000 on account. The one invoice bills 2 sarees, ₹6,000; it is the last (every piece decided).
		const rows = [hold(9_000)];
		expect(holdLeftPaise(rows, 'ord_1')).toBe(900_000);
		const step = invoiceOnAccount({ holdLeftPaise: 900_000, invoiceTotalINR: 6_000, allDecided: true });
		expect(step).toEqual({ releaseINR: 9_000, chargeINR: 6_000 });
		// The account: +9,000 hold −9,000 let go +6,000 invoice = ₹6,000 owed (was ₹9,000).
		expect(9_000 - step.releaseINR + step.chargeINR).toBe(6_000);
	});

	it('two places: each invoice lets go of its own total, the last of what is left', () => {
		// ₹9,000 order: place A invoices ₹3,000 while B is still checking; B then invoices ₹3,000 and leaves one out.
		const first = invoiceOnAccount({ holdLeftPaise: 900_000, invoiceTotalINR: 3_000, allDecided: false });
		expect(first).toEqual({ releaseINR: 3_000, chargeINR: 3_000 });
		const rows = [hold(9_000), release(3_000, 'led_hold_ti_a')];
		expect(holdLeftPaise(rows, 'ord_1')).toBe(600_000);
		const last = invoiceOnAccount({ holdLeftPaise: 600_000, invoiceTotalINR: 3_000, allDecided: true });
		expect(last).toEqual({ releaseINR: 6_000, chargeINR: 3_000 });
		// Between the two the buyer's credit used is ₹6,000 still held + ₹3,000 invoiced = the order's ₹9,000; after, ₹6,000.
		expect(9_000 - first.releaseINR + first.chargeINR).toBe(9_000);
		expect(9_000 - first.releaseINR + first.chargeINR - last.releaseINR + last.chargeINR).toBe(6_000);
	});

	it('an invoice rounded above what is held lets go of no more than is held', () => {
		// Order ₹1,799.60 on account; its invoice is ₹1,800 (whole rupees).
		expect(holdReleasePaise({ holdLeftPaise: 179_960, invoicePaise: 180_000, allDecided: false })).toBe(179_960);
	});

	it('a cancel lets go of what is left; an older whole reversal already let go of everything', () => {
		expect(holdReleasePaise({ holdLeftPaise: 600_000, allDecided: true })).toBe(600_000);
		const reversed = [hold(9_000), { ...hold(-9_000, 'led_2'), kind: 'reversal' as const, reversalOf: 'led_1' }];
		expect(holdLeftPaise(reversed, 'ord_1')).toBe(0);
		// Rows of other documents, and the order's receipts, never count.
		expect(
			holdLeftPaise(
				[
					hold(9_000),
					{ ...hold(-2_000, 'led_r'), kind: 'receipt' as const, documentType: 'receipt', documentId: 'rc_1' },
					{ ...hold(4_000, 'led_o'), documentId: 'ord_2' },
				],
				'ord_1',
			),
		).toBe(900_000);
	});
});

describe('OS-05, OS-02, OS-06, OS-12: a line is decided once', () => {
	const line = (lineId: string, quantity: number, extra: object = {}) => ({
		lineId,
		productId: `p_${lineId}`,
		quantity,
		role: 'product' as const,
		...extra,
	});
	const order = {
		shipsFromLocationId: 'loc_bar',
		lines: [
			line('saree', 2),
			line('blouse', 1, { madeToOrder: true }),
			line('set', 1, { role: 'bundle' }),
			line('mad', 1, { fromLocationId: 'loc_mad' }),
		],
	} as never;

	it('a place’s note lists every physical line going from it, a made-to-order one too, and never a decided one', () => {
		expect(noteLines(order, 'loc_bar').map((l) => l.lineId)).toEqual(['saree', 'blouse']);
		const invoiced = invoicedPieces([
			{ status: 'issued', lines: [{ lineId: 'saree', quantity: 2 }] },
			{ status: 'cancelled', lines: [{ lineId: 'blouse', quantity: 1 }] },
		]);
		expect([...invoiced]).toEqual([['saree', 2]]);
		expect(noteLines(order, 'loc_bar', invoiced).map((l) => l.lineId)).toEqual(['blouse']);
		expect(undecidedLines(order, invoiced).map((l) => l.lineId)).toEqual(['blouse', 'mad']);
		// Left out whole on a closed note: decided, with no invoice.
		expect(lineDecided({ lineId: 'x', quantity: 2, leftOut: [{ quantity: 2 }] } as never, new Map())).toBe(true);
		expect(lineDecided({ lineId: 'x', quantity: 2, leftOut: [{ quantity: 1 }] } as never, new Map())).toBe(false);
	});

	it('brought its buyer a product unless every piece of it was left out; a set goes by its pieces', () => {
		const line = (productId: string, quantity: number, out = 0, over: object = {}) => ({
			lineId: productId,
			productId,
			role: 'product',
			parentLineId: null,
			quantity,
			leftOut: out ? [{ quantity: out }] : [],
			...over,
		});
		const piece = (productId: string, out: number) =>
			line(productId, 1, out, { role: 'piece', parentLineId: 'set' });
		const brought = (productId: string, ...lines: object[]) => orderBrought(lines as never, productId);
		expect(brought('saree', line('saree', 1))).toBe(true);
		expect(brought('saree', line('saree', 2, 1))).toBe(true);
		expect(brought('saree', line('saree', 2, 2), line('blouse', 1))).toBe(false);
		// The same product on two lines, one of them left out.
		expect(brought('saree', line('saree', 1, 1), line('saree', 1))).toBe(true);
		expect(brought('stole', line('saree', 1))).toBe(false);
		const set = line('set', 1, 0, { role: 'bundle' });
		expect(brought('set', set, piece('saree', 1), piece('blouse', 0))).toBe(true);
		expect(brought('set', set, piece('saree', 1), piece('blouse', 1), line('stole', 1))).toBe(false);
	});

	it('a parcel’s piece: sold on its invoice, the older way only when it was never on a note, else refused', () => {
		const invoiced = new Map([['saree', 2]]);
		const notes = [{ rows: [{ lineId: 'saree' }, { lineId: 'blouse' }] }] as never;
		expect(dispatchWay({ lineId: 'saree' }, invoiced, notes)).toBe('invoiced');
		expect(dispatchWay({ lineId: 'blouse' }, invoiced, notes)).toBe('refused');
		expect(dispatchWay({ lineId: 'mad' }, invoiced, notes)).toBe('at_dispatch');
		expect(dispatchWay({ lineId: 'mad' }, invoiced, [])).toBe('at_dispatch');
	});

	it('a note with nothing to invoice: every row left out; one swap still sends a piece', () => {
		const out = {
			check: 'cant_go' as const,
			reason: 'damaged' as const,
			comment: '',
			outcome: 'leave_out' as const,
		};
		expect(noteNothingToInvoice([out, out])).toBe(true);
		expect(noteNothingToInvoice([out, { ...out, outcome: 'swap' }])).toBe(false);
		expect(noteNothingToInvoice([out, { ...out, check: 'unchecked', reason: null }])).toBe(false);
		expect(noteNothingToInvoice([out, { ...out, check: 'good', reason: null, outcome: null }])).toBe(false);
	});

	it('swaps need a free spare for every piece swapped', () => {
		const swap = (variantId: string) => ({
			variantId,
			quantity: 1,
			check: 'cant_go' as const,
			outcome: 'swap' as const,
		});
		const rows = [swap('v_a'), swap('v_a'), swap('v_b'), { ...swap('v_c'), outcome: 'leave_out' as const }];
		const free = new Map([
			['v_a', 1],
			['v_b', 1],
		]);
		expect(swapsShort(rows, (variantId) => free.get(variantId) ?? 0)).toEqual([{ variantId: 'v_a', short: 1 }]);
		expect(swapsShort(rows, () => 2)).toEqual([]);
		expect(swapsShort(rows, () => -1)).toEqual([
			{ variantId: 'v_a', short: 2 },
			{ variantId: 'v_b', short: 1 },
		]);
	});
});

describe('OS-22: free delivery "in the same parcel" is the server\'s to give', () => {
	const home = { line1: '10 Sample Street', city: 'Kolkata', postalCode: '700016', countryCode: 'IN' };

	it('only while the first order has pieces in no parcel and both go to the same address', () => {
		// ₹150 delivery on the new order is waived only in the first row.
		expect(sameParcelPossible({ waitingPieces: 2, firstDelivery: home, newDelivery: { ...home } })).toBe(true);
		expect(
			sameParcelPossible({
				waitingPieces: 1,
				firstDelivery: home,
				newDelivery: { ...home, line1: ' 10  sample street ', city: 'KOLKATA' },
			}),
		).toBe(true);
		expect(sameParcelPossible({ waitingPieces: 0, firstDelivery: home, newDelivery: home })).toBe(false);
		expect(
			sameParcelPossible({
				waitingPieces: 2,
				firstDelivery: home,
				newDelivery: { ...home, postalCode: '700124' },
			}),
		).toBe(false);
		expect(sameParcelPossible({ waitingPieces: 2, firstDelivery: null, newDelivery: home })).toBe(false);
	});
});
