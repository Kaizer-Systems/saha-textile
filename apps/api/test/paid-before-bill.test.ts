import type { TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { thenKey } from '../src/ledger/ledger.service';
import { billPaymentLines, type BillPayment } from '../src/ledger/paid-before-bill';

import { type BenchOptions, ledgerBench, lock } from './api-books-ledger';

/**
 * A bill paid before the books owed anything on it (date rules, B-04): the money is an advance on the day it left, and is
 * set against the bill on the day the bill's own entry stands. One payment, two entries, posted and turned round together.
 */

beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T06:30:00.000Z') }));
afterAll(() => void vi.useRealTimers());

const TX: TransactionContext = { session: 'tx' };
const BILL = { key: 'purchaseEntry:pe_1', day: '2026-11-03', called: 'PE/26-27/000031 · Mahalaxmi Weaves' };
const PAID: BillPayment = { paidOn: '2026-10-28', amountINR: 20_000, tdsINR: 0, from: { id: 'led_bank' } };

/** The books with the suppliers' own ledgers, and a bill of ₹42,000 whose entry stands on `billOn`. */
const books = (options: BenchOptions = {}) => {
	const bench = ledgerBench(options);
	const [creditors] = bench.ledgers.filter((ledger) => ledger['id'] === 'led_creditors');
	bench.ledgers.push(
		{ ...creditors, id: 'led_suppliers', systemKey: 'creditors_control', roles: ['creditors_control'] },
		{ ...creditors, id: 'led_ahead', systemKey: 'advances_to_suppliers', roles: ['advances_to_suppliers'] },
	);
	const bill = (billOn: string) =>
		bench.service.post(
			{
				date: billOn,
				narration: 'Bill MW/118 · Mahalaxmi Weaves',
				lines: [
					{ ledger: { role: 'purchases' }, debitPaise: 42_000_00, locationId: 'loc_shop' },
					{ ledger: { role: 'creditors_control' }, creditPaise: 42_000_00, locationId: 'loc_shop' },
				],
				source: { type: 'purchaseEntry', id: 'pe_1', number: 'PE/26-27/000031' },
				idempotencyKey: BILL.key,
			},
			TX,
		);
	const pay = async (payment: BillPayment = PAID, late?: 'automatic') =>
		bench.service.post(
			{
				date: payment.paidOn,
				narration: 'Payment to Mahalaxmi Weaves',
				source: { type: 'supplierPayment', id: 'pay_1', number: 'PE/26-27/000031' },
				idempotencyKey: 'supplierPayment:pay_1',
				...(await billPaymentLines(bench.service, BILL, payment, 'loc_shop', TX, 'adm_ca')),
				...(late ? { late } : {}),
			},
			TX,
			'adm_ca',
		);
	/** The payment's entries: the day, the key, and what each ledger moves in rupees. */
	const entries = () =>
		bench.vouchers
			.filter((voucher) => voucher.source?.type === 'supplierPayment')
			.map((voucher) => [
				voucher.date,
				voucher.idempotencyKey,
				voucher.lines.map((l) => [l.ledgerId, (l.debitPaise - l.creditPaise) / 100]),
			]);
	return { ...bench, bill, pay, entries };
};
const ADVANCE = [
	['led_ahead', 20_000],
	['led_bank', -20_000],
];
const AGAINST = [
	['led_suppliers', 20_000],
	['led_ahead', -20_000],
];
const KEY = 'supplierPayment:pay_1';

describe('a payment before the bill’s own entry', () => {
	it('is an advance on its day, set against the bill on the bill’s, and once only when sent again', async () => {
		const { bill, pay, entries, vouchers } = books();
		await bill('2026-11-03');
		const first = await pay();
		const both = [
			['2026-10-28', KEY, ADVANCE],
			['2026-11-03', thenKey(KEY), AGAINST],
		];
		expect(entries()).toEqual(both);
		expect(vouchers.at(-1)?.narration).toBe(
			'Paid ahead on 2026-10-28, set against PE/26-27/000031 · Mahalaxmi Weaves',
		);
		expect(await pay()).toEqual(first);
		expect(entries()).toEqual(both);
	});

	it('goes by the day the bill’s entry stands on, not the day on the paper', async () => {
		// The goods came on 3 November, and November was shut by then: the bill was booked on 1 December.
		const { bill, pay, entries } = books();
		await bill('2026-12-01');
		await pay({ ...PAID, paidOn: '2026-11-10' });
		expect(entries()).toEqual([
			['2026-11-10', KEY, ADVANCE],
			['2026-12-01', thenKey(KEY), AGAINST],
		]);
	});

	it('pays the supplier from the bill’s day on, and by the paper’s day while the bill has no entry yet', async () => {
		const settled = [
			['led_suppliers', 20_000],
			['led_bank', -20_000],
		];
		const { bill, pay, entries } = books();
		await bill('2026-11-03');
		await pay({ ...PAID, paidOn: '2026-11-03' });
		expect(entries()).toEqual([['2026-11-03', KEY, settled]]);
		// Books being caught up, which take the payment first.
		const before = books();
		await before.pay();
		expect(before.entries()).toEqual([
			['2026-10-28', KEY, ADVANCE],
			['2026-11-03', thenKey(KEY), AGAINST],
		]);
	});

	it('takes both entries to an open day by itself when their months are shut, the second never before the first', async () => {
		const shut = (...months: string[]) => ({ locks: months.map((month) => lock(month, 'purchases', 'locked')) });
		const only = books(shut('2026-11'));
		await only.pay();
		expect(only.entries().map(([day]) => day)).toEqual(['2026-10-28', '2026-12-01']);
		// October and November shut: the advance is booked on 1 December, and is set against the bill the same day.
		const each = books(shut('2026-10', '2026-11'));
		await each.pay(PAID, 'automatic');
		expect(each.entries().map(([day]) => day)).toEqual(['2026-12-01', '2026-12-01']);
	});
});

describe('such a payment undone', () => {
	const undo = (made: ReturnType<typeof books>, date: string) =>
		made.service.reverseByKey(KEY, { date, reason: 'Paid twice', idempotencyKey: `${KEY}:reversed` }, TX, 'adm_ca');

	it('turns both entries round, each never before its own day, and nothing is left on either ledger', async () => {
		const made = books();
		await made.pay();
		await undo(made, '2026-10-30');
		expect(made.entries().slice(2)).toEqual([
			[
				'2026-10-30',
				`${KEY}:reversed`,
				[
					['led_ahead', -20_000],
					['led_bank', 20_000],
				],
			],
			[
				'2026-11-03',
				thenKey(`${KEY}:reversed`),
				[
					['led_suppliers', -20_000],
					['led_ahead', 20_000],
				],
			],
		]);
		const [paid, against, ...back] = made.vouchers;
		expect(back.map((voucher) => voucher.reversalOfId)).toEqual([paid?.id, against?.id]);
		// Undone again: nothing more is posted.
		await undo(made, '2026-12-20');
		expect(made.vouchers).toHaveLength(4);
	});

	it('is held by what holds either entry', async () => {
		const held = async (part: 0 | 1) => {
			const made = books({
				parts: {
					bankLines: { linesHolding: async (id: string) => (id === made.vouchers[part]?.id ? ['bl_1'] : []) },
				},
			});
			await made.pay();
			return made.service.undoHold([KEY], '2026-12-20');
		};
		expect([await held(0), await held(1)]).toEqual(['undo_bank_matched', 'undo_bank_matched']);
	});
});

describe('the ledger lines', () => {
	it('are all at the location the payment is booked at', async () => {
		const { service } = books();
		const { lines, then } = await billPaymentLines(service, BILL, PAID, 'loc_godown', TX, null);
		expect([...lines, ...(then?.lines ?? [])].map(({ locationId }) => locationId)).toEqual(
			Array.from({ length: 4 }, () => 'loc_godown'),
		);
	});
});
