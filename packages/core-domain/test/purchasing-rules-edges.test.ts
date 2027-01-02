import { describe, expect, it } from 'vitest';

import { shortFiscalYear } from '../src/purchasing/fiscal-year';
import { CODE128_PATTERNS, code128, sheetsNeeded } from '../src/purchasing/labels';
import {
	computePurchaseEntry,
	type EntryMathInput,
	type EntryMathLineInput,
	unitPriceBeforeGst,
} from '../src/purchasing/purchase-entry-math';
import {
	computeReturnTotals,
	freeToReturn,
	settlementOpen,
	type ReturnableFacts,
} from '../src/purchasing/purchase-return-rules';
import { purchaseOrderStatusOf, samePersonProblem, voidBlockers } from '../src/purchasing/purchase-rules';

const entryLine = (over: Partial<EntryMathLineInput> = {}): EntryMathLineInput => ({
	lineId: 'l1',
	soldBy: 'piece',
	quantity: 2,
	unitPriceINR: 500,
	freeOnBill: false,
	gstRatePct: 5,
	sellingPriceINR: 0,
	lastPriceINR: null,
	hsnOnBill: null,
	productHsn: null,
	disabled: false,
	notOrdered: false,
	...over,
});
const entryInput = (lines: EntryMathLineInput[], over: Partial<EntryMathInput> = {}): EntryMathInput => ({
	taxType: 'intra_state',
	pricesIncludeGst: false,
	freightINR: 0,
	freightGstRatePct: 0,
	roundOffINR: 0,
	printedTotalINR: null,
	itcClaimable: true,
	lines,
	priceChangeWarnPct: 10,
	marginFloorPct: 0,
	...over,
});

describe('purchase entry math: the remaining cases', () => {
	it('costs a line of no pieces at nothing, and shares freight only across priced lines', () => {
		const result = computePurchaseEntry(
			entryInput([entryLine({ lineId: 'none', quantity: 0 }), entryLine({ lineId: 'two' })], { freightINR: 100 }),
		);
		expect(result.lines[0]).toMatchObject({ unitCostINR: 0, unitCostPerStockUnitINR: 0, unitPriceExGstINR: 0 });
		expect(result.lines[1]).toMatchObject({ freightShareINR: 100, unitCostINR: 550, unitPriceExGstINR: 500 });
		expect(result.totals.costIntoStockINR).toBe(1100);
	});

	// What the next purchase reads as the last price: before GST however the bill printed it, a metre or a piece, to the
	// paisa.
	it.each<[string, Partial<EntryMathLineInput>, Partial<EntryMathInput>, number]>([
		['before GST, by the piece', { quantity: 10, unitPriceINR: 500 }, {}, 500],
		['with GST in it', { quantity: 10, unitPriceINR: 525 }, { pricesIncludeGst: true }, 500],
		['with GST in it, not even', { quantity: 3, unitPriceINR: 100 }, { pricesIncludeGst: true }, 95.24],
		['by the metre: 12.5 m at ₹80', { soldBy: 'metre', quantity: 125, unitPriceINR: 80 }, {}, 80],
		[
			'by the metre, with GST in it',
			{ soldBy: 'metre', quantity: 125, unitPriceINR: 84 },
			{ pricesIncludeGst: true },
			80,
		],
		['no GST on the bill', { quantity: 4, unitPriceINR: 210.5 }, { taxType: 'none' }, 210.5],
		['no claim of the GST: still the price before it', { unitPriceINR: 100 }, { itcClaimable: false }, 100],
		['freight never raises it', { unitPriceINR: 100 }, { freightINR: 50 }, 100],
		['free on the bill', { freeOnBill: true, unitPriceINR: 500 }, {}, 0],
	])('keeps the price before GST of a line: %s', (_case, line, bill, expected) => {
		const [math] = computePurchaseEntry(entryInput([entryLine(line)], bill)).lines;
		expect(math?.unitPriceExGstINR).toBe(expected);
		const typed = entryLine(line);
		expect(unitPriceBeforeGst({ ...typed, taxableINR: math?.taxableINR as number })).toBe(expected);
	});

	it('warns about a disabled product and a line not on the purchase order', () => {
		const { warnings } = computePurchaseEntry(
			entryInput([
				entryLine({ lineId: 'off', disabled: true }),
				entryLine({ lineId: 'extra', notOrdered: true }),
			]),
		);
		expect(warnings.map((warning) => [warning.code, warning.lineId])).toEqual([
			['disabled_product', 'off'],
			['not_ordered', 'extra'],
		]);
	});
});

