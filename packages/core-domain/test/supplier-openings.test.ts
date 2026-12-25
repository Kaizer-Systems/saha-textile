import type { ExpenseBill, PartyOpening, PaymentVoucher, PurchaseEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { payablePapers, supplierAdvanceHeld, supplierStatement } from '../src/purchasing/supplier-account';

/** A supplier's opening balances beside their bills: what is owed, what they hold, and the statement. */

const opening = (over: Record<string, unknown> = {}) =>
	({
		id: 'open_1',
		businessId: 'sup_1',
		partyName: 'Nila Traders',
		side: 'payable',
		kind: 'bill',
		status: 'standing',
		number: 'NT/118',
		date: '2026-02-10',
		dueOn: '2026-02-25',
		amountINR: 47_200,
		paidINR: 20_000,
		note: null,
		locationId: 'loc_1',
		...over,
	}) as unknown as PartyOpening;
const share = (over: object = {}) => ({
	setOffId: 'adv_1',
	number: 'JV/7',
	date: '2026-11-10',
	amountINR: 5_000,
	from: 'advance' as const,
	...over,
});
const undone = { on: '2026-11-12', reason: 'Wrong bill', at: '2026-11-12T05:00:00.000Z', by: null, number: 'JV/9' };

describe('a supplier’s opening balances', () => {
	it('are owed for what is left on each bill that stands; a customer’s, an advance and one undone are not', () => {
		const papers = payablePapers({
			entries: [],
			expenseBills: [],
			selfInvoices: [],
			openings: [
				opening(),
				opening({ id: 'open_2', dueOn: null }),
				opening({ side: 'receivable' }),
				opening({ kind: 'advance' }),
				opening({ status: 'undone' }),
			],
		});
		expect(papers.map(({ id, kind, dueOn, leftINR }) => [id, kind, dueOn, leftINR])).toEqual([
			['open_1', 'openingBill', '2026-02-25', 27_200],
			['open_2', 'openingBill', '2026-02-10', 27_200],
		]);
		expect(papers[0]).toMatchObject({ billNumber: 'NT/118', supplierId: 'sup_1', totalINR: 47_200 });
	});

	it('leave with the supplier what no bill has used of the advances, old and new', () => {
		const held = supplierAdvanceHeld({
			vouchers: [
				{ against: { kind: 'supplierAdvance' }, status: 'paid', amountINR: 1_000 },
				{ against: { kind: 'supplierAdvance' }, status: 'cancelled', amountINR: 9_000 },
				{ against: { kind: 'expenseBill' }, status: 'paid', amountINR: 400 },
			] as unknown as PaymentVoucher[],
			expenseBills: [{ setOffs: [{ amountINR: 300 }] }, {}] as unknown as ExpenseBill[],
			entries: [
				{ businessSetOffs: [share({ amountINR: 200 }), share({ amountINR: 50, undone })] },
				// A set-off between the two accounts used no advance.
				{ businessSetOffs: [share({ amountINR: 77, from: undefined })] },
			] as unknown as PurchaseEntry[],
			openings: [
				opening({ kind: 'advance', amountINR: 5_000 }),
				opening({ kind: 'advance', amountINR: 5_000, status: 'undone' }),
				opening({ businessSetOffs: [share({ amountINR: 100.5 })] }),
			],
		});
		// 1,000 + 5,000 paid ahead; 300, 200 and 100.50 of it used.
		expect(held).toBe(5_399.5);
	});

	it('are on the statement on their own day, with what paid them and what was undone', () => {
		const voucher = {
			id: 'pv_1',
			number: 'PV/11',
			date: '2026-11-01',
			amountINR: 20_000,
			tdsINR: 0,
			against: { kind: 'openingBill', id: 'open_1', number: 'NT/118' },
			cancelledAt: '2026-11-02T06:00:00.000Z',
			cancelReason: 'Paid twice',
		} as unknown as PaymentVoucher;
		const rows = supplierStatement({
			entries: [],
			payments: [],
			returns: [],
			openings: [
				opening({ note: 'Loom parts', businessSetOffs: [share({ undone })] }),
				opening({ status: 'undone' }),
			],
			selfInvoicePayments: [voucher, { ...voucher, id: 'pv_2', cancelReason: undefined } as PaymentVoucher],
		});
		expect(rows.map(({ date, kind, details, balanceINR }) => [date, kind, details, balanceINR])).toEqual([
			['2026-02-10', 'opening_bill', 'Opening balance: Loom parts', 47_200],
			['2026-11-01', 'opening_bill_payment', 'NT/118', 27_200],
			['2026-11-01', 'opening_bill_payment', 'NT/118', 7_200],
			['2026-11-02', 'opening_bill_payment_cancelled', 'Paid twice', 27_200],
			['2026-11-02', 'opening_bill_payment_cancelled', '', 47_200],
			['2026-11-10', 'advance_set_off', 'From the advance, settles NT/118', 42_200],
			['2026-11-12', 'advance_set_off_undone', 'Set-off undone: Wrong bill', 47_200],
		]);
		expect(rows.at(-1)).toMatchObject({ documentId: 'adv_1', documentNumber: 'JV/9' });
	});

	it('are named by the use’s own number when its undo kept none, and need no note', () => {
		const rows = supplierStatement({
			entries: [],
			payments: [],
			returns: [],
			openings: [opening({ businessSetOffs: [share({ undone: { ...undone, number: null } })] })],
		});
		expect(rows.map(({ kind, details, documentNumber }) => [kind, details, documentNumber])).toEqual([
			['opening_bill', 'Opening balance', 'NT/118'],
			['advance_set_off', 'From the advance, settles NT/118', 'JV/7'],
			['advance_set_off_undone', 'Set-off undone: Wrong bill', 'JV/7'],
		]);
	});
});
