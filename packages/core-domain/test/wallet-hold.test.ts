import type { WalletEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { disputeWalletHolds, heldOfEntryINR, paymentMoneyLeftINR } from '../src/disputes/wallet-hold';

/** What an open payment dispute holds in the customer's wallet (wallet brief version 2, approved 30 Nov 2026). */

type Move = Partial<Pick<WalletEntry, 'kind' | 'orderId' | 'from' | 'document'>> & { amountINR: number };

/** A wallet's entries from its first one on, with the balance after each. */
function walletOf(...moves: Move[]): WalletEntry[] {
	let balance = 0;
	return moves.map(
		(move, index) =>
			({
				kind: 'refund',
				orderId: 'ord_1',
				document: { type: 'creditNote', id: `cn_${index}`, number: null },
				balanceAfterINR: Math.round((balance += move.amountINR) * 100) / 100,
				...move,
			}) as WalletEntry,
	);
}
const of = (paymentId: string, amountINR: number) => [{ paymentId, amountINR }];
const PAYPAL = { orderId: 'ord_1', paymentId: 'pay_pp' };
const none = new Map<string, string>();
const left = (entries: WalletEntry[], vouchers: ReadonlyMap<string, string> = none) =>
	paymentMoneyLeftINR(entries, PAYPAL, vouchers);

describe('what is left in the wallet of a payment’s refunds', () => {
	it('adds the payment’s own share of each refund of its order, and no other', () => {
		expect(left([])).toBe(0);
		expect(
			left(
				walletOf(
					{ amountINR: 500, from: of('pay_pp', 500) },
					{ amountINR: 600.1, from: [...of('pay_pp', 300.05), ...of('pay_upi', 300.05)] },
					{ amountINR: 200, from: of('pay_upi', 200) },
					{ amountINR: 900, from: of('pay_pp', 900), orderId: 'ord_2' },
				),
			),
		).toBe(800.05);
	});

	it('takes off what left again: a refund undone, paid in PayPal instead, or taken back by a lost dispute', () => {
		const refund: Move = { amountINR: 500, from: of('pay_pp', 500) };
		for (const kind of ['refund_undone', 'paid_in_paypal', 'taken_back_dispute'] as const)
			expect(left(walletOf(refund, refund, { kind, amountINR: -500, from: of('pay_pp', 500) }))).toBe(500);
		// Never below nothing: what is taken off a payment twice stays nothing.
		const undone: Move = { kind: 'refund_undone', amountINR: -500, from: of('pay_pp', 500) };
		expect(left(walletOf({ amountINR: 2_000, orderId: 'ord_2' }, refund, undone, undone, refund))).toBe(500);
	});

	it('counts what was spent as gone, also when other money came in after it', () => {
		expect(
			left(
				walletOf(
					{ amountINR: 500, from: of('pay_pp', 500) },
					{ kind: 'spent', amountINR: -400, orderId: 'ord_2' },
					{ amountINR: 1_000, from: of('pay_9', 1_000), orderId: 'ord_2' },
				),
			),
		).toBe(100);
	});

	it('reads an entry from before entries named their payments by its voucher’s payment, else whole', () => {
		const voucher = (id: string): Move => ({
			amountINR: 100,
			document: { type: 'refundVoucher', id, number: null },
		});
		const vouchers = new Map([
			['rf_pp', 'pay_pp'],
			['rf_upi', 'pay_upi'],
		]);
		expect(left(walletOf(voucher('rf_pp'), voucher('rf_upi'), voucher('rf_gone')), vouchers)).toBe(200);
		expect(left(walletOf({ amountINR: 300 }))).toBe(300);
	});
});

describe('what each open case of an order holds', () => {
	const payments = [
		{ id: 'pay_pp', amount: 60, amountINR: 6_300 },
		{ id: 'pay_two', amount: 30, amountINR: 3_150 },
	];
	type Case = { paymentId: string; amount: number; otherCases?: never };
	const holds = (cases: Case[], leftOf: Record<string, number>, freeINR: number) =>
		disputeWalletHolds({
			cases: cases.map((each, index) => ({ id: `pdp_${index}`, ...each })),
			payments,
			leftINR: (paymentId) => leftOf[paymentId] ?? 0,
			freeINR,
		});

	it('holds the payment’s money, up to the disputed amount and to what the wallet has free', () => {
		expect(holds([{ paymentId: 'pay_pp', amount: 60 }], { pay_pp: 500 }, 900)).toEqual([500]);
		expect(holds([{ paymentId: 'pay_pp', amount: 3 }], { pay_pp: 500 }, 900)).toEqual([315]);
		expect(holds([{ paymentId: 'pay_pp', amount: 60 }], { pay_pp: 500 }, 200)).toEqual([200]);
		expect(holds([{ paymentId: 'pay_pp', amount: 60 }], { pay_pp: 500 }, -10)).toEqual([0]);
		expect(holds([{ paymentId: 'pay_gone', amount: 60 }], { pay_gone: 500 }, 900)).toEqual([0]);
	});

	it('holds for a case of another part that waits for this one to close too, up to the whole payment', () => {
		const waits = (amount: number) => ({ paymentId: 'pay_pp', amount: 3, otherCases: [{ amount }] as never });
		expect(holds([waits(2)], { pay_pp: 900 }, 900)).toEqual([525]);
		expect(holds([waits(60)], { pay_pp: 900 }, 900)).toEqual([900]);
		expect(holds([waits(3)], { pay_pp: 900 }, 900)).toEqual([315]);
	});

	it('holds a rupee once: the older case first, then the next one what is left', () => {
		expect(
			holds(
				[
					{ paymentId: 'pay_pp', amount: 3 },
					{ paymentId: 'pay_pp', amount: 60 },
				],
				{ pay_pp: 500 },
				900,
			),
		).toEqual([315, 185]);
		expect(
			holds(
				[
					{ paymentId: 'pay_pp', amount: 60 },
					{ paymentId: 'pay_two', amount: 30 },
				],
				{ pay_pp: 300, pay_two: 300 },
				500,
			),
		).toEqual([300, 200]);
	});
});

describe('what an entry that takes money out again lets go of', () => {
	const cases = [
		{ id: 'a', paymentId: 'pay_pp', amount: 60, walletHeldINR: 200 },
		{ id: 'b', paymentId: 'pay_pp', amount: 60, walletHeldINR: 100 },
		{ id: 'c', paymentId: 'pay_two', amount: 30, walletHeldINR: 50 },
	];
	const document = { type: 'creditNote', id: 'cn_1', number: null } as const;

	it('lets go of what is held of its own payments, each up to its share', () => {
		const from = [...of('pay_pp', 250), ...of('pay_two', 80)];
		expect(heldOfEntryINR({ amountINR: -330, from, document }, cases, none)).toBe(300);
		expect(heldOfEntryINR({ amountINR: -330, from: of('pay_upi', 330), document }, cases, none)).toBe(0);
		expect(heldOfEntryINR({ amountINR: -330, from, document }, [], none)).toBe(0);
	});
});