const facts = (over: Partial<ReturnableFacts> = {}): ReturnableFacts =>
	({
		entryLineId: 'l1',
		accepted: 10,
		missing: 0,
		returnedBefore: 0,
		claimedShortBefore: 0,
		onHand: 10,
		held: 0,
		reserved: 0,
		layerRemaining: 10,
		soldBy: 'piece',
		...over,
	}) as ReturnableFacts;

describe('purchase returns: how much is free to return', () => {
	it('claims short supply only while missing pieces are unclaimed', () => {
		expect(freeToReturn(facts({ missing: 3, claimedShortBefore: 3 }), 'short_supply')).toEqual({
			max: 0,
			capReason: 'Every missing piece is already claimed.',
		});
		expect(freeToReturn(facts({ missing: 3, claimedShortBefore: 1 }), 'short_supply')).toEqual({
			max: 2,
			capReason: null,
		});
	});

	it('says no piece was missing when the goods check found none (audit F-10)', () => {
		expect(freeToReturn(facts({ missing: 0 }), 'short_supply')).toEqual({
			max: 0,
			capReason: 'No piece was missing at the goods check.',
		});
	});

	it('says the pieces have sold when on hand alone is short, nothing held or in orders (audit 2 A-72)', () => {
		expect(freeToReturn(facts({ onHand: 5 }), 'return_goods')).toEqual({
			max: 5,
			capReason: 'Only 5 is still on hand here; the rest has sold.',
		});
		expect(freeToReturn(facts({ onHand: 0 }), 'return_goods')).toEqual({
			max: 0,
			capReason: 'None is left on hand here; it has sold.',
		});
		expect(freeToReturn(facts({ onHand: 12, soldBy: 'metre' }), 'return_goods').capReason).toBeNull();
		expect(freeToReturn(facts({ onHand: 5, soldBy: 'metre' }), 'return_goods').capReason).toBe(
			'Only 0.5 m is still on hand here; the rest has sold.',
		);
	});

	it('returns a hold in full, or says why only part of it can go back', () => {
		expect(freeToReturn(facts(), 'return_goods', { quantity: 4 })).toEqual({ max: 4, capReason: null });
		expect(freeToReturn(facts({ layerRemaining: 2 }), 'return_goods', { quantity: 4 })).toEqual({
			max: 2,
			capReason: 'Some held pieces came from another entry or have already been returned.',
		});
	});

	it('names held pieces, reserved pieces or both when they limit the return', () => {
		const reason = (over: Partial<ReturnableFacts>) => freeToReturn(facts(over), 'return_goods').capReason;
		expect(reason({ held: 3 })).toBe('10 on hand, but 3 held: 7 free to return.');
		expect(reason({ reserved: 4 })).toBe('10 on hand, but 4 in paid orders waiting to ship: 6 free to return.');
		expect(reason({ held: 2, reserved: 1, soldBy: 'metre' })).toBe(
			'1.0 m on hand, but 0.2 m held and 0.1 m in paid orders waiting to ship: 0.7 m free to return.',
		);
	});

	it('says when part of the entry has sold, and nothing when all of it can go back', () => {
		expect(freeToReturn(facts({ layerRemaining: 6 }), 'return_goods')).toEqual({
			max: 6,
			capReason: 'Only 6 from this entry is still in stock; the rest has sold.',
		});
		expect(freeToReturn(facts(), 'return_goods')).toEqual({ max: 10, capReason: null });
	});

	it('says when part of the entry sits at another location (Sent from, 7 Dec)', () => {
		expect(freeToReturn(facts({ layerRemaining: 4, layerElsewhere: 6 }), 'return_goods')).toEqual({
			max: 4,
			capReason: 'Only 4 from this entry is at this location; 6 is at another.',
		});
		expect(freeToReturn(facts({ layerRemaining: 4, layerElsewhere: 0 }), 'return_goods').capReason).toBe(
			'Only 4 from this entry is still in stock; the rest has sold.',
		);
	});
});

