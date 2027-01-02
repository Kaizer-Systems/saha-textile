import type { TaxInvoiceLine } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	CREDIT_NOTE_GST_BORNE,
	creditLinesFor,
	creditNoteCancelAllowed,
	creditNotePosting,
	creditNoteProblems,
	creditNoteStands,
	deliveryBackLine,
	debitNotePosting,
	inputTaxHalves,
	isCommercialNote,
	noteGstINR,
	inputTaxReversalPosting,
	keepsPieces,
	keptPieceLines,
	linesByWhatIsLeft,
	linesOverTheirInvoice,
	moneyTakenBefore,
	oppositePosting,
	writeOffInputTax,
	deliveryShareLine,
	extraChargeLine,
	NOTE_DELIVERY_SAC,
	notePromoBack,
	noteTotals,
	partOfInvoice,
	partOfInvoiceLine,
	PIECES_CANCELLED_REASON,
	piecesGoneBefore,
	priceAdjustmentLines,
	restockCost,
	returnTaken,
	returnWindow,
	samePieces,
} from '../src/invoicing/credit-note-rules';
import { missingRoles } from '../src/ledger/roles';
import { PAPER_KINDS } from '../src/orders/numbering';
import { FIRST_USE_ROLES } from '../src/templates/first-use-roles';

const line = (patch: Partial<TaxInvoiceLine> = {}): TaxInvoiceLine => ({
	lineId: 'a',
	sku: 'BAN-3',
	title: 'Banarasi Silk Saree',
	hsn: '5007',
	quantity: 3,
	unit: 'PCS',
	unitPriceINR: 4_680,
	ratePercent: 5,
	taxableINR: 13_371.43,
	cgstINR: 334.28,
	sgstINR: 334.29,
	igstINR: 0,
	totalINR: 14_040,
	...patch,
});

// The s.34(2) limit is RS-GST rule data now (owner lock 12 Dec 2026): core `gst-law.ts`, tested in gst-law.test.ts.
describe('credit note dates (D4)', () => {
	it('opens the return window for N days after delivery, and not before delivery', () => {
		expect(returnWindow('2026-11-21', 7, '2026-11-28')).toEqual({ ends: '2026-11-28', open: true });
		expect(returnWindow('2026-11-21', 7, '2026-11-29')).toEqual({ ends: '2026-11-28', open: false });
		expect(returnWindow(null, 7, '2026-11-29')).toEqual({ ends: null, open: false });
	});
});

describe('what a part of an invoice line is worth', () => {
	/** 2.3 m of cloth at ₹175.55 a metre: ₹403.77, which the invoice rounds to ₹17.56 a tenth. */
	const cloth = line({ unit: 'MTR', quantity: 23, unitPriceINR: 17.56, totalINR: 403.77 });

	it('is its share of the line’s own total, not its rounded unit price times what comes back', () => {
		expect(partOfInvoiceLine(cloth, 23)).toBe(403.77);
		expect(partOfInvoiceLine(cloth, 10)).toBe(175.55);
		expect(partOfInvoiceLine(cloth, 0)).toBe(0);
		// 25 m: ₹4,388.75, where ₹17.56 a tenth made ₹4,390.
		expect(partOfInvoiceLine({ quantity: 250, totalINR: 4_388.75 }, 250)).toBe(4_388.75);
	});

	it('is what the credit note for that part gives back, for every part', () => {
		for (const sold of [cloth, line(), line({ quantity: 7, unitPriceINR: 142.86, totalINR: 1_000 })])
			for (let quantity = 1; quantity <= sold.quantity; quantity += 1)
				expect(partOfInvoiceLine(sold, quantity)).toBe(
					creditLinesFor([sold], [{ lineId: 'a', quantity }])[0]?.totalINR,
				);
	});

	it('adds up over the lines that came back', () => {
		const lines = [cloth, line({ lineId: 'b' }), line({ lineId: 'c' })];
		const back = [
			{ lineId: 'a', quantity: 10 },
			{ lineId: 'b', quantity: 1 },
		];
		expect(partOfInvoice(lines, back)).toBe(4_855.55);
		expect(partOfInvoice(lines, [])).toBe(0);
	});
});

