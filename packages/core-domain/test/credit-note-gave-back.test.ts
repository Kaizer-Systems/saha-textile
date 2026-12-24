import type { CreditNoteRefund } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	gaveBackFromEntries,
	gaveBackINR,
	gaveBackWith,
	keptOnAccountFrom,
	noteGaveBack,
	noteLeftINR,
	noteMovedINR,
	type RefundEntry,
} from '../src/index';

/** What a credit note's refund really gave back (review R1-01, R1-06), and how release step 0115 reads it from old refunds. */
const refund = (patch: Partial<CreditNoteRefund> = {}): CreditNoteRefund => ({
	status: 'paid',
	paidAt: null,
	paidBy: null,
	method: null,
	reference: null,
	voucherId: null,
	paymentId: null,
	currency: null,
	amount: null,
	wallet: null,
	buyerAsked: null,
	...patch,
});
const entries =
	(rows: Record<string, RefundEntry>) =>
	(id: string): RefundEntry | null =>
		rows[id] ?? null;
const entry = (fromCustomersINR: number, source = 'creditNoteRefund'): RefundEntry => ({ source, fromCustomersINR });

describe('what a refund gave back', () => {
	it('is what it says, by way, each way once and none with nothing', () => {
		const back = gaveBackWith(
			[{ way: 'set_off', amountINR: 1_000.1 }],
			[
				{ way: 'gateway', amountINR: 500.05 },
				{ way: 'gateway', amountINR: 0.05 },
				{ way: 'wallet', amountINR: 0 },
			],
		);
		expect(back).toEqual([
			{ way: 'set_off', amountINR: 1_000.1 },
			{ way: 'gateway', amountINR: 500.1 },
		]);
		expect(gaveBackINR(back)).toBe(1_500.2);
		expect(gaveBackINR(back, ['gateway'])).toBe(500.1);
	});

	it('is nothing while due but for a part set off, and unknown on a settled refund that does not say', () => {
		expect(noteGaveBack(null)).toEqual([]);
		expect(noteGaveBack(refund({ status: 'due' }))).toEqual([]);
		expect(noteGaveBack(refund({ status: 'due', setOffINR: 700 }))).toEqual([{ way: 'set_off', amountINR: 700 }]);
		expect(noteGaveBack(refund())).toBeNull();
	});

	it('says what is left of the note, and what a settled refund moved', () => {
		const due = { totalINR: 4_680, refund: refund({ status: 'due', setOffINR: 680 }) };
		expect(noteLeftINR(due)).toBe(4_000);
		const paid = { totalINR: 4_680, refund: refund({ gaveBack: [{ way: 'cash', amountINR: 2_680 }] }) };
		expect(noteLeftINR(paid)).toBe(2_000);
		expect(noteMovedINR(paid)).toBe(2_680);
		// Saved before: nothing is left of it, and it moved the note's total.
		expect(noteLeftINR({ totalINR: 4_680, refund: refund() })).toBe(0);
		expect(noteMovedINR({ totalINR: 4_680, refund: refund() })).toBe(4_680);
	});
});

