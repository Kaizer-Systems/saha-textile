import { describe, expect, it } from 'vitest';

import {
	advanceMoved,
	advanceMoves,
	advanceReadWrongly,
	advanceStanding,
	debtLeftByTakeBack,
	orderAdvanceKeys,
	owedAgainKey,
	takenBackDebts,
	type AdvanceCount,
	type AdvanceMove,
	type AdvanceStep,
} from '../src/ledger/order-advance';

const ADV = 'led_adv';
const entry = (debitPaise: number, creditPaise: number, reversedById: string | null = null) => ({
	reversedById,
	lines: [
		{ ledgerId: ADV, locationId: 'loc', debitPaise, creditPaise: 0, narration: '' },
		{ ledgerId: ADV, locationId: 'loc', debitPaise: 0, creditPaise, narration: '' },
		{ ledgerId: 'led_bank', locationId: 'loc', debitPaise: 999, creditPaise: 0, narration: '' },
	] as never,
});
const receipt = entry(0, 1_050_000);
const moved = entry(210_000, 210_000);

describe('what an entry still leaves in an order’s Customer advance (R2-06)', () => {
	it.each<
		[string, Parameters<typeof advanceStanding>[0], Parameters<typeof advanceStanding>[1], AdvanceCount, number]
	>([
		['never posted', null, null, 'net', 0],
		['a receipt standing', receipt, null, 'net', 1_050_000],
		['an invoice standing', entry(1_050_000, 0), null, 'net', -1_050_000],
		['a receipt reversed, whatever key the reversal has', { ...receipt, reversedById: 'jv_9' }, null, 'net', 0],
		[
			'reversed, its undo read as well: not taken off twice',
			{ ...receipt, reversedById: 'jv_9' },
			entry(1_050_000, 0),
			'net',
			0,
		],
		['an older undo not linked to it', receipt, entry(1_050_000, 0), 'net', 0],
		['an older undo of part of it', receipt, entry(50_000, 0), 'net', 1_000_000],
		['held money, for the order it came to', moved, null, 'in', 210_000],
		['held money, for the order it left', moved, null, 'out', -210_000],
		['held money reversed, for the order it came to', { ...moved, reversedById: 'jv_9' }, null, 'in', 0],
		['held money reversed, for the order it left', { ...moved, reversedById: 'jv_9' }, null, 'out', 0],
		['held money undone apart, for the order it came to', moved, moved, 'in', 0],
		['held money undone apart, for the order it left', moved, moved, 'out', 0],
	])('%s', (_name, one, apart, counts, paise) => {
		expect(advanceStanding(one, apart, counts, ADV) + 0).toBe(paise);
	});

	it('reads only the advance’s own lines', () => {
		expect(advanceMoved(receipt, 'net', 'led_bank')).toBe(-999);
		expect(advanceMoved(receipt, 'net', 'led_other')).toBe(0);
	});
});

describe('the entries that move an order’s advance', () => {
	it('names each by its key, an undo apart only for a receipt', () => {
		const keys = orderAdvanceKeys({
			orderId: 'ord',
			payments: [
				{ id: 'p1', method: 'cheque' },
				{ id: 'p2', method: 'heldMoney' },
			],
			usedOnPaymentIds: ['p3'],
			invoiceIds: ['i'],
			refundIds: ['r'],
			disputeIds: ['d'],
			debitNoteIds: ['n'],
			giftCardIds: ['g'],
		});
		expect(keys.map((one) => [one.key, one.counts, one.undoneApart])).toEqual([
			['receipt:p1', 'net', 'receipt:p1:void'],
			['receipt:p2', 'in', 'receipt:p2:void'],
			['receipt:p3', 'out', 'receipt:p3:void'],
			['taxInvoice:i', 'net', null],
			['refundVoucher:r', 'net', null],
			['paypalRefund:cancellation:ord', 'net', null],
			['paymentDispute:d:lost', 'net', null],
			['debitNote:n', 'net', null],
			['giftCardSale:g', 'net', null],
			['giftCardSale:g:undone', 'net', null],
		]);
	});
});