describe('credit note lines from the invoice (B4, B10, B7.3)', () => {
	it('gives back a part line’s share, and the last pieces exactly what is left of the line', () => {
		const invoice = [line()];
		const first = creditLinesFor(invoice, [{ lineId: 'a', quantity: 1, outcome: 'restock', unitCostINR: 3_120 }]);
		expect(first[0]).toMatchObject({
			quantity: 1,
			taxableINR: 4_457.14,
			cgstINR: 111.43,
			totalINR: 4_680,
			outcome: 'restock',
		});
		const rest = creditLinesFor(
			invoice,
			[{ lineId: 'a', quantity: 2 }],
			new Map([['a', 1]]),
			moneyTakenBefore([{ lines: first }]),
		);
		expect(rest[0]).toMatchObject({
			quantity: 2,
			taxableINR: 8_914.29,
			sgstINR: 222.86,
			totalINR: 9_360,
			outcome: null,
		});
		expect(first[0]!.taxableINR + rest[0]!.taxableINR).toBeCloseTo(13_371.43, 2);
		expect(
			creditLinesFor(invoice, [
				{ lineId: 'zz', quantity: 1 },
				{ lineId: 'a', quantity: 0 },
			]),
		).toEqual([]);
	});

	it('credits only what is left of a line after earlier notes, price adjustments included (V-21)', () => {
		const invoice = [line()];
		// A ₹300 price adjustment on the line, as a note's line (its tax taken out at 5%).
		const lowered = [
			{ ...line(), taxableINR: 285.71, cgstINR: 7.14, sgstINR: 7.15, totalINR: 300, delivery: false },
		];
		const taken = moneyTakenBefore([{ lines: [...lowered, deliveryShareLine({ shippingINR: 0 })] }]);
		expect(taken.get('a')).toEqual({ taxableINR: 285.71, cgstINR: 7.14, sgstINR: 7.15, igstINR: 0, totalINR: 300 });
		expect(taken.has('delivery')).toBe(false);
		// One of three pieces: a third of what is left; then the last two take the rest, to the paisa.
		const first = creditLinesFor(invoice, [{ lineId: 'a', quantity: 1 }], new Map(), taken);
		expect(first[0]).toMatchObject({ taxableINR: 4_361.91, cgstINR: 109.05, sgstINR: 109.04, totalINR: 4_580 });
		const after = moneyTakenBefore([{ lines: lowered }, { lines: first }]);
		const rest = creditLinesFor(invoice, [{ lineId: 'a', quantity: 2 }], new Map([['a', 1]]), after);
		expect(rest[0]).toMatchObject({ taxableINR: 8_723.81, cgstINR: 218.09, sgstINR: 218.1, totalINR: 9_160 });
		// Tax head by tax head the three notes add up to the invoice line exactly.
		const sum = (field: 'taxableINR' | 'sgstINR') =>
			Math.round((lowered[0]![field] + first[0]![field] + rest[0]![field]) * 100) / 100;
		expect([sum('taxableINR'), sum('sgstINR')]).toEqual([13_371.43, 334.29]);
		expect(300 + first[0]!.totalINR + rest[0]!.totalINR).toBe(line().totalINR);
		// A line given back in full already has nothing left, never less than nothing.
		const all = moneyTakenBefore([{ lines: [{ ...lowered[0]!, taxableINR: 20_000, totalINR: 21_000 }] }]);
		expect(creditLinesFor(invoice, [{ lineId: 'a', quantity: 3 }], new Map(), all)[0]).toMatchObject({
			taxableINR: 0,
			totalINR: 0,
		});
	});

	it('takes the tax out of a price adjustment at the line’s own rate, and skips lines not lowered', () => {
		const lowered = priceAdjustmentLines(
			[
				line({ quantity: 1, taxableINR: 4_457.14, cgstINR: 111.43, sgstINR: 111.43, totalINR: 4_680 }),
				line({ lineId: 'b' }),
			],
			[
				{ lineId: 'a', lowerByINR: 500 },
				{ lineId: 'b', lowerByINR: 0 },
				{ lineId: 'x', lowerByINR: 100 },
			],
		);
		expect(lowered).toHaveLength(1);
		// Audit F-13: CGST and SGST are the same figure; the value takes the odd paisa.
		expect(lowered[0]).toMatchObject({
			taxableINR: 476.2,
			cgstINR: 11.9,
			sgstINR: 11.9,
			totalINR: 500,
			unitPriceINR: 500,
		});
	});

	it('adds a delivery share of nothing, saying why', () => {
		expect(deliveryShareLine({ shippingINR: 0 })).toMatchObject({
			hsn: NOTE_DELIVERY_SAC,
			totalINR: 0,
			note: 'free_delivery',
			delivery: true,
		});
		expect(deliveryShareLine({ shippingINR: 105 }).note).toBe('waits_for_ca');
	});

	it('adds up to the rupee, rounding either way', () => {
		expect(noteTotals([{ taxableINR: 476.19, cgstINR: 11.9, sgstINR: 11.91, igstINR: 0 }])).toEqual({
			taxableINR: 476.19,
			cgstINR: 11.9,
			sgstINR: 11.91,
			igstINR: 0,
			roundOffINR: 0,
			totalINR: 500,
		});
		expect(noteTotals([{ taxableINR: 100.4, cgstINR: 0, sgstINR: 0, igstINR: 0 }]).roundOffINR).toBe(-0.4);
		expect(noteTotals([{ taxableINR: 100.6, cgstINR: 0, sgstINR: 0, igstINR: 0 }]).roundOffINR).toBe(0.4);
	});
});

