import type {
	BusinessSetOffShare,
	ExpenseBill,
	LedgerEntry,
	PurchaseEntry,
	SelfInvoice,
	SupplierPayment,
} from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { expenseUnpaid, purchaseUnpaid } from '../src/gst/supplier-bills';
import {
	businessSetOffPosting,
	payableSetOffRows,
	setOffSides,
	setOffStanding,
	spreadSetOff,
	standingSetOffRows,
	standingSetOffs,
	withoutSetOff,
	withSetOff,
} from '../src/orders/business-set-off';
import { supplierStatement } from '../src/purchasing/supplier-account';
import { supplierRowsAsAt, type SupplierBooks } from '../src/reports/books-reports';

/** A set-off between a business's two accounts (S48, 25 Dec 2026): what it settles, to the paisa, and who reads it. */

const papers = [
	{ id: 'late', date: '2026-11-20', leftINR: 300.1 },
	{ id: 'old', date: '2026-10-01', leftINR: 100.05 },
	{ id: 'mid', date: '2026-11-01', leftINR: 0.01 },
	{ id: 'nil', date: '2026-09-01', leftINR: 0 },
];
const share = (over: Partial<BusinessSetOffShare> = {}): BusinessSetOffShare => ({
	setOffId: 'jv_setoff_1',
	number: 'JV/1',
	date: '2026-11-25',
	amountINR: 400,
	...over,
});
const undone = {
	on: '2026-12-02',
	reason: 'Wrong business',
	at: '2026-12-02T05:00:00.000Z',
	by: 'adm_1',
	number: 'JV/2',
};

describe('one side of a set-off put on its papers', () => {
	it.each([
		['the oldest first, each to its last paisa', 100.06, { old: 100.05, mid: 0.01 }],
		['part of the oldest', 60, { old: 60 }],
		['one paisa', 0.01, { old: 0.01 }],
		['every paper', 400.16, { old: 100.05, mid: 0.01, late: 300.1 }],
	])('%s', (_what, total, want) => {
		const got = spreadSetOff(papers, total, []);
		expect('shares' in got && Object.fromEntries(got.shares.map((s) => [s.id, s.amountINR]))).toEqual(want);
	});

	it('takes papers as a person picked them, adding up exactly', () => {
		const picked = [
			{ id: 'late', amountINR: 200.1 },
			{ id: 'old', amountINR: 0.2 },
		];
		expect(spreadSetOff(papers, 200.3, picked)).toEqual({ shares: picked });
	});

	it.each([
		['papersDiffer', 400.17, []],
		['papersDiffer', 50, [{ id: 'old', amountINR: 49.99 }]],
		['papersDiffer', 50, [{ id: 'old', amountINR: 50.01 }]],
		['paperUnknown', 50, [{ id: 'other', amountINR: 50 }]],
		['moreThanLeft', 100.06, [{ id: 'old', amountINR: 100.06 }]],
		[
			'paperTwice',
			50,
			[
				{ id: 'old', amountINR: 25 },
				{ id: 'old', amountINR: 25 },
			],
		],
	])('refuses with %s', (refusal, total, picked) => {
		expect(spreadSetOff(papers, total, picked)).toEqual({ refusal });
	});
});

describe('what each side can give', () => {
	const base = {
		orders: papers,
		accountINR: 400.16,
		notInvoicedINR: 0,
		bills: papers,
		billsNetINR: 400.16,
		advanceINR: 0,
	};
	it.each([
		['both sides whole', {}, [400.16, 400.16, 400.16]],
		[
			'goods not invoiced yet are no debt',
			{ accountINR: 1_400.16, notInvoicedINR: 1_000 },
			[400.16, 400.16, 400.16],
		],
		['their money lying on the account', { accountINR: 250.16 }, [250.16, 400.16, 250.16]],
		['an advance they hold of ours', { advanceINR: 300 }, [400.16, 100.16, 100.16]],
		['a bill of theirs we overpaid', { billsNetINR: 390 }, [400.16, 390, 390]],
		['an account in credit', { accountINR: -20 }, [0, 400.16, 0]],
		['more advance than bills', { advanceINR: 500 }, [400.16, 0, 0]],
		['no bill', { bills: [], billsNetINR: 0 }, [400.16, 0, 0]],
	])('%s', (_what, over, [owesUsINR, weOweINR, mostINR]) => {
		expect(setOffSides({ ...base, ...over })).toEqual({ owesUsINR, weOweINR, mostINR });
	});
});