describe('entries that read the advance wrongly, added up again', () => {
	const step = (number: string, what: AdvanceStep['what'], movedPaise: number, toDebtorsPaise = 0): AdvanceStep => ({
		number,
		what,
		movedPaise,
		toDebtorsPaise,
	});
	const paid = step('RV-1', 'pays', 1_050_000);
	const back = step('RV-2', 'other', -1_050_000);
	it.each<[string, AdvanceStep[], { number: string; paise: number }[]]>([
		['nothing posted', [], []],
		['paid, then invoiced', [paid, step('INV', 'uses', -1_050_000)], []],
		['bounced, then invoiced on credit', [paid, back, step('INV', 'uses', 0)], []],
		[
			'bounced, then invoiced from the money that went back',
			[paid, back, step('INV', 'uses', -1_050_000)],
			[{ number: 'INV', paise: 1_050_000 }],
		],
		['invoiced first, bounced after: the invoice was right', [paid, step('INV', 'uses', -1_050_000), back], []],
		[
			'one of two receipts bounced: only the part beyond the other',
			[paid, step('RV-3', 'pays', 400_000), back, step('INV', 'uses', -1_050_000)],
			[{ number: 'INV', paise: 650_000 }],
		],
		[
			'paid again after the wrong invoice, put against Debtors',
			[paid, back, step('INV', 'uses', -1_050_000), step('RV-4', 'pays', 0, 1_050_000)],
			[
				{ number: 'INV', paise: 1_050_000 },
				{ number: 'RV-4', paise: 1_050_000 },
			],
		],
		[
			'paid again after it, filling the advance',
			[paid, back, step('INV', 'uses', -1_050_000), step('RV-4', 'pays', 1_050_000)],
			[{ number: 'INV', paise: 1_050_000 }],
		],
		[
			'paid more than was short: only what was short is named',
			[paid, back, step('INV', 'uses', -300_000), step('RV-4', 'pays', 0, 1_050_000)],
			[
				{ number: 'INV', paise: 300_000 },
				{ number: 'RV-4', paise: 300_000 },
			],
		],
		[
			'an ordinary receipt after a credit invoice',
			[step('INV', 'uses', 0), step('RV-4', 'pays', 0, 1_050_000)],
			[],
		],
	])('%s', (_name, steps, wrong) => {
		expect(advanceReadWrongly(steps)).toEqual(wrong);
	});
});