describe('a faulty or wrong piece the buyer keeps (owner, 30 Nov Q8)', () => {
	const none = new Map<string, number>();
	const kept = (quantity: number, gone = none, taken = moneyTakenBefore([])) =>
		keptPieceLines([line()], [{ lineId: 'a', quantity }], gone, taken);

	it('gives back exactly what was invoiced for the piece, and says how many the buyer keeps', () => {
		const lines = kept(1);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({
			quantity: 1,
			piecesKept: 1,
			taxableINR: 4_457.14,
			totalINR: 4_680,
			outcome: null,
			delivery: false,
		});
		expect(keepsPieces({ lines })).toBe(true);
		expect(keepsPieces({ lines: [{}] })).toBe(false);
		expect(kept(3)[0]).toMatchObject({ piecesKept: 3, totalINR: 14_040 });
	});

	it('takes an earlier price cut off, and counts the piece as gone for every later note', () => {
		const cut = {
			kind: 'price_adjustment' as const,
			lines: priceAdjustmentLines([line()], [{ lineId: 'a', lowerByINR: 300 }]),
		};
		expect(kept(3, piecesGoneBefore([cut]), moneyTakenBefore([cut]))[0]?.totalINR).toBe(13_740);
		const first = { kind: 'price_adjustment' as const, lines: kept(1) };
		expect([...piecesGoneBefore([first])]).toEqual([['a', 1]]);
		// The two pieces left take the rest of the line, never a share of what already went back.
		expect(kept(2, piecesGoneBefore([first]), moneyTakenBefore([first]))[0]?.totalINR).toBe(9_360);
	});
});

describe('what a credit note may give back', () => {
	const base = {
		invoice: { totalINR: 14_040, lines: [line()] },
		creditedINR: 0,
		creditedPieces: new Map<string, number>(),
		kind: 'goods_returned' as const,
	};
	const goods = (quantity: number, totalINR: number) => ({ lineId: 'a', quantity, totalINR, delivery: false });

	it('accepts pieces and money still left on the invoice', () => {
		expect(creditNoteProblems({ ...base, lines: [goods(1, 4_680), { ...goods(1, 0), delivery: true }] })).toEqual(
			[],
		);
	});

	it('refuses nothing to give back, more than invoiced, and more pieces than left', () => {
		expect(creditNoteProblems({ ...base, lines: [{ ...goods(1, 0), delivery: true }] })).toEqual([
			'nothing_to_credit',
		]);
		expect(
			creditNoteProblems({
				...base,
				lines: [goods(2, 9_360)],
				creditedINR: 9_360,
				creditedPieces: new Map([['a', 2]]),
			}),
		).toEqual(['more_than_invoiced', 'too_many_pieces']);
		expect(
			creditNoteProblems({ ...base, lines: [{ lineId: 'gone', quantity: 1, totalINR: 1, delivery: false }] }),
		).toEqual(['too_many_pieces']);
	});

	it('takes pieces a discount paid in full for ₹0, and none whose price was given back', () => {
		const free = { ...base, invoice: { totalINR: 0, lines: [line({ totalINR: 0 })] } };
		const nothing = { ...goods(1, 0), delivery: true };
		expect(creditNoteProblems({ ...free, lines: [goods(1, 0), nothing] })).toEqual([]);
		for (const kind of ['undelivered', 'lost_in_transit', 'not_sent'] as const)
			expect(creditNoteProblems({ ...free, kind, lines: [goods(1, 0)] })).toEqual([]);
		// Their amount can't tell that they were credited before: their number does.
		const before = { creditedPieces: new Map([['a', 3]]) };
		expect(creditNoteProblems({ ...free, ...before, lines: [goods(1, 0)] })).toEqual(['too_many_pieces']);
		// A price can't be agreed lower than ₹0, and the delivery alone is no goods.
		expect(creditNoteProblems({ ...free, kind: 'price_adjustment', lines: [goods(1, 0)] })).toEqual([
			'nothing_to_credit',
		]);
		expect(creditNoteProblems({ ...free, lines: [nothing] })).toEqual(['nothing_to_credit']);
		// On the invoice it cost money, and earlier notes gave all of it back.
		expect(creditNoteProblems({ ...base, creditedINR: 14_040, lines: [goods(1, 0)] })).toEqual([
			'nothing_to_credit',
		]);
		expect(creditNoteProblems({ ...free, lines: [{ ...goods(1, 0), lineId: 'gone' }] })).toEqual([
			'nothing_to_credit',
			'too_many_pieces',
		]);
	});

	it('counts money, not pieces, for a price adjustment', () => {
		expect(
			creditNoteProblems({
				...base,
				kind: 'price_adjustment',
				lines: [goods(3, 500)],
				creditedPieces: new Map([['a', 3]]),
			}),
		).toEqual([]);
	});

	it('counts the pieces a buyer keeps for our fault, up to what is left of the line', () => {
		const keeps = (quantity: number, before: number) =>
			creditNoteProblems({
				...base,
				kind: 'price_adjustment',
				lines: [{ ...goods(quantity, 500), piecesKept: quantity }],
				creditedPieces: new Map([['a', before]]),
			});
		expect(keeps(1, 2)).toEqual([]);
		expect(keeps(2, 2)).toEqual(['too_many_pieces']);
	});
});