describe('purchase returns: totals and settlement', () => {
	it('adds no tax for a supplier whose bills carry none', () => {
		const line = { lineId: 'l1', quantity: 2, taxableINR: 200, taxINR: 0, freightShareINR: 0 };
		expect(
			computeReturnTotals({ taxType: 'none', lines: [line], totals: { cgstINR: 0, sgstINR: 0, igstINR: 0 } }, [
				{ entryLineId: 'l1', quantity: 2 },
			]),
		).toMatchObject({
			taxableINR: 200,
			igstINR: 0,
			cgstINR: 0,
			totalINR: 200,
			lines: [{ taxINR: 0, totalINR: 200 }],
		});
	});

	it('leaves what is still open to the paisa, never below nothing', () => {
		expect(settlementOpen(100, 30.004)).toBe(70);
		expect(settlementOpen(100, 150)).toBe(0);
	});
});

describe('purchase entry rules: the remaining cases', () => {
	it('names the step the same person did before, by its own code', () => {
		expect(
			(['check', 'post', 'payment'] as const).map(
				(step) => samePersonProblem({ required: true, actorId: 'u1', previousActorId: 'u1', step })?.code,
			),
		).toEqual(['same_person_check', 'same_person_post', 'same_person_payment']);
		const problem = (step: 'check' | 'post' | 'payment') =>
			samePersonProblem({ required: true, actorId: 'u1', previousActorId: 'u1', step })?.detail;
		expect(problem('check')).toMatch(/who made the draft must/);
		expect(problem('post')).toMatch(/who checked the goods must/);
		expect(problem('payment')).toMatch(/who posted the entry must/);
		expect(samePersonProblem({ required: true, actorId: 'u1', previousActorId: 'u2', step: 'post' })).toBeNull();
	});

	it('keeps a sent order sent while nothing has arrived', () => {
		expect(purchaseOrderStatusOf({ current: 'sent', lines: [{ quantity: 5, receivedQuantity: 0 }] })).toBe('sent');
	});

	it('blocks a void for written-off stock, a sent return or a payment, in that order', () => {
		const layer = {
			sku: 'SKU-1',
			soldBy: 'piece' as const,
			received: 5,
			remaining: 5,
			sold: 0,
			returned: 0,
			documents: [],
		};
		const blockers = (over: Partial<Parameters<typeof voidBlockers>[0]>) =>
			voidBlockers({
				status: 'posted',
				layers: [layer],
				reservedBySku: {},
				activePayments: 0,
				sentReturns: 0,
				...over,
			});
		expect(blockers({ layers: [{ ...layer, remaining: 4 }], sentReturns: 1 })).toEqual({
			blocked: true,
			reason: 'stock_moved',
			lines: [],
		});
		expect(blockers({ sentReturns: 1, activePayments: 1 })).toMatchObject({ reason: 'returns' });
		expect(blockers({ activePayments: 1 })).toMatchObject({ reason: 'payments' });
		expect(blockers({})).toEqual({ blocked: false, reason: null, lines: [] });
	});
});

describe('labels and the financial year: the remaining cases', () => {
	it('needs no sheet for no labels', () => {
		expect(sheetsNeeded('a4_65', 1, 0)).toBe(0);
		expect(sheetsNeeded('a4_65', 1, -2)).toBe(0);
	});

	it('has a pattern for every Code 128 value, from the lowest data value to stop', () => {
		expect(CODE128_PATTERNS).toHaveLength(107);
		expect(code128(' ~').values).toEqual([104, 0, 94, (104 + 0 * 1 + 94 * 2) % 103, 106]);
	});

	it('shortens a financial year, and copes with one that has no second part', () => {
		expect(shortFiscalYear('2026-27')).toBe('26-27');
		expect(shortFiscalYear('2026')).toBe('26-');
	});
});
