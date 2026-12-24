import { describe, expect, it } from 'vitest';

import {
	advanceMoved,
	advanceReadWrongly,
	advanceStanding,
	orderAdvanceKeys,
	type AdvanceCount,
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
