import { describe, expect, it } from 'vitest';

import {
	creditedAgain,
	promoBefore,
	promoCarryingPaise,
	promoKept,
	promoSharePaise,
} from '../src/gift-cards/promo-share';
import { PIECES_CANCELLED_REASON } from '../src/invoicing/credit-note-rules';
import { anyPromo, playPromo, type PromoAct } from './promo-of-a-sale';
import { seeded } from './sales-to-play';

const AT = '2027-01-02T10:00:00.000Z';
/** Five pieces that promotional money paid ₹1 of. */
const order = (patch: object = {}) =>
	({
		lines: [{ lineId: 'a', quantity: 5, lineTotalINR: 500, couponINR: 1, promoINR: 1 }],
		giftCardDiscounts: [{ amountINR: 1, refundedINR: 0 }],
		...patch,
	}) as never;
const note = (id: string, patch: object = {}) =>
	({
		id,
		kind: 'goods_returned',
		reason: 'Returned',
		status: 'issued',
		debitNoteId: null,
		returnId: id,
		shipmentId: null,
		totalINR: 100,
		refund: { status: 'due' },
		lines: [
			{ lineId: 'a', quantity: 1, delivery: false },
			{ lineId: 'delivery', quantity: 1, delivery: true },
		],
		...patch,
	}) as never;
const back = (id: string, patch: object = {}) =>
	({
		reason: 'credit_note',
		document: { type: 'creditNote', id, number: null },
		amountINR: 0.2,
		valueINR: 0.2,
		undoneAt: null,
		...patch,
	}) as never;
const paid = { refund: { status: 'paid' } };
const one = { lineId: 'a', quantity: 1 };

describe('whose part of an order’s promotional money went back before', () => {
	it('a note’s pieces, once it is refunded or gave its part with the note; never the note asked about', () => {
		const pieces = (notes: never[], patch: object = {}, but: string | null = null) =>
			promoBefore(order(patch), notes, but).pieces;
		expect(pieces([])).toEqual([]);
		expect(pieces([note('n1')])).toEqual([]);
		expect(pieces([note('n1', paid)])).toEqual([one]);
		expect(pieces([note('n1', paid)], {}, 'n1')).toEqual([]);
		expect(pieces([note('n1', { totalINR: 0 })])).toEqual([one]);
		// Its part was lost to a dispute so far, and is on the order: the refund is still due for the rest.
		expect(pieces([note('n1', { refund: null })], { promoBacks: [back('n1')] })).toEqual([one]);
		expect(pieces([note('n1')], { promoBacks: [back('n1', { undoneAt: AT }), back('n2')] })).toEqual([]);
	});

	it('not a draft, one undone or cancelled, a price agreed lower, or pieces that left the lines', () => {
		for (const patch of [
			{ status: 'draft' },
			{ status: 'cancelled' },
			{ debitNoteId: 'dn' },
			{ kind: 'price_adjustment' },
			{ kind: 'not_sent' },
			{ kind: 'price_adjustment', reason: PIECES_CANCELLED_REASON },
		])
			expect(promoBefore(order(), [note('n1', { ...paid, ...patch })]).pieces).toEqual([]);
	});

	it('pieces a stock-out note left out of the parcel', () => {
		const lines = [{ lineId: 'a', quantity: 5, promoINR: 1, leftOut: [{ quantity: 2 }] }];
		expect(promoBefore(order({ lines }), []).pieces).toEqual([{ lineId: 'a', quantity: 2 }]);
	});

	it('what a buyer had spent of an undone note’s part stays counted, until its pieces are credited again', () => {
		const undone = note('n1', { ...paid, returnId: 'r', debitNoteId: 'dn' });
		const [spent, other] = [back('n1'), back('n9')];
		const promoBacks = [spent, other, back('n1', { undoneAt: AT })];
		const again = note('n2', { returnId: 'r' });
		expect(promoBefore(order({ promoBacks }), [undone])).toEqual({ pieces: [], kept: [spent] });
		expect(promoKept(order({ promoBacks }), again, [undone, again])).toEqual([spent]);
		expect(promoKept(order({ promoBacks }), note('n3'), [undone])).toEqual([]);
		expect(promoKept(order(), again, [undone])).toEqual([]);
		expect(creditedAgain(again, [undone, again])).toBe(true);
		expect(creditedAgain(again, [note('n1', { returnId: 'r', debitNoteId: 'dn' })])).toBe(false);
		expect(promoBefore(order({ promoBacks }), [undone, again])).toEqual({ pieces: [one], kept: [] });
		// Pieces that left the lines are off the order for good, though their note may name the same line.
		const cancelled = note('n4', { kind: 'not_sent', returnId: null });
		expect(promoKept(order({ promoBacks }), cancelled, [undone])).toEqual([]);
		expect(creditedAgain(cancelled, [undone])).toBe(false);
	});
});