describe('the entry in the books', () => {
	const total = (rows: ReturnType<typeof businessSetOffPosting>, side: 'debitPaise' | 'creditPaise') =>
		rows.reduce((sum, row) => sum + (row[side] ?? 0), 0);

	it('debits creditors and credits debtors at the bills’ location', () => {
		expect(
			businessSetOffPosting(
				[
					{ locationId: 'loc_a', amountINR: 100.05 },
					{ locationId: 'loc_a', amountINR: 0.01 },
				],
				0,
			),
		).toEqual([
			{ ledger: { role: 'creditors_control' }, locationId: 'loc_a', debitPaise: 10_006 },
			{ ledger: { role: 'debtors_control' }, locationId: 'loc_a', creditPaise: 10_006 },
		]);
	});

	it('shares the TDS between two locations to the paisa, each location balancing by itself', () => {
		const rows = businessSetOffPosting(
			[
				{ locationId: 'loc_a', amountINR: 33.33 },
				{ locationId: 'loc_b', amountINR: 66.68 },
			],
			10.01,
		);
		expect(rows.filter((row) => row.ledger.role === 'tds_payable').map((row) => row.creditPaise)).toEqual([
			334, 667,
		]);
		for (const place of ['loc_a', 'loc_b']) {
			const own = rows.filter((row) => row.locationId === place);
			expect(total(own, 'debitPaise')).toBe(total(own, 'creditPaise'));
		}
	});

	it('writes no empty line: a location whose share of the TDS rounds away, or is all TDS', () => {
		const small = businessSetOffPosting(
			[
				{ locationId: 'loc_a', amountINR: 0.01 },
				{ locationId: 'loc_b', amountINR: 100 },
			],
			1,
		);
		expect(small.filter((row) => row.locationId === 'loc_a').map((row) => row.ledger.role)).toEqual([
			'creditors_control',
			'debtors_control',
		]);
		const all = businessSetOffPosting([{ locationId: 'loc_a', amountINR: 5 }], 5);
		expect(all.map((row) => row.ledger.role)).toEqual(['creditors_control', 'tds_payable']);
	});

	it('takes the TDS the customer deducted off debtors into TDS receivable, beside ours', () => {
		// Set off 10,400: our bill of 10,500 less our TDS of 100, their order of 10,504 less their TDS of 104.
		expect(businessSetOffPosting([{ locationId: 'loc_a', amountINR: 10_500 }], 100, 104)).toEqual([
			{ ledger: { role: 'creditors_control' }, locationId: 'loc_a', debitPaise: 1_050_000 },
			{ ledger: { role: 'tds_receivable' }, locationId: 'loc_a', debitPaise: 10_400 },
			{ ledger: { role: 'debtors_control' }, locationId: 'loc_a', creditPaise: 1_050_400 },
			{ ledger: { role: 'tds_payable' }, locationId: 'loc_a', creditPaise: 10_000 },
		]);
		const rows = businessSetOffPosting(
			[
				{ locationId: 'loc_a', amountINR: 33.33 },
				{ locationId: 'loc_b', amountINR: 66.68 },
			],
			10.01,
			0.05,
		);
		expect(rows.filter((row) => row.ledger.role === 'tds_receivable').map((row) => row.debitPaise)).toEqual([2, 3]);
		for (const place of ['loc_a', 'loc_b']) {
			const own = rows.filter((row) => row.locationId === place);
			expect(total(own, 'debitPaise')).toBe(total(own, 'creditPaise'));
		}
	});
});

