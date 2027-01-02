import { describe, expect, it } from 'vitest';

import {
	CODE_ALPHABET,
	amountProblem,
	codeAsTyped,
	codeFromBytes,
	formatCode,
	hundredsAround,
	inSeason,
	lastFour,
	maskedCode,
	normalizeCode,
	designLabel,
	promoOfLinesINR,
	shopOccasions,
	soldCardExpiry,
} from '../src/gift-cards/gift-card-basics';

/** Gift cards brief (approved 7 Dec 2026): codes, amounts, days and designs, shared by the shop, admin and API. */

describe('gift card codes', () => {
	it('makes 16 characters from bytes, skipping the bytes that would bias the alphabet', () => {
		const bytes = new Uint8Array([250, ...Array.from({ length: 16 }, (_, i) => i)]);
		const code = codeFromBytes(bytes);
		expect(code).toBe(CODE_ALPHABET.slice(0, 16));
		expect(codeFromBytes(new Uint8Array([1, 2, 3]))).toBeNull();
		expect(codeFromBytes(new Uint8Array(20).fill(245))).toBeNull();
	});

	it('shows four groups of four, reads a typed code with or without dashes, and refuses what can’t be one', () => {
		expect(formatCode('K9TM4WQ2HX7B3PRL')).toBe('K9TM-4WQ2-HX7B-3PRL');
		expect(formatCode('')).toBe('');
		expect(normalizeCode(' k9tm-4wq2 hx7b–3prs ')).toBe('K9TM4WQ2HX7B3PRS');
		expect(normalizeCode('K9TM-4WQ2-HX7B-3PRL')).toBeNull();
		expect(normalizeCode('K9TM-4WQ2')).toBeNull();
		expect(normalizeCode('K9TM-4WQ2-HX7B-3PR0')).toBeNull();
	});

	it('formats as you type: capitals, a dash after each full group, never past 16', () => {
		expect(codeAsTyped('k9tm')).toBe('K9TM-');
		expect(codeAsTyped('k9tm4')).toBe('K9TM-4');
		expect(codeAsTyped('K9TM-4WQ2-HX7B-3PRL-EXTRA')).toBe('K9TM-4WQ2-HX7B-3PRL');
		expect(codeAsTyped('')).toBe('');
		expect(codeAsTyped('-- ')).toBe('');
	});

	it('masks a code to its last four', () => {
		expect(lastFour('K9TM4WQ2HX7B3PRL')).toBe('3PRL');
		expect(maskedCode('7Q4R')).toBe('•••• 7Q4R');
	});
});

describe('gift card amounts (owner, message 16: any multiple of 100, in any currency)', () => {
	const limits = { minINR: 500, maxINR: 50_000 };

	it('takes multiples of 100 between the settings’ from and to, by the rupees the card holds', () => {
		expect(amountProblem(5_000, 5_000, limits)).toBeNull();
		expect(amountProblem(2_550, 2_550, limits)).toBe('gift_card_hundreds');
		expect(amountProblem(0, 0, limits)).toBe('gift_card_hundreds');
		expect(amountProblem(100.5, 100.5, limits)).toBe('gift_card_hundreds');
		expect(amountProblem(400, 400, limits)).toBe('gift_card_below_min');
		expect(amountProblem(50_100, 50_100, limits)).toBe('gift_card_above_max');
		// $100 holds about ₹8,600: fine; $600 holds more than ₹50,000.
		expect(amountProblem(100, 8_600, limits)).toBeNull();
		expect(amountProblem(600, 51_600, limits)).toBe('gift_card_above_max');
	});

	it('names the hundreds either side: “try ₹2,500 or ₹2,600”', () => {
		expect(hundredsAround(2_550)).toEqual([2_500, 2_600]);
		expect(hundredsAround(40)).toEqual([100, 200]);
	});
});

describe('gift card days', () => {
	it('ends a sold card on the same day months later, or that month’s last day', () => {
		expect(soldCardExpiry('2026-12-07', 12)).toBe('2027-12-07');
		expect(soldCardExpiry('2027-01-31', 1)).toBe('2027-02-28');
		expect(soldCardExpiry('2027-11-30', 3)).toBe('2028-02-29');
		expect(soldCardExpiry('2028-02-29', 12)).toBe('2029-02-28');
	});
});

