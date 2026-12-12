import { describe, expect, it } from 'vitest';

import { giftCardBackLines, giftCardOnly, refundSplitView } from './refund-split-rows';

import type { CreditNoteRefundSplit } from '@saha-textile/contracts';

/** Brief "Gift cards" A3: a credit note's refund split by how its order was paid. */

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);
const money = (value: number) => `₹${value}`;

const split = (more: Partial<CreditNoteRefundSplit> = {}): CreditNoteRefundSplit => ({
	walletINR: 600,
	restINR: 1800,
	markupINR: 0,
	markupPercent: 0,
	markupWhy: null,
	paidFrom: [{ method: 'upi', gateway: null, reference: 'UTR1' }],
	walletAskable: true,
	giftCardINR: 1200,
	giftCardLots: [
		{
			cardId: 'gc1',
			last4: '7Q4R',
			paidINR: 3000,
			backINR: 1200,
			until: '2027-04-05',
			why: { rule: 'grace', days: 90, cardExpiresOn: '2027-01-10' },
		},
	],
	paidINR: { giftCard: 3000, wallet: 1500, rest: 4500 },
	...more,
});

describe('a refund split by how it was paid', () => {
	it('lists the gift card lots, the rest and the wallet, and each share', () => {
		const view = refundSplitView(split(), 'Back to the UPI it was paid from', t, money);
		expect(view?.rows).toEqual([
			{
				by: 'gc_split_by_card {"last4":"7Q4R"}',
				paidINR: 3000,
				backINR: 1200,
				to: 'gc_split_to_card',
				until: 'gc_split_until {"date":"5 Apr 2027"}',
				why: 'gc_why_grace {"days":90,"date":"10 Jan"}',
			},
			{
				by: 'ord_method_upi',
				paidINR: 4500,
				backINR: 1800,
				to: 'Back to the UPI it was paid from',
				until: '',
				why: '',
			},
			{ by: 'ord_method_wallet', paidINR: 1500, backINR: 600, to: 'rf_how_wallet', until: '', why: '' },
		]);
		expect(view?.share).toBe('gc_split_share {"back":"₹3600","paid":"₹9000","percent":40}');
	});

	it('leaves out ways nobody paid by, names an unknown rest as online, and adds a PayPal mark-up to the wallet', () => {
		const view = refundSplitView(
			split({
				paidFrom: [],
				giftCardLots: undefined,
				markupINR: 30,
				paidINR: { giftCard: 3000, wallet: 0, rest: 0 },
			}),
			'x',
			t,
			money,
		);
		expect(view?.rows).toEqual([]);
		const rest = refundSplitView(
			split({ paidFrom: [], paidINR: { giftCard: 1, wallet: 2, rest: 3 }, markupINR: 30 }),
			'x',
			t,
			money,
		);
		expect(rest?.rows[1]?.by).toBe('ord_method_gateway');
		const older = refundSplitView(
			split({ paidFrom: undefined, paidINR: { giftCard: 1, wallet: 0, rest: 3 } }),
			'x',
			t,
			money,
		);
		expect(older?.rows[1]?.by).toBe('ord_method_gateway');
		expect(rest?.rows[2]?.backINR).toBe(630);
	});

	it('says nothing when no gift card paid, or the server is older', () => {
		expect(refundSplitView(null, 'x', t, money)).toBeNull();
		expect(refundSplitView(split({ giftCardINR: 0 }), 'x', t, money)).toBeNull();
		expect(refundSplitView(split({ giftCardINR: undefined }), 'x', t, money)).toBeNull();
		expect(refundSplitView(split({ paidINR: undefined }), 'x', t, money)).toBeNull();
	});

	it('reads 0% when nothing was paid at all', () => {
		const view = refundSplitView(
			split({ paidINR: { giftCard: 0, wallet: 0, rest: 0 }, giftCardLots: [] }),
			'x',
			t,
			money,
		);
		expect(view?.share).toContain('"percent":0');
	});

	it('knows when all of it goes back to gift cards', () => {
		expect(giftCardOnly(split({ walletINR: 0, restINR: 0 }))).toBe(true);
		expect(giftCardOnly(split())).toBe(false);
		expect(giftCardOnly(split({ walletINR: 0 }))).toBe(false);
		expect(giftCardOnly(split({ walletINR: 0, restINR: 0, giftCardINR: 0 }))).toBe(false);
		expect(giftCardOnly(null)).toBe(false);
	});
});

describe('the gift card share of a Cancel and refund', () => {
	const lot = split().giftCardLots?.[0] as NonNullable<CreditNoteRefundSplit['giftCardLots']>[number];
	const later = { ...lot, cardId: 'gc2', last4: 'BCX4', backINR: 500, until: '2027-12-12' };

	it('names each card, what it gets back, its new date and why', () => {
		const [line] = giftCardBackLines([lot], 1200, t);
		expect(line).toEqual({
			last4: '7Q4R',
			paidINR: 3000,
			amountINR: 1200,
			until: expect.stringContaining('gc_split_until'),
			why: expect.stringContaining('gc_why_grace'),
		});
	});

	it('spreads a part over the lots as the server does, the latest expiry first, each up to what it takes', () => {
		expect(giftCardBackLines([later, lot], 800, t).map((l) => [l.last4, l.amountINR])).toEqual([
			['BCX4', 500],
			['7Q4R', 300],
		]);
		expect(giftCardBackLines([later, lot], 400, t).map((l) => [l.last4, l.amountINR])).toEqual([['BCX4', 400]]);
		expect(giftCardBackLines([], 400, t)).toEqual([]);
	});
});