describe('postings (posting rules)', () => {
	const totals = {
		taxableINR: 4_457.14,
		cgstINR: 111.43,
		sgstINR: 111.43,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: 4_680,
	};

	it('takes the sale back, credits the customer and returns restocked pieces to stock at cost', () => {
		const rows = creditNotePosting({ totals, restockCostINR: 3_120, commercial: false });
		expect(rows).toEqual([
			{ role: 'sales_returns', debitPaise: 445_714 },
			{ role: 'output_cgst', debitPaise: 11_143 },
			{ role: 'output_sgst', debitPaise: 11_143 },
			{ role: 'debtors_control', creditPaise: 468_000 },
			{ role: 'stock_in_hand', debitPaise: 312_000 },
			{ role: 'cost_of_goods_sold', creditPaise: 312_000 },
		]);
		const debit = rows.reduce((s, r) => s + (r.debitPaise ?? 0), 0);
		const credit = rows.reduce((s, r) => s + (r.creditPaise ?? 0), 0);
		expect(debit).toBe(credit);
	});

	it('balances rounding either way, and a debit note is the exact opposite', () => {
		const gst = { restockCostINR: 0, commercial: false };
		const up = creditNotePosting({ totals: { ...totals, roundOffINR: 0.4 }, ...gst });
		expect(up.at(-1)).toEqual({ role: 'rounding_off', debitPaise: 40 });
		const down = creditNotePosting({ totals: { ...totals, igstINR: 1, roundOffINR: -0.4 }, ...gst });
		expect(down.at(-1)).toEqual({ role: 'rounding_off', creditPaise: 40 });
		expect(debitNotePosting({ totals, restockCostINR: 3_120, commercial: false }).slice(0, 4)).toEqual([
			{ role: 'sales_returns', creditPaise: 445_714 },
			{ role: 'output_cgst', creditPaise: 11_143 },
			{ role: 'output_sgst', creditPaise: 11_143 },
			{ role: 'debtors_control', debitPaise: 468_000 },
		]);
	});

	it('writes no row of ₹0: pieces that sold for nothing bring back only their cost, and nothing without one', () => {
		const nothing = { taxableINR: 0, cgstINR: 0, sgstINR: 0, igstINR: 0, roundOffINR: 0, totalINR: 0 };
		const cost = [
			{ role: 'stock_in_hand', debitPaise: 312_000 },
			{ role: 'cost_of_goods_sold', creditPaise: 312_000 },
		];
		for (const commercial of [false, true]) {
			expect(creditNotePosting({ totals: nothing, restockCostINR: 3_120, commercial })).toEqual(cost);
			expect(creditNotePosting({ totals: nothing, restockCostINR: 0, commercial })).toEqual([]);
			expect(debitNotePosting({ totals: nothing, restockCostINR: 0, commercial })).toEqual([]);
		}
	});

	it('costs restocked and damaged pieces back in, never written-off ones', () => {
		expect(
			restockCost([
				{ outcome: 'restock', quantity: 2, unitCostINR: 3_120 },
				{ outcome: 'damaged', quantity: 1, unitCostINR: null },
				{ outcome: 'damaged', quantity: 1, unitCostINR: 1_000 },
				{ outcome: 'write_off', quantity: 1, unitCostINR: 9_999 },
				{ outcome: null, quantity: 1, unitCostINR: 50 },
			]),
		).toBe(7_240);
	});
});