describe('a paper’s own rows', () => {
	it('raises what is paid by the set-off and puts it back when undone, keeping the row', () => {
		const paper: { id: string; paidINR: number; businessSetOffs?: BusinessSetOffShare[] } = {
			id: 'pe_1',
			paidINR: 0.1,
		};
		const settled = withSetOff(paper, share({ amountINR: 0.2 }));
		expect(settled).toEqual({ ...paper, paidINR: 0.3, businessSetOffs: [share({ amountINR: 0.2 })] });
		const again = withSetOff(settled, share({ setOffId: 'jv_setoff_2', number: 'JV/9', amountINR: 1 }));
		expect(setOffStanding(again.businessSetOffs)).toBe('JV/1');
		const back = withoutSetOff(again, 'jv_setoff_1', undone);
		expect(back).toMatchObject({ paidINR: 1.1, businessSetOffs: [{ undone }, { setOffId: 'jv_setoff_2' }] });
		expect(standingSetOffs(back?.businessSetOffs)).toEqual([{ on: '2026-11-25', amountINR: 1 }]);
		// Undone once only, and never one the paper does not hold.
		expect(withoutSetOff(back as NonNullable<typeof back>, 'jv_setoff_1', undone)).toBeNull();
		expect(withoutSetOff(paper, 'jv_setoff_1', undone)).toBeNull();
		expect(setOffStanding(undefined)).toBeNull();
		expect(standingSetOffs(undefined)).toEqual([]);
	});

	it('names the set-offs of an account that stand, leaving out one reversed and one from before the books', () => {
		const row = (over: Partial<LedgerEntry>) =>
			({ id: 'a', kind: 'setOff', reversalOf: null, ...over }) as LedgerEntry;
		const setOff = {
			voucherId: 'v',
			on: '2026-11-25',
			tdsINR: 0,
			tdsDeducted: null,
			bills: [],
			orders: [],
			openings: [],
		};
		const rows = [
			row({ id: 'a', setOff }),
			row({ id: 'b', setOff }),
			row({ id: 'b_reversed', kind: 'reversal', reversalOf: 'b' }),
			row({ id: 'old' }),
			row({ id: 'r', kind: 'receipt' }),
		];
		expect(standingSetOffRows(rows).map((one) => one.id)).toEqual(['a']);
	});
});

