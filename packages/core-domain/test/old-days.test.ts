import type { JournalVoucher, OldDayKind } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { daysToCheck, oldDayId, oldDayRows, type OldDayBooks, type OldDayPapers } from '../src/ledger/old-days';

/**
 * "Days to put right" on the seven examples of the approved picture: the books start on 1 April 2026 and today is
 * 26 December 2026.
 */
const BOOKS: OldDayBooks = { booksStartOn: '2026-04-01', today: '2026-12-26' };
const NONE: OldDayPapers = { vouchers: [], purchases: [], expenses: [], challans: [], filings: [], signOffs: [] };
type Voucher = OldDayPapers['vouchers'][number];

const voucher = (id: string, date: string, over: Partial<Voucher> = {}): Voucher => ({
	id,
	number: `JV/${id}`,
	kind: 'journal',
	date,
	totalPaise: 420_000,
	source: null,
	...over,
});
const from = (type: string, id: string): JournalVoucher['source'] => ({ type, id, number: null });
const purchase = (id: string, billDate: string, goodsReceivedOn: string, number: string | null = `PE/${id}`) => ({
	id,
	number,
	billNumber: `B-${id}`,
	billDate,
	goodsReceivedOn,
	totals: { totalINR: 5_775.5 },
});
const expense = (id: string, billDate: string, number: string | null = `EB/${id}`) => ({
	id,
	number,
	billNumber: `E-${id}`,
	billDate,
	totalINR: 590,
});
const challan = (id: string, month: string, paidOn: string, over: { interestINR?: number } = {}) => ({
	id,
	month,
	paidOn,
	cin: '0510308 07072026 00019',
	amountINR: 800,
	undone: null,
	...over,
});
const filing = (month: string, filedOn: string, months: string[] = []) => ({
	gstRegistrationId: 'gst_wb',
	returnType: 'GSTR-3B' as const,
	month,
	months,
	filedOn,
});
const rowsOf = (papers: Partial<OldDayPapers>, filed: Record<string, string> = {}, books = BOOKS) =>
	oldDayRows({ ...NONE, ...papers }, books, async (kind, id) => filed[oldDayId(kind, id)] ?? null);
/** Each row as "what it is, its day, what is wrong". */
const said = async (papers: Partial<OldDayPapers>, books = BOOKS) =>
	(await rowsOf(papers, {}, books)).map((row) => `${row.id} ${row.day} ${row.why}`);