/**
 * Date rules, QG, worked by hand: invoice of 10 March 2026, one saree at ₹5,250 (5,000 + 125 + 125) that cost ₹3,000. A
 * note on it can lower GST until 30 November 2026.
 */
describe('a credit note after the last day to lower GST: a commercial one', () => {
	const totals = {
		taxableINR: 5_000,
		cgstINR: 125,
		sgstINR: 125,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: 5_250,
	};
	const balance = (rows: ReturnType<typeof creditNotePosting>) =>
		rows.reduce((sum, row) => sum + (row.debitPaise ?? 0) - (row.creditPaise ?? 0), 0);

	it('is one from the day after, never on the day itself, and never when the rules give no such day', () => {
		expect(isCommercialNote('2026-11-30', '2026-11-30')).toBe(false);
		expect(isCommercialNote('2026-11-30', '2026-12-01')).toBe(true);
		expect(isCommercialNote(null, '2040-01-01')).toBe(false);
	});

	it('takes the sale back and leaves the output tax alone: the ₹250 is the shop’s cost', () => {
		const rows = creditNotePosting({ totals, restockCostINR: 3_000, commercial: true });
		expect(rows).toEqual([
			{ role: 'sales_returns', debitPaise: 500_000 },
			{ role: 'gst_borne_on_credit_notes', debitPaise: 25_000 },
			{ role: 'debtors_control', creditPaise: 525_000 },
			{ role: 'stock_in_hand', debitPaise: 300_000 },
			{ role: 'cost_of_goods_sold', creditPaise: 300_000 },
		]);
		expect(balance(rows)).toBe(0);
	});

	it('a price agreed ₹525 lower: ₹500 off the sale and ₹25 borne, whichever GST the sale carried', () => {
		const lower = { ...totals, taxableINR: 500, cgstINR: 12.5, sgstINR: 12.5, totalINR: 525 };
		const across = { ...lower, cgstINR: 0, sgstINR: 0, igstINR: 25 };
		const rows = creditNotePosting({ totals: lower, restockCostINR: 0, commercial: true });
		expect(rows).toEqual([
			{ role: 'sales_returns', debitPaise: 50_000 },
			{ role: 'gst_borne_on_credit_notes', debitPaise: 2_500 },
			{ role: 'debtors_control', creditPaise: 52_500 },
		]);
		expect(creditNotePosting({ totals: across, restockCostINR: 0, commercial: true })).toEqual(rows);
	});

	it('writes no line of ₹0 for goods sold without GST', () => {
		const free = { ...totals, cgstINR: 0, sgstINR: 0, taxableINR: 5_250 };
		expect(creditNotePosting({ totals: free, restockCostINR: 0, commercial: true }).map((r) => r.role)).toEqual([
			'sales_returns',
			'debtors_control',
		]);
	});

	it('is undone by its exact opposite: the shop has the ₹250 back and no GST moves', () => {
		const input = { totals, restockCostINR: 3_000, commercial: true };
		const undone = debitNotePosting(input);
		expect(undone[1]).toEqual({ role: 'gst_borne_on_credit_notes', creditPaise: 25_000 });
		expect(balance([...creditNotePosting(input), ...undone])).toBe(0);
		expect(undone.some((row) => row.role.startsWith('output_'))).toBe(false);
	});

	it('says how much GST a note takes off: all of it before the day, none after', () => {
		const note = { cgstINR: 111.43, sgstINR: 111.44, igstINR: 0 };
		expect(noteGstINR({ ...note, commercial: false })).toEqual({ ...note, taxINR: 222.87 });
		expect(noteGstINR({ ...note, commercial: true })).toEqual({ cgstINR: 0, sgstINR: 0, igstINR: 0, taxINR: 0 });
	});

	it('asks for a ledger of its own only when such a note is made, and counts in no GST series', () => {
		expect(FIRST_USE_ROLES.has(CREDIT_NOTE_GST_BORNE.role)).toBe(true);
		const empty = { groups: [], ledgers: [] };
		expect(missingRoles(empty, 'commercialCreditNote')).toEqual([CREDIT_NOTE_GST_BORNE.role]);
		expect(missingRoles(empty, 'creditNote')).not.toContain(CREDIT_NOTE_GST_BORNE.role);
		expect([PAPER_KINDS.commercialCreditNote.kind, PAPER_KINDS.commercialDebitNote.kind]).toEqual([
			'ordinary',
			'ordinary',
		]);
	});
});