describe('the amount of an older refund, from its own entries', () => {
	it('is what the refund’s entry took from Customers, not the note’s total', () => {
		expect(
			gaveBackFromEntries(refund({ method: 'bank_transfer', voucherId: 'v1' }), entries({ v1: entry(2_680) })),
		).toEqual([{ way: 'bank_transfer', amountINR: 2_680 }]);
	});

	it('adds the wallet’s and the gift cards’ shares, each from its own entry, and the part set off', () => {
		expect(
			gaveBackFromEntries(
				refund({
					method: 'gateway',
					voucherId: 'v1',
					setOffINR: 300,
					wallet: { amountINR: 1_000, paymentId: 'p2', voucherId: 'v2', reference: 'WCN1' },
					giftCard: { amountINR: 500, voucherId: 'v3', reference: 'GCN1', lots: [] },
				}),
				entries({ v1: entry(2_000), v2: entry(1_000), v3: entry(500) }),
			),
		).toEqual([
			{ way: 'set_off', amountINR: 300 },
			{ way: 'wallet', amountINR: 1_000 },
			{ way: 'gift_card', amountINR: 500 },
			{ way: 'gateway', amountINR: 2_000 },
		]);
	});

	it('reads each payment’s part from its own entry, and not the first one twice', () => {
		const part = (paymentId: string, how: 'gateway' | 'cash', amountINR: number, voucherId: string) => ({
			paymentId,
			how,
			amountINR,
			currency: null,
			amount: null,
			reference: 'r',
			ledgerId: null,
			voucherId,
		});
		expect(
			gaveBackFromEntries(
				refund({
					method: 'gateway',
					voucherId: 'v1',
					parts: [part('p1', 'gateway', 700, 'v1'), part('p2', 'cash', 300, 'v2')],
				}),
				entries({ v1: entry(700), v2: entry(300) }),
			),
		).toEqual([
			{ way: 'gateway', amountINR: 700 },
			{ way: 'cash', amountINR: 300 },
		]);
	});

	it('reads gift cards alone once, and a refund settled wholly by a set-off', () => {
		expect(
			gaveBackFromEntries(
				refund({
					method: 'gift_card',
					voucherId: 'v3',
					giftCard: { amountINR: 500, voucherId: 'v3', reference: 'GCN1', lots: [] },
				}),
				entries({ v3: entry(500) }),
			),
		).toEqual([{ way: 'gift_card', amountINR: 500 }]);
		expect(gaveBackFromEntries(refund({ status: 'kept', method: 'set_off', setOffINR: 900 }), entries({}))).toEqual(
			[{ way: 'set_off', amountINR: 900 }],
		);
	});

	it('tells a lost dispute from a refund made in PayPal by the entry that took the money', () => {
		const made = refund({ method: 'paypal', voucherId: 'v1' });
		expect(gaveBackFromEntries(made, entries({ v1: entry(4_000, 'paymentDispute') }))).toEqual([
			{ way: 'dispute', amountINR: 4_000 },
		]);
		expect(gaveBackFromEntries(made, entries({ v1: entry(4_680, 'paypalRefund') }))).toEqual([
			{ way: 'paypal', amountINR: 4_680 },
		]);
	});

	it('is not guessed at when an entry is missing or the refund names none', () => {
		expect(gaveBackFromEntries(refund({ method: 'upi', voucherId: 'gone' }), entries({}))).toBeNull();
		expect(gaveBackFromEntries(refund({ method: 'upi' }), entries({}))).toBeNull();
		expect(gaveBackFromEntries(refund({ status: 'kept' }), entries({}))).toBeNull();
	});
});

describe('a note kept on a business buyer’s own account before the amount was kept', () => {
	const kept = (patch: Partial<Parameters<typeof keptOnAccountFrom>[0]> = {}) =>
		keptOnAccountFrom({
			noteTotalINR: 4_680,
			onlyNote: true,
			invoicedINR: 9_360,
			receivedBeforeINR: 9_360,
			receivedEverINR: 9_360,
			...patch,
		});

	it('kept nothing on an order nobody paid on, and all of the note on an order paid in full before it', () => {
		expect(kept({ receivedBeforeINR: 0, receivedEverINR: 0 })).toEqual([]);
		expect(kept()).toEqual([{ way: 'account', amountINR: 4_680 }]);
	});

	it('is for a person in between', () => {
		expect(kept({ receivedBeforeINR: 5_000, receivedEverINR: 5_000 })).toBeNull();
		expect(kept({ receivedBeforeINR: 0 })).toBeNull();
		expect(kept({ onlyNote: false })).toBeNull();
		expect(kept({ invoicedINR: 0 })).toBeNull();
	});
});