describe('days to put right', () => {
	it('picks out the days a rule may refuse: no such day, before the books, after today', () => {
		const days = ['2026-03-31', '2026-04-01', '2026-06-31', '2026-12-26', '2026-12-27'];
		expect(daysToCheck(days, BOOKS)).toEqual(['2026-03-31', '2026-06-31', '2026-12-27']);
		// Without a first day of the books, no day is before them.
		expect(daysToCheck(days, { ...BOOKS, booksStartOn: null })).toEqual(['2026-06-31', '2026-12-27']);
	});

	it('lists an entry of the books on a day there isn’t, before the books start or after today', async () => {
		expect(
			await said({
				vouchers: [
					voucher('real', '2026-06-30'),
					voucher('june', '2026-06-31'),
					voucher('eve', '2026-03-31'),
					voucher('ahead', '2027-01-14', { kind: 'receipt' }),
				],
			}),
		).toEqual([
			'receipt:ahead 2027-01-14 after_today',
			'journal:june 2026-06-31 no_such_day',
			'journal:eve 2026-03-31 before_books',
		]);
	});

	it('leaves the opening balances on the books’ eve alone, and says the first day only where it is what is wrong', async () => {
		const rows = await rowsOf({
			vouchers: [
				voucher('opening', '2026-03-31', { kind: 'opening' }),
				voucher('import', '2026-03-31', { kind: 'document', source: from('import', 'bi_1') }),
				voucher('eve', '2026-03-31'),
				voucher('june', '2026-06-31'),
			],
		});
		expect(rows.map((row) => [row.id, row.booksStartOn])).toEqual([
			['journal:june', null],
			['journal:eve', '2026-04-01'],
		]);
	});

	it('judges a supplier’s bill by the day on it, then by the day its goods came', async () => {
		expect(
			await said({
				purchases: [
					purchase('fine', '2026-11-28', '2026-11-30'),
					purchase('noday', '2026-02-30', '2026-11-31'),
					purchase('billed', '2027-01-03', '2026-12-20'),
					purchase('goods', '2026-11-28', '2026-11-31'),
					purchase('coming', '2026-11-28', '2026-12-27'),
				],
				expenses: [
					expense('fine', '2026-11-28'),
					expense('noday', '2026-09-31'),
					expense('ahead', '2027-01-02'),
				],
			}),
		).toEqual([
			'purchase:billed 2027-01-03 bill_after_today',
			'expense:ahead 2027-01-02 bill_after_today',
			'purchase:coming 2026-12-27 after_today',
			'purchase:goods 2026-11-31 goods_no_such_day',
			'expense:noday 2026-09-31 no_such_day',
			'purchase:noday 2026-02-30 no_such_day',
		]);
	});

	it('judges a TDS challan by the month it pays, then by the day it was paid; an undone one no more', async () => {
		expect(
			await said({
				challans: [
					challan('fine', '2026-06', '2026-07-07'),
					challan('month', '2026-13', '2026-07-07'),
					challan('noday', '2026-06', '2026-06-31'),
					challan('ahead', '2026-12', '2027-01-07'),
					{
						...challan('gone', '2026-13', '2026-07-07'),
						undone: {
							on: '2026-12-20',
							reason: 'Wrong month',
							at: '2026-12-20T05:00:00.000Z',
							by: null,
							voucherId: null,
						},
					},
				],
			}),
		).toEqual([
			'tdsChallan:ahead 2027-01-07 after_today',
			'tdsChallan:month 2026-13 no_such_month',
			'tdsChallan:noday 2026-06-31 no_such_day',
		]);
	});

	it('judges a return marked filed by the end of its last month, and always signs it off', async () => {
		const rows = await rowsOf({
			filings: [
				filing('2026-05', '2026-06-18'),
				filing('2026-06', '2026-06-30'),
				filing('2026-09', '2026-09-20', ['2026-07', '2026-08', '2026-09']),
				filing('2026-10', '2026-11-31'),
				filing('2026-11', '2027-01-20'),
			],
		});
		expect(rows.map((row) => [row.day, row.why, row.month, row.number, row.amountPaise, row.signOff])).toEqual([
			['2027-01-20', 'after_today', '2026-11', 'GSTR-3B', null, true],
			['2026-11-31', 'no_such_day', '2026-10', 'GSTR-3B', null, true],
			['2026-09-20', 'before_period_end', '2026-09', 'GSTR-3B', null, true],
			['2026-06-30', 'before_period_end', '2026-06', 'GSTR-3B', null, true],
		]);
		expect(rows[3]?.id).toBe('gstFiling:gst_wb:GSTR-3B:2026-06');
	});

	it('lists a paper once: the entry a listed bill or challan posted is not a second row', async () => {
		const posted = (id: string, type: string, of: string) =>
			voucher(id, '2027-01-03', { kind: 'document', source: from(type, of) });
		expect(
			await said({
				purchases: [purchase('p1', '2027-01-03', '2026-12-20')],
				expenses: [expense('e1', '2027-01-03')],
				challans: [challan('c1', '2026-12', '2027-01-03')],
				vouchers: [
					posted('v1', 'purchaseEntry', 'p1'),
					posted('v2', 'expenseBill', 'e1'),
					posted('v3', 'tdsChallan', 'c1'),
					// Another paper's entry of that day, and one of a purchase whose own days are fine.
					posted('v4', 'purchaseEntry', 'p2'),
					posted('v5', 'orderReceipt', 'p1'),
				],
			}),
		).toEqual([
			'tdsChallan:c1 2027-01-03 after_today',
			'expense:e1 2027-01-03 bill_after_today',
			'document:v4 2027-01-03 after_today',
			'document:v5 2027-01-03 after_today',
			'purchase:p1 2027-01-03 bill_after_today',
		]);
	});

	it('gives each its number and amount in paise, a challan’s interest with it', async () => {
		const rows = await rowsOf({
			vouchers: [voucher('j', '2026-06-31')],
			purchases: [purchase('p', '2026-07-32', '2026-07-01'), purchase('q', '2026-07-33', '2026-07-01', null)],
			expenses: [expense('e', '2026-08-32'), expense('f', '2026-08-33', null)],
			challans: [
				challan('c', '2026-13', '2026-07-07'),
				challan('d', '2026-14', '2026-07-07', { interestINR: 12 }),
			],
		});
		expect(rows.map((row) => [row.number, row.amountPaise])).toEqual([
			['0510308 07072026 00019', 81_200],
			['0510308 07072026 00019', 80_000],
			['E-f', 59_000],
			['EB/e', 59_000],
			['B-q', 577_550],
			['PE/p', 577_550],
			['JV/j', 420_000],
		]);
	});

	it('signs off only what a filed return holds, and shows who signed, when in India and why', async () => {
		const filed: Record<string, string> = { 'purchase:p': '2026-11' };
		const papers: Partial<OldDayPapers> = {
			purchases: [purchase('p', '2026-11-28', '2026-11-31')],
			vouchers: [voucher('j', '2026-06-31')],
		};
		expect((await rowsOf(papers, filed)).map((row) => [row.id, row.month, row.signOff, row.signed])).toEqual([
			['purchase:p', '2026-11', true, null],
			['journal:j', null, false, null],
		]);
		const signOffs = [
			{
				id: 'purchase:p',
				byName: 'Anita Sen',
				at: '2026-12-23T19:00:00.000Z',
				reason: 'The goods came on 30 November.',
			},
		];
		expect((await rowsOf({ ...papers, signOffs }, filed))[0]?.signed).toEqual({
			by: 'Anita Sen',
			on: '2026-12-24',
			reason: 'The goods came on 30 November.',
		});
	});

	it('asks for the filed month only of an entry that is on the list, and never of a return', async () => {
		const asked = vi.fn(async (kind: OldDayKind, id: string) =>
			kind === 'journal' && id === 'x' ? '2026-06' : null,
		);
		await oldDayRows(
			{
				...NONE,
				vouchers: [voucher('fine', '2026-06-30'), voucher('j', '2026-06-31')],
				filings: [filing('2026-06', '2026-06-28')],
			},
			BOOKS,
			asked,
		);
		expect(asked.mock.calls).toEqual([['journal', 'j']]);
	});
});