describe('cancelling an issued credit note (B8, B9)', () => {
	it('lets only a super admin cancel, and only while nothing has moved on', () => {
		const ok = {
			monthFiled: false,
			booksClosed: false,
			refundPaid: false,
			refundSending: false,
			superAdmin: true,
		};
		expect(creditNoteCancelAllowed(ok)).toBe(true);
		for (const change of [
			{ superAdmin: false },
			{ monthFiled: true },
			{ booksClosed: true },
			{ refundPaid: true },
			{ refundSending: true },
		])
			expect(creditNoteCancelAllowed({ ...ok, ...change })).toBe(false);
	});
});

describe('input tax on written-off returns (D9, s.17(5)(h))', () => {
	it('takes back the input tax on written-off pieces only, at their cost and the line’s rate', () => {
		expect(
			writeOffInputTax([
				{ outcome: 'write_off', quantity: 2, unitCostINR: 3_120, ratePercent: 5 },
				{ outcome: 'write_off', quantity: 1, unitCostINR: null, ratePercent: 5 },
				{ outcome: 'damaged', quantity: 1, unitCostINR: 3_120, ratePercent: 5 },
				{ outcome: 'restock', quantity: 1, unitCostINR: 3_120, ratePercent: 5 },
			]),
		).toBe(312);
	});

	it('posts stock loss against input CGST and SGST, nothing for nothing, and its opposite', () => {
		expect(inputTaxReversalPosting(312.01)).toEqual([
			{ role: 'stock_loss', debitPaise: 31_201 },
			{ role: 'input_cgst', creditPaise: 15_600 },
			{ role: 'input_sgst', creditPaise: 15_601 },
		]);
		expect(inputTaxReversalPosting(0)).toEqual([]);
		expect(oppositePosting(inputTaxReversalPosting(312.01))[0]).toEqual({
			role: 'stock_loss',
			creditPaise: 31_201,
		});
	});
});

describe('input tax in halves (revision 6, C1)', () => {
	it('splits as the reversal posts it: CGST the lower half, SGST the odd paisa; nothing when nil', () => {
		expect(inputTaxHalves(210)).toEqual({ cgstINR: 105, sgstINR: 105 });
		expect(inputTaxHalves(0.05)).toEqual({ cgstINR: 0.02, sgstINR: 0.03 });
		expect(inputTaxHalves(0)).toBeNull();
	});
});

describe('an extra charge on an earlier invoice (orders Q1 case B, 30 Nov)', () => {
	it('is one delivery line at the goods’ rate, GST included, split by where the buyer is', () => {
		const within = extraChargeLine({
			amountINR: 150,
			ratePercent: 5,
			interState: false,
			title: 'Delivery of parcel 2',
		});
		expect(within).toMatchObject({
			lineId: 'delivery',
			hsn: NOTE_DELIVERY_SAC,
			title: 'Delivery of parcel 2',
			quantity: 1,
			unitPriceINR: 150,
			ratePercent: 5,
			taxableINR: 142.86,
			cgstINR: 3.57,
			sgstINR: 3.57,
			igstINR: 0,
			totalINR: 150,
			delivery: true,
			outcome: null,
		});
		expect(extraChargeLine({ amountINR: 150, ratePercent: 5, interState: true, title: 'x' })).toMatchObject({
			cgstINR: 0,
			sgstINR: 0,
			igstINR: 7.14,
		});
		expect(noteTotals([within])).toEqual({
			taxableINR: 142.86,
			cgstINR: 3.57,
			sgstINR: 3.57,
			igstINR: 0,
			roundOffINR: 0,
			totalINR: 150,
		});
	});
});