describe('what promotional money paid of the lines an order has now', () => {
	const back = (amountINR: number, patch: Record<string, unknown> = {}) => ({
		amountINR,
		reason: 'pieces_cancelled',
		document: { id: 'cn_1' } as { id: string } | null,
		round: 0,
		undoneAt: null as string | null,
		...patch,
	});
	const used = [{ amountINR: 600.1 }, { amountINR: 399.9 }];

	it('is what the lines say, where they say it', () => {
		const lines = [{ promoINR: 333.33 }, { promoINR: 166.67 }, { promoINR: 0 }, {}];
		expect(promoOfLinesINR({ lines, giftCardDiscounts: used, balance: { couponINR: 900 } })).toBe(500);
		expect(promoOfLinesINR({ lines: [{ promoINR: 0 }], giftCardDiscounts: used })).toBe(0);
	});

	it('is what was used less the cancelled pieces’ shares, for an order from before its lines said so', () => {
		const of = (promoBacks?: ReturnType<typeof back>[], couponINR?: number) =>
			promoOfLinesINR({
				lines: [{}],
				giftCardDiscounts: used,
				promoBacks,
				balance: couponINR === undefined ? undefined : { couponINR },
			});
		expect(of()).toBe(1000);
		// A whole order cancelled, and pieces credited or left out, stay on its lines.
		for (const reason of ['order_cancelled', 'credit_note', 'pieces_left_out'])
			expect(of([back(1000, { reason })], 1400)).toBe(1000);
		// Two cancels, one of them without a paper.
		expect(of([back(250), back(150, { document: null })], 900)).toBe(600);
		// Taken back in part by a debit note: the piece has left the order all the same.
		expect(of([back(200, { undoneAt: '2026-12-20' }), back(300)], 700)).toBe(500);
		// Undone and given again for the same note: it left once.
		const again = [back(500, { undoneAt: '2026-12-20' }), back(500, { round: 1 })];
		expect(of(again, 700)).toBe(500);
		expect(of([...again].reverse(), 700)).toBe(500);
		// Cancelled before a cancel gave its share back: never more than what is off the lines.
		expect(of([], 700)).toBe(700);
		expect(of([back(1200)])).toBe(0);
		expect(promoOfLinesINR({ lines: [] })).toBe(0);
	});
});

describe('gift card designs in the shop', () => {
	const puja = { from: '2026-09-15', to: '2026-10-25', everyYear: true };

	it('is first in the shop inside its window, every year or that year only, over the year’s end too', () => {
		expect(inSeason(null, '2026-10-01')).toBe(false);
		expect(inSeason(undefined, '2026-10-01')).toBe(false);
		expect(inSeason(puja, '2028-10-01')).toBe(true);
		expect(inSeason(puja, '2028-11-01')).toBe(false);
		const once = { ...puja, everyYear: false };
		expect(inSeason(once, '2026-10-01')).toBe(true);
		expect(inSeason(once, '2027-10-01')).toBe(false);
		const newYear = { from: '2026-12-20', to: '2027-01-05', everyYear: true };
		expect(inSeason(newYear, '2027-12-25')).toBe(true);
		expect(inSeason(newYear, '2028-01-02')).toBe(true);
		expect(inSeason(newYear, '2028-02-02')).toBe(false);
	});

	it('lists live occasions with a live design that has its art, in season first, each with its designs in order', () => {
		const occasions = [
			{ id: 'plain', live: true, position: 0, season: null },
			{ id: 'hidden', live: false, position: 1, season: null },
			{ id: 'puja', live: true, position: 3, season: puja },
			{ id: 'wedding', live: true, position: 2, season: null },
			{ id: 'empty', live: true, position: 4, season: null },
		];
		const designs = [
			{ id: 'p2', occasionId: 'puja', live: true, position: 2, hasArt: true },
			{ id: 'p1', occasionId: 'puja', live: true, position: 1, hasArt: true },
			{ id: 'p3', occasionId: 'puja', live: false, position: 0, hasArt: true },
			{ id: 'w1', occasionId: 'wedding', live: true, position: 0, hasArt: true },
			{ id: 'pl', occasionId: 'plain', live: true, position: 0, hasArt: true },
			{ id: 'h1', occasionId: 'hidden', live: true, position: 0, hasArt: true },
			{ id: 'e1', occasionId: 'empty', live: true, position: 0, hasArt: false },
		];
		const october = shopOccasions(occasions, designs, '2026-10-01');
		expect(october.map((g) => [g.occasion.id, g.inSeason, g.designs.map((d) => d.id)])).toEqual([
			['puja', true, ['p1', 'p2']],
			['plain', false, ['pl']],
			['wedding', false, ['w1']],
		]);
		expect(shopOccasions(occasions, designs, '2026-12-01').map((g) => g.occasion.id)).toEqual([
			'plain',
			'wedding',
			'puja',
		]);
	});

	it('names a design by its occasion, with its own name after it when it has one', () => {
		expect(designLabel('Durga Puja', 'Dhunuchi')).toBe('Durga Puja · Dhunuchi');
		expect(designLabel('Durga Puja', ' ')).toBe('Durga Puja');
		expect(designLabel('Durga Puja', null)).toBe('Durga Puja');
	});
});