describe('the part that goes back with some pieces', () => {
	const none = { pieces: [], kept: [] };

	it('is their part of what is out, and the last pieces take all of it', () => {
		const at = (refundedINR: number, gone: number) =>
			promoSharePaise(
				order({
					lines: [{ lineId: 'a', quantity: 3, promoINR: 1 }],
					giftCardDiscounts: [{ amountINR: 1, refundedINR }],
				}),
				[one],
				{ ...none, pieces: [{ lineId: 'a', quantity: gone }] },
			);
		expect([at(0, 0), at(0.33, 1), at(0.67, 2)]).toEqual([
			{ sharePaise: 33, valuePaise: 33 },
			{ sharePaise: 34, valuePaise: 34 },
			{ sharePaise: 33, valuePaise: 33 },
		]);
		// Given back by rules that rounded each part alone: the last one evens it out.
		expect(at(0.66, 2).sharePaise).toBe(34);
	});

	it('never counts for pieces on the order what was taken back of pieces that left it', () => {
		const undone = back('n1', { reason: 'pieces_cancelled', undoneAt: AT, amountINR: 0.4, valueINR: 0.4 });
		const four = { lines: [{ lineId: 'a', quantity: 3, promoINR: 0.6 }], promoBacks: [undone] };
		expect(promoCarryingPaise(order(four), none)).toBe(100);
		expect(promoSharePaise(order(four), [one], none).sharePaise).toBe(20);
		expect(promoSharePaise(order(four), [{ ...one, quantity: 3 }], none).sharePaise).toBe(60);
	});

	it('gives pieces credited again their part less what the buyer had spent of it, and never takes money off', () => {
		const spent = back('n1', { amountINR: 0.05, valueINR: 0.05 });
		const left = { giftCardDiscounts: [{ amountINR: 1, refundedINR: 0.05 }] };
		const kept = { ...none, kept: [spent] };
		expect(promoCarryingPaise(order(left), kept)).toBe(95);
		expect(promoSharePaise(order(left), [one], kept, [spent])).toEqual({ sharePaise: 15, valuePaise: 15 });
		const all = back('n1', { amountINR: 0.5, valueINR: 0.5 });
		expect(promoSharePaise(order(left), [one], { ...none, kept: [all] }, [all])).toMatchObject({ valuePaise: 0 });
		expect(
			promoSharePaise(order({ giftCardDiscounts: [] }), [one], { ...none, kept: [all] }, [all]).sharePaise,
		).toBe(0);
		expect(promoCarryingPaise(order(), { ...none, kept: [back('n1', { valueINR: 9 })] })).toBe(0);
	});
});

/** Tens of thousands of orders in one test: with coverage on, a busy machine takes longer than a test's usual 5 seconds. */
describe('an order’s promotional money, whatever becomes of its pieces', { timeout: 120_000 }, () => {
	it('is all back on its cards once every piece is: returned, cancelled, left out, undone, lapsed, spent', () => {
		const draw = seeded(20_270_107);
		const wrong: string[] = [];
		for (let at = 0; at < 30_000; at += 1) {
			const { sale, acts } = anyPromo(draw);
			const found = playPromo(sale, acts);
			if (found.wrong.length && wrong.length < 5)
				wrong.push(`${JSON.stringify([sale, acts])} → ${found.wrong.join('; ')}`);
		}
		expect(wrong).toEqual([]);
	});

	it.each([
		['₹999 a piece', 99_900, 23_287],
		['7 paise a piece', 7, 11],
		['one paisa for all of them', 99_900, 1],
	])('three pieces at %s come back one by one', (_, unitPaise, paise) => {
		const acts = [0, 1, 2].flatMap((as): PromoAct[] => [
			{ do: 'back', pieces: [{ line: 0, pieces: 1 }], as },
			{ do: 'refund', note: as },
		]);
		const sale = { lines: [{ unitPaise, quantity: 3 }], lots: [{ paise }] };
		expect(playPromo(sale, acts)).toEqual({ wrong: [], leftPaise: 0 });
		expect(playPromo({ ...sale, lots: [{ paise, ended: true }] }, acts)).toEqual({ wrong: [], leftPaise: 0 });
	});
});