describe('B10-PROMO: which credit notes give the promotional gift card share back', () => {
	it('pieces returned, not delivered, lost or cancelled before they left; never a price agreed lower', () => {
		expect(notePromoBack({ kind: 'goods_returned', reason: 'Wrong colour' })).toBe(true);
		expect(notePromoBack({ kind: 'undelivered', reason: 'Parcel came back undelivered' })).toBe(true);
		expect(notePromoBack({ kind: 'lost_in_transit', reason: 'Parcel lost by the courier' })).toBe(true);
		expect(notePromoBack({ kind: 'price_adjustment', reason: PIECES_CANCELLED_REASON })).toBe(true);
		expect(notePromoBack({ kind: 'price_adjustment', reason: 'Price agreed lower' })).toBe(false);
	});
});

describe('what still stands and what may come back', () => {
	it('a credit note stands until it is cancelled or a debit note undoes it, a draft included', () => {
		expect(creditNoteStands({ status: 'draft' })).toBe(true);
		expect(creditNoteStands({ status: 'issued', debitNoteId: null })).toBe(true);
		expect(creditNoteStands({ status: 'cancelled' })).toBe(false);
		expect(creditNoteStands({ status: 'issued', debitNoteId: 'dn_1' })).toBe(false);
	});

	it('two notes are for the same pieces by their return, their parcel, or a line they share', () => {
		const note = (patch: Record<string, unknown> = {}) =>
			({ returnId: null, shipmentId: null, lines: [{ lineId: 'l1' }], ...patch }) as never;
		expect(samePieces(note({ returnId: 'ret_1' }), note({ returnId: 'ret_1' }))).toBe(true);
		// Two returns of one line never hold the same pieces.
		expect(samePieces(note({ returnId: 'ret_1' }), note({ returnId: 'ret_2' }))).toBe(false);
		expect(samePieces(note({ shipmentId: 'shp_1' }), note({ shipmentId: 'shp_1' }))).toBe(true);
		expect(samePieces(note({ shipmentId: 'shp_1' }), note({ shipmentId: 'shp_2' }))).toBe(false);
		expect(samePieces(note({ shipmentId: 'shp_1' }), note({ returnId: 'ret_1' }))).toBe(true);
		expect(samePieces(note(), note({ lines: [{ lineId: 'l2' }] }))).toBe(false);
		// The delivery line of a note is no piece.
		const delivery = { lines: [{ lineId: '', delivery: true }] };
		expect(samePieces(note(delivery), note(delivery))).toBe(false);
	});

	it('a piece sold as not returnable comes back for a fault, never for a change of mind', () => {
		expect(returnTaken(true, 'changed_mind')).toBe(true);
		expect(returnTaken(false, 'changed_mind')).toBe(false);
		expect(returnTaken(false, 'damaged_on_arrival')).toBe(true);
	});
});

describe('the delivery charge given back', () => {
	const invoice = { lines: [line()], taxableINR: 13_371.43, cgstINR: 334.28, sgstINR: 334.29, igstINR: 0 };

	it('is what the invoice’s totals hold beyond its goods, tax head by tax head', () => {
		const back = deliveryBackLine({
			...invoice,
			shippingINR: 105,
			taxableINR: 13_471.43,
			cgstINR: 336.78,
			sgstINR: 336.79,
		});
		expect(back).toMatchObject({ taxableINR: 100, cgstINR: 2.5, sgstINR: 2.5, totalINR: 105, ratePercent: 5 });
	});

	it('is none when the totals hold nothing beyond the goods, or it was given back before', () => {
		expect(deliveryBackLine({ ...invoice, shippingINR: 105 })).toBeNull();
		expect(deliveryBackLine({ ...invoice, shippingINR: 105, taxableINR: 13_471.43 }, 50)).toBeNull();
	});

	it('has no rate when only tax is left of it', () => {
		expect(deliveryBackLine({ ...invoice, shippingINR: 5, cgstINR: 336.78, sgstINR: 336.79 })).toMatchObject({
			ratePercent: 0,
			taxableINR: 0,
			totalINR: 5,
		});
	});
});