describe('what a receipt taken back leaves owed in Customers', () => {
	const at = (date: string, locationId: string, inr: number): AdvanceMove => ({ date, locationId, paise: inr * 100 });
	const [NOV10, NOV15, NOV20, NOV22, NOV25] = ['2026-11-10', '2026-11-15', '2026-11-20', '2026-11-22', '2026-11-25'];
	/** The answer in rupees, as worked out by hand: [day, place, amount]. The moves are read once the receipt is reversed. */
	it.each<[string, AdvanceMove[], string, number, [string, string, number][]]>([
		['before any invoice: nothing was used, nothing is owed', [], NOV15, 10_500, []],
		[
			'after the invoice: all of it, from the day it is taken back',
			[at(NOV10, 'A', -10_500)],
			NOV15,
			10_500,
			[[NOV15, 'A', 10_500]],
		],
		[
			'returned by the bank before the invoice, entered after it: owed from the invoice’s day',
			[at(NOV20, 'A', -10_500)],
			NOV15,
			10_500,
			[[NOV20, 'A', 10_500]],
		],
		[
			'returned before two invoices: each part from its own invoice’s day',
			[at(NOV20, 'A', -6_000), at(NOV25, 'A', -4_500)],
			NOV15,
			10_500,
			[
				[NOV20, 'A', 6_000],
				[NOV25, 'A', 4_500],
			],
		],
		[
			'after a part delivery: only what was invoiced',
			[at(NOV20, 'A', -6_000)],
			NOV22,
			10_500,
			[[NOV22, 'A', 6_000]],
		],
		[
			'one of two receipts: the other still pays',
			[at(NOV10, 'A', 5_500), at(NOV20, 'A', -10_500)],
			NOV22,
			5_000,
			[[NOV22, 'A', 5_000]],
		],
		[
			'one of two receipts, part invoiced: the other covers it',
			[at(NOV10, 'A', 6_500), at(NOV20, 'A', -6_000)],
			NOV22,
			4_000,
			[],
		],
		[
			'short from before as well: only this receipt’s part',
			[at(NOV10, 'A', -8_000), at(NOV20, 'A', -5_000)],
			NOV22,
			5_000,
			[[NOV22, 'A', 5_000]],
		],
		['a receipt that went to Customers put nothing in', [at(NOV20, 'A', -5_000)], NOV22, 0, []],
		['a later receipt has already filled it', [at(NOV20, 'A', -5_000), at(NOV25, 'A', 5_000)], NOV22, 5_000, []],
		[
			'a later receipt filled a part of it',
			[at(NOV20, 'A', -5_000), at(NOV25, 'A', 2_000)],
			NOV22,
			5_000,
			[[NOV22, 'A', 3_000]],
		],
		[
			'invoices from two shops: each shop its own',
			[at(NOV20, 'A', -6_000), at(NOV22, 'B', -4_500)],
			NOV22,
			10_500,
			[
				[NOV22, 'B', 4_500],
				[NOV22, 'A', 6_000],
			],
		],
		[
			'two shops, a part taken back: the last invoice is the one left unpaid',
			[at(NOV10, 'C', 7_500), at(NOV20, 'A', -6_000), at(NOV22, 'B', -4_500)],
			NOV25,
			3_000,
			[[NOV25, 'B', 3_000]],
		],
		[
			'received at one shop, invoiced at both: the money left there covers its own invoice',
			[at(NOV10, 'A', 5_500), at(NOV20, 'A', -3_000), at(NOV22, 'B', -7_500)],
			NOV25,
			5_000,
			[[NOV25, 'B', 5_000]],
		],
	])('%s', (_name, moves, on, putInINR, expected) => {
		const owed = debtLeftByTakeBack(moves, on, putInINR * 100);
		expect(owed.flatMap(({ date, places }) => places.map((p) => [date, p.locationId, p.paise / 100]))).toEqual(
			expected,
		);
		// Never more than the receipt had put in, nor than the advance is short of.
		const sum = (rows: readonly { paise: number }[]) => rows.reduce((total, row) => total + row.paise, 0);
		expect(sum(owed.flatMap(({ places }) => places))).toBe(Math.min(putInINR * 100, Math.max(0, -sum(moves))));
	});

	it.each<[string, number, number[], number[]]>([
		['nothing short', 0, [500], []],
		['money still held', 200, [500], []],
		['one payment, all of it', -500, [500], [500]],
		['two payments, the earliest first, the second for the rest', -700, [500, 500], [500, 200]],
		['a payment that had put nothing in', -700, [0, 500], [500]],
		['short by more than they put in: the rest is not theirs', -900, [500], [500]],
	])('leaves with each payment taken back: %s', (_name, held, putIn, expected) => {
		const owed = takenBackDebts(
			[at(NOV10, 'A', held)],
			putIn.map((inr) => ({ putInPaise: inr * 100 })),
		);
		expect(owed.map(({ owedPaise }) => owedPaise / 100)).toEqual(expected);
	});

	const line = (ledgerId: string, locationId: string, debitPaise: number, creditPaise: number) => ({
		ledgerId,
		locationId,
		debitPaise,
		creditPaise,
	});
	const posted = (key: string, date: string, lines: ReturnType<typeof line>[], reversedById: string | null = null) =>
		({ idempotencyKey: key, date, lines, reversedById }) as never;
	const documents = {
		orderId: 'ord',
		payments: [
			{ id: 'p1', method: 'bankTransfer', state: 'void' },
			{ id: 'p2', method: 'upi', state: 'received' },
			{ id: 'p3', method: 'upi', state: 'void' },
		],
		usedOnPaymentIds: [],
		invoiceIds: ['ti'],
		refundIds: [],
		disputeIds: [],
		debitNoteIds: [],
		giftCardIds: [],
	};

	it('reads an order’s standing entries place by place, and what an earlier take-back left owed', async () => {
		const byKey: Record<string, unknown> = {
			'receipt:p1': posted('receipt:p1', NOV10, [line(ADV, 'A', 0, 900)], 'jv_9'),
			'receipt:p2': posted('receipt:p2', NOV15, [line('bank', 'A', 500, 0), line(ADV, 'A', 0, 500)]),
			'receipt:p3': posted('receipt:p3', NOV15, [line(ADV, 'A', 0, 70)]),
			'receipt:p3:void': posted('receipt:p3:void', NOV20, [line(ADV, 'A', 70, 0)]),
			'taxInvoice:ti': posted('taxInvoice:ti', NOV20, [line(ADV, 'A', 900, 0), line(ADV, 'B', 100, 0)]),
		};
		const ofPayment: Record<string, unknown[]> = {
			p1: [
				posted('receipt:p1', NOV10, [line(ADV, 'A', 0, 900)], 'jv_9'),
				posted(owedAgainKey('p1', 1), NOV20, [line('debtors', 'A', 400, 0), line(ADV, 'A', 0, 400)]),
				posted(null as never, NOV20, [line(ADV, 'A', 0, 1)]),
			],
			p3: [],
		};
		const asked: string[] = [];
		const moves = await advanceMoves(
			documents,
			{
				byKey: async (key) => (byKey[key] ?? null) as never,
				ofPayment: async (id) => {
					asked.push(id);
					return ofPayment[id] as never;
				},
			},
			ADV,
		);
		expect(moves).toEqual([
			{ date: NOV15, locationId: 'A', paise: 500 },
			{ date: NOV20, locationId: 'A', paise: -900 },
			{ date: NOV20, locationId: 'B', paise: -100 },
			{ date: NOV20, locationId: 'A', paise: 400 },
		]);
		// Only payments taken back are asked what they left owed.
		expect(asked).toEqual(['p1', 'p3']);
	});
});