describe('who reads a set-off as a payment', () => {
	const rows = [share(), share({ setOffId: 'jv_setoff_2', number: 'JV/3', amountINR: 50, undone })];
	const entry = {
		id: 'pe_1',
		number: 'PE/1',
		status: 'posted',
		billNumber: 'B-1',
		billDate: '2026-11-01',
		goodsReceivedOn: '2026-11-01',
		dueOn: '2026-12-01',
		totals: { totalINR: 1_000 },
		creditedINR: 0,
		businessSetOffs: rows,
	} as unknown as PurchaseEntry;
	const bill = {
		id: 'eb_1',
		number: 'EB/1',
		status: 'posted',
		billNumber: 'S-1',
		billDate: '2026-11-02',
		dueOn: null,
		totalINR: 1_000,
		creditNotes: [{ number: 'CN-7', date: '2026-11-10', totalINR: 30 }],
		setOffs: [{ date: '2026-11-12', amountINR: 20 }],
		businessSetOffs: rows,
	} as unknown as ExpenseBill;
	const invoice = {
		id: 'si_1',
		number: 'SI/1',
		date: '2026-11-03',
		status: 'issued',
		taxableINR: 1_000,
		rule: { name: 'Freight' },
		businessSetOffs: rows,
	} as unknown as SelfInvoice;

	it('rule 37: the bill is paid on the set-off’s day, and an undone one pays nothing', () => {
		const paid = [
			{ paidOn: '2026-11-20', amountINR: 90, tdsINR: 10, reversedAt: null },
			{ paidOn: '2026-11-21', amountINR: 5, tdsINR: 0, reversedAt: '2026-11-22T05:00:00.000Z' },
		] as SupplierPayment[];
		expect(purchaseUnpaid(entry, paid, '2027-04-30').payments).toEqual([
			{ paidOn: '2026-11-20', paise: 10_000 },
			{ paidOn: '2026-11-25', paise: 40_000 },
		]);
		expect(expenseUnpaid(bill, [], '2027-05-01').payments).toEqual([
			{ paidOn: '2026-11-12', paise: 2_000 },
			{ paidOn: '2026-11-25', paise: 40_000 },
		]);
	});

	it('the creditors schedule: from its day, until the day it was undone', () => {
		const books: SupplierBooks = {
			entries: [entry],
			payments: [],
			returns: [],
			expenseBills: [bill],
			selfInvoices: [invoice],
			vouchers: [],
			openings: [],
			accountRows: [],
		};
		const owed = (day: string) => supplierRowsAsAt(books, day).map((row) => row.amountPaise);
		expect(owed('2026-11-24')).toEqual([100_000, 95_000, 100_000]);
		expect(owed('2026-11-25')).toEqual([55_000, 50_000, 55_000]);
		expect(owed('2026-12-01')).toEqual([55_000, 50_000, 55_000]);
		expect(owed('2026-12-02')).toEqual([60_000, 55_000, 60_000]);
	});

	it('the supplier’s statement: a row for each, with the undo on its own day, and the balance is what is owed', () => {
		const statement = supplierStatement({
			entries: [entry],
			payments: [],
			returns: [],
			selfInvoices: [invoice],
			expenseBills: [bill],
		});
		const kinds = (kind: string) => statement.filter((row) => row.kind === kind);
		expect(
			kinds('business_set_off').map((row) => [row.details, row.documentNumber, row.paidOrCreditedINR]),
		).toEqual([
			['Set-off, settles PE/1', 'JV/1', 400],
			['Set-off, settles PE/1', 'JV/3', 50],
			['Set-off, settles SI/1', 'JV/1', 400],
			['Set-off, settles SI/1', 'JV/3', 50],
			['Set-off, settles EB/1', 'JV/1', 400],
			['Set-off, settles EB/1', 'JV/3', 50],
		]);
		expect(kinds('business_set_off_undone')).toHaveLength(3);
		expect(kinds('business_set_off_undone')[0]).toMatchObject({
			date: '2026-12-02',
			documentNumber: 'JV/2',
			details: 'Set-off undone: Wrong business',
			billINR: 50,
		});
		expect(kinds('credit_note')[0]).toMatchObject({ details: 'Their credit note CN-7', paidOrCreditedINR: 30 });
		expect(kinds('advance_set_off')[0]).toMatchObject({ documentNumber: 'EB/1', paidOrCreditedINR: 20 });
		expect(statement.at(-1)?.balanceINR).toBe(3_000 - 3 * 400 - 50);
	});

	it('keeps a draft bill’s number out, and names an undo with no number by the set-off’s', () => {
		const statement = supplierStatement({
			entries: [
				{
					...entry,
					number: null,
					businessSetOffs: [share({ undone: { ...undone, number: null } })],
				} as unknown as PurchaseEntry,
			],
			payments: [],
			returns: [],
		});
		expect(statement.map((row) => [row.kind, row.documentNumber])).toEqual([
			['bill', 'B-1'],
			['business_set_off', 'JV/1'],
			['business_set_off_undone', 'JV/1'],
		]);
		expect(statement[1]?.details).toBe('Set-off, settles B-1');
	});
});

describe('the supplier account’s side of a set-off', () => {
	it('is read from the customer account’s row: what it took off the bills, TDS included, and what the undo put back', () => {
		const setOff = {
			voucherId: 'jv_1',
			on: '2026-11-25',
			tdsINR: 20.1,
			bills: [{ amountINR: 400.1 }, { amountINR: 120 }],
			orders: [],
		};
		const rows = [
			{ id: 'led_order', kind: 'orderOnAccount', side: 'receivable', amountINR: 900 },
			{ id: 'led_1', kind: 'setOff', side: 'receivable', amountINR: -500, setOff },
			{ id: 'led_1_reversed', kind: 'reversal', side: 'receivable', amountINR: 500, reversalOf: 'led_1' },
			// A receipt taken back is no set-off, and one recorded before it entered the books keeps rows of its own.
			{ id: 'led_receipt_back', kind: 'reversal', side: 'receivable', amountINR: 10, reversalOf: 'led_receipt' },
			{ id: 'led_old', kind: 'setOff', side: 'receivable', amountINR: -50 },
		] as unknown as LedgerEntry[];
		expect(payableSetOffRows(rows)).toEqual([
			{ ...rows[1], id: 'led_1_payable', side: 'payable', amountINR: -520.1, setOff },
			{ ...rows[2], id: 'led_1_reversed_payable', side: 'payable', amountINR: 520.1, setOff },
		]);
	});
});