describe('a draft by what its invoice has left (2 Jan 2027)', () => {
	const none = new Map<string, number>();
	/** Sent back in one piece after the other, both drafted while nothing was credited yet. */
	const piece = (quantity = 1) => creditLinesFor([line()], [{ lineId: 'a', quantity, outcome: 'restock' }]);
	const inForce = (...lines: ReturnType<typeof piece>[]) => {
		const notes = lines.map((own) => ({ kind: 'goods_returned' as const, lines: own }));
		return [piecesGoneBefore(notes), moneyTakenBefore(notes)] as const;
	};

	it('takes the rest of the line once the other pieces are gone, and is as it was when they are not', () => {
		const draft = {
			kind: 'goods_returned' as const,
			lines: [...piece(2), deliveryShareLine({ shippingINR: 0 })],
		};
		expect(linesByWhatIsLeft([line()], draft, none, new Map())).toEqual(draft.lines);
		const [goods, delivery] = linesByWhatIsLeft([line()], draft, ...inForce(piece()));
		expect(goods).toMatchObject({ quantity: 2, outcome: 'restock', taxableINR: 8_914.29, totalINR: 9_360 });
		expect(delivery).toEqual(draft.lines[1]);
	});

	it('keeps the amount of a price cut, its tax by what the line has left; and a line its invoice lacks as it is', () => {
		const cut = (lowerByINR: number) => ({
			kind: 'price_adjustment' as const,
			lines: priceAdjustmentLines([line()], [{ lineId: 'a', lowerByINR }]),
		});
		const before = inForce(piece(2));
		const [lowered] = linesByWhatIsLeft([line()], cut(4_680), ...before);
		expect(lowered).toMatchObject({ unitPriceINR: 1_560, totalINR: 4_680 });
		// All the line has left: with the two pieces it is the invoice line, in every column.
		const [two] = piece(2);
		for (const column of ['taxableINR', 'cgstINR', 'sgstINR'] as const)
			expect((two?.[column] ?? 0) + (lowered?.[column] ?? 0)).toBeCloseTo(line()[column], 5);
		// More than the line has left stays as it was agreed, for its refusal to name what is left.
		expect(linesByWhatIsLeft([line()], cut(5_000), ...before)).toEqual(cut(5_000).lines);
		const elsewhere = { ...cut(100), lines: cut(100).lines.map((row) => ({ ...row, lineId: 'z' })) };
		expect(linesByWhatIsLeft([line()], elsewhere, ...before)).toEqual(elsewhere.lines);
	});

	it('says again how much a piece is lowered by when the pieces an older note cancels are worth less', () => {
		const older = {
			kind: 'price_adjustment' as const,
			lines: priceAdjustmentLines([line()], [{ lineId: 'a', lowerByINR: 1, piecesCancelled: 1 }]),
		};
		const cut = {
			kind: 'price_adjustment' as const,
			lines: priceAdjustmentLines([line()], [{ lineId: 'a', lowerByINR: 300 }]),
		};
		const [lowered] = linesByWhatIsLeft([line()], older, piecesGoneBefore([cut]), moneyTakenBefore([cut]));
		expect(lowered).toMatchObject({ piecesCancelled: 1, totalINR: 4_580, unitPriceINR: 1_526.67 });
	});

	it('two lines of one note for the same invoice line follow each other', () => {
		const twice = creditLinesFor(
			[line()],
			[
				{ lineId: 'a', quantity: 1 },
				{ lineId: 'a', quantity: 2 },
			],
		);
		expect(twice.map((row) => row.taxableINR)).toEqual([4_457.14, 8_914.29]);
		expect(twice.map((row) => row.totalINR)).toEqual([4_680, 9_360]);
	});

	it('a price cut above what its own line has left is named with what is left, whatever the other lines have', () => {
		const invoice = [line(), line({ lineId: 'b', sku: 'KAT-1' })];
		const over = (lowerByINR: number, ...before: ReturnType<typeof piece>[]) =>
			linesOverTheirInvoice(
				priceAdjustmentLines(invoice, [{ lineId: 'a', lowerByINR }]),
				invoice,
				moneyTakenBefore(before.map((lines) => ({ lines }))),
			);
		expect(over(14_040)).toEqual([]);
		expect(over(14_040.01)).toEqual([{ sku: 'BAN-3', leftINR: 14_040 }]);
		expect(over(9_360.01, piece())).toEqual([{ sku: 'BAN-3', leftINR: 9_360 }]);
		expect(linesOverTheirInvoice([deliveryShareLine({ shippingINR: 0 })], invoice, new Map())).toEqual([]);
	});
});

describe('a price lowered for pieces that never went', () => {
	it('says how many pieces the note cancels, and gives back their share of the line as for pieces that came back', () => {
		// The pieces decide, not the amount they were asked for with.
		expect(
			priceAdjustmentLines([line()], [{ lineId: 'a', lowerByINR: 4_679.99, piecesCancelled: 1 }]),
		).toMatchObject([{ lineId: 'a', quantity: 3, unitPriceINR: 1_560, totalINR: 4_680, piecesCancelled: 1 }]);
	});
});
