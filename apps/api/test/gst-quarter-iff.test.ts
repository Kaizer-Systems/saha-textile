import type { GstReturnDraft } from '@saha-textile/contracts';
import { setOffPostings } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { accountant, BUYER, GSTIN, gstReturnBooks, paper } from './api-books-gst-returns';

/**
 * A quarterly filer's documents reach the portal by two roads: an IFF for each of the quarter's first two months, and
 * the quarter's GSTR-1 for the rest. The quarter's GSTR-3B pays the tax of all of them, each once, whichever road a
 * document took; so does the annual return's filed side. The returns, the schemes and the annual service run for real
 * over one set of books; only the stores are in memory.
 *
 * October to December 2026, worked by hand (5%, half CGST and half SGST):
 *
 *   TI/1  10 Oct  to a business      1,000.00   tax  50.00
 *   TI/2  12 Oct  to a person          400.00   tax  20.00
 *   TI/3  10 Nov  to a business      2,000.00   tax 100.00
 *   CN/1  20 Nov  against TI/1        -200.00   tax -10.00
 *   TI/4  10 Dec  to a business      4,000.00   tax 200.00
 *   CN/2  15 Dec  against TI/3        -300.00   tax -15.00
 *   the quarter                      6,900.00   tax 345.00, 172.50 on each head
 */

const person = { name: 'Ananya Das', gstin: null, address: '', stateCode: '19' };
const INVOICES = [
	paper('TI/1', '2026-10-10', 1000),
	paper('TI/2', '2026-10-12', 400, { buyer: person }),
	paper('TI/3', '2026-11-10', 2000),
	paper('TI/4', '2026-12-10', 4000),
];
const note = (number: string, date: string, taxableINR: number, invoiceId: string) =>
	paper(number, date, taxableINR, { invoiceId, invoiceNumber: invoiceId, kind: 'goods_returned' });
const NOTES = [note('CN/1', '2026-11-20', 200, 'TI/1'), note('CN/2', '2026-12-15', 300, 'TI/3')];

const company = (scheme: 'monthly' | 'qrmp') => gstReturnBooks(scheme, { invoices: [...INVOICES], notes: NOTES });

const row = (draft: GstReturnDraft, table: string) => draft.summary.find((one) => one.table === table);
/** Table 3.1(a) of the quarter as worked by hand: four invoices and two notes. */
const OUTWARD = { taxable: 6900, tax: 345 };
const HEADS = { igst: 0, cgst: 17_250, sgst: 17_250 };

describe('a quarter’s GSTR-3B', () => {
	it('pays the tax of all three months while its GSTR-1 leaves out what each month’s IFF reported', async () => {
		const quarterly = company('qrmp');
		const october = await quarterly.filed('IFF', '2026-10');
		const november = await quarterly.filed('IFF', '2026-11');
		expect([row(october, '4A'), row(october, '9B')]).toEqual([
			{ table: '4A', records: 1, taxable: 1000, tax: 50 },
			{ table: '9B', records: 0, taxable: 0, tax: 0 },
		]);
		expect([row(november, '4A'), row(november, '9B')]).toEqual([
			{ table: '4A', records: 1, taxable: 2000, tax: 100 },
			{ table: '9B', records: 1, taxable: -200, tax: -10 },
		]);

		// December's invoice and note, and October's sale to a person, which no IFF takes.
		const gstr1 = await quarterly.filed('GSTR-1', '2026-12');
		expect(row(gstr1, '4A')).toMatchObject({ records: 1, taxable: 4000, tax: 200 });
		expect(row(gstr1, '7')).toMatchObject({ taxable: 400, tax: 20 });
		expect(row(gstr1, '9B')).toMatchObject({ records: 1, taxable: -300, tax: -15 });

		const gstr3b = await quarterly.prepare('GSTR-3B', '2026-12');
		expect(row(gstr3b, '3.1a')).toEqual({ table: '3.1a', records: 6, ...OUTWARD });
		expect(gstr3b.setOff).toMatchObject({ liability: HEADS, cash: HEADS });
		expect(gstr3b.portal).toMatchObject({ sup_details: { osup_det: { txval: 6900, camt: 172.5, samt: 172.5 } } });
	});

	it('comes to the same whichever documents an IFF took, if any', async () => {
		const reported = async (...months: string[]) => {
			const quarterly = company('qrmp');
			for (const month of months) await quarterly.filed('IFF', month);
			await quarterly.filed('GSTR-1', '2026-12');
			return quarterly.prepare('GSTR-3B', '2026-12');
		};
		for (const months of [[], ['2026-10'], ['2026-11'], ['2026-10', '2026-11']]) {
			const gstr3b = await reported(...months);
			expect([months, row(gstr3b, '3.1a')]).toMatchObject([months, OUTWARD]);
			expect(gstr3b.setOff).toMatchObject({ liability: HEADS });
		}
	});

	it('counts no IFF that was prepared and never filed: its documents are in the quarter’s GSTR-1', async () => {
		const quarterly = company('qrmp');
		await quarterly.prepare('IFF', '2026-10');
		const gstr1 = await quarterly.filed('GSTR-1', '2026-12');
		expect(row(gstr1, '4A')).toMatchObject({ records: 3, taxable: 7000 });
		expect(row(await quarterly.prepare('GSTR-3B', '2026-12'), '3.1a')).toMatchObject(OUTWARD);
	});

	it('counts a document once when an IFF is marked filed after the GSTR-1 that lists it too', async () => {
		const quarterly = company('qrmp');
		for (const month of ['2026-10', '2026-11']) await quarterly.prepare('IFF', month);
		const gstr1 = await quarterly.filed('GSTR-1', '2026-12');
		expect(row(gstr1, '4A')).toMatchObject({ records: 3, taxable: 7000 });
		for (const month of ['2026-10', '2026-11']) quarterly.file('IFF', month);
		expect(row(await quarterly.prepare('GSTR-3B', '2026-12'), '3.1a')).toMatchObject(OUTWARD);
		await quarterly.filed('GSTR-3B', '2026-12');
		expect((await quarterly.year()).rows[0]).toMatchObject({ table: '4', returns: 690_000, books: 690_000 });
	});

	it('holds the same once a prepared GSTR-1 gives up what an IFF marked filed since reported', async () => {
		const quarterly = company('qrmp');
		for (const month of ['2026-10', '2026-11']) await quarterly.prepare('IFF', month);
		const early = await quarterly.prepare('GSTR-1', '2026-12');
		expect(row(early, '4A')).toMatchObject({ records: 3, taxable: 7000 });
		expect(await quarterly.returns.changes(early.id)).toEqual({ changed: false, documents: [] });
		for (const month of ['2026-10', '2026-11']) quarterly.file('IFF', month);
		// The draft still lists them, so it has to be prepared again before anyone can check it.
		expect(await quarterly.returns.changes(early.id)).toEqual({ changed: true, documents: [] });
		await expect(
			quarterly.returns.step(early.id, { to: 'checked', version: early.version } as never, accountant),
		).rejects.toMatchObject({ response: { message: 'gst_return_figures_changed' } });
		const gstr1 = await quarterly.filed('GSTR-1', '2026-12');
		expect(row(gstr1, '4A')).toMatchObject({ records: 1, taxable: 4000 });
		expect(row(await quarterly.prepare('GSTR-3B', '2026-12'), '3.1a')).toEqual({
			table: '3.1a',
			records: 6,
			...OUTWARD,
		});
	});

	it('gives the next quarter’s PMT-06 by fixed sum its share of the whole quarter’s cash', async () => {
		const quarterly = company('qrmp');
		await quarterly.filed('IFF', '2026-10');
		await quarterly.filed('IFF', '2026-11');
		await quarterly.filed('GSTR-1', '2026-12');
		await quarterly.filed('GSTR-3B', '2026-12');
		// 35% of 172.50 is 60.375 on each head, a rupee up. From the GSTR-1's own documents alone it was 35.875.
		const january = await quarterly.prepare('PMT-06', '2027-01', 'fixed_sum');
		expect(january.setOff?.cash).toEqual({ igst: 0, cgst: 6_100, sgst: 6_100 });
		expect(january.problems).toEqual([]);
	});

	it('takes the two months’ PMT-06 deposits, worked out with those invoices, and leaves no output tax open', async () => {
		const quarterly = company('qrmp');
		// October: 70 of tax, November: 100 less the note's 10.
		expect((await quarterly.paid('2026-10')).setOff?.cash).toEqual({ igst: 0, cgst: 3_500, sgst: 3_500 });
		expect((await quarterly.paid('2026-11')).setOff?.cash).toEqual({ igst: 0, cgst: 4_500, sgst: 4_500 });
		await quarterly.filed('IFF', '2026-10');
		await quarterly.filed('IFF', '2026-11');
		await quarterly.filed('GSTR-1', '2026-12');
		const { setOff } = await quarterly.prepare('GSTR-3B', '2026-12');
		if (!setOff) throw new Error('a GSTR-3B has a set-off');
		expect(setOff.deposited).toEqual({ igst: 0, cgst: 8_000, sgst: 8_000 });
		const { journal, challan, cashPaise } = setOffPostings(setOff, setOff.reverseChargeCash, setOff.deposited);
		// 345 of tax: 160 from the deposits, 185 by the challan; the books hold 345 on the output ledgers.
		expect(cashPaise).toBe(18_500);
		const settled = [...journal, ...challan].filter(({ role }) => role.startsWith('output_'));
		expect(settled.reduce((sum, line) => sum + (line.debitPaise ?? 0), 0)).toBe(34_500);
	});

	it('says that a draft prepared without the IFFs’ tax has changed, and is not checked as it stands', async () => {
		const quarterly = company('qrmp');
		await quarterly.filed('IFF', '2026-10');
		await quarterly.filed('IFF', '2026-11');
		const gstr1 = await quarterly.filed('GSTR-1', '2026-12');
		const draft = await quarterly.prepare('GSTR-3B', '2026-12');
		expect(await quarterly.returns.changes(draft.id)).toEqual({ changed: false, documents: [] });
		// As one prepared before: its 3.1(a) holds the GSTR-1's own documents alone.
		const short = { taxable: 4100, tax: 205 };
		quarterly.keep({
			...draft,
			summary: draft.summary.map((one) => (one.table === '3.1a' ? { ...one, records: 3, ...short } : one)),
		});
		expect(await quarterly.returns.changes(draft.id)).toEqual({ changed: true, documents: [] });
		await expect(
			quarterly.returns.step(draft.id, { to: 'checked', version: draft.version } as never, accountant),
		).rejects.toMatchObject({ response: { message: 'gst_return_figures_changed' } });
		// Prepared again, it holds them all.
		expect(row(await quarterly.prepare('GSTR-3B', '2026-12'), '3.1a')).toMatchObject(OUTWARD);
		expect(row(gstr1, '4A')).toMatchObject({ taxable: 4000 });
	});
});

describe('a monthly filer’s returns', () => {
	it('stay to the rupee, also beside an IFF of a month before it filed monthly', async () => {
		const monthly = company('monthly');
		monthly.keep({
			id: 'gsr_iff',
			gstRegistrationId: 'reg',
			gstin: GSTIN,
			returnType: 'IFF',
			month: '2026-10',
			status: 'prepared',
			summary: [],
			problems: [],
			portal: {
				b2b: [
					{
						ctin: BUYER,
						inv: [
							{
								inum: 'TI/0',
								val: 1050,
								itms: [{ num: 1, itm_det: { txval: 1000, camt: 25, samt: 25 } }],
							},
						],
					},
				],
			},
		} as unknown as GstReturnDraft);
		monthly.file('IFF', '2026-10');
		const by: unknown[] = [];
		for (const month of ['2026-10', '2026-11', '2026-12']) {
			const gstr1 = await monthly.filed('GSTR-1', month);
			const gstr3b = await monthly.filed('GSTR-3B', month);
			by.push([month, row(gstr1, '4A')?.taxable, row(gstr3b, '3.1a'), gstr3b.setOff?.cash]);
		}
		expect(by).toEqual([
			[
				'2026-10',
				1000,
				{ table: '3.1a', records: 2, taxable: 1400, tax: 70 },
				{ igst: 0, cgst: 3_500, sgst: 3_500 },
			],
			[
				'2026-11',
				2000,
				{ table: '3.1a', records: 2, taxable: 1800, tax: 90 },
				{ igst: 0, cgst: 4_500, sgst: 4_500 },
			],
			[
				'2026-12',
				4000,
				{ table: '3.1a', records: 2, taxable: 3700, tax: 185 },
				{ igst: 0, cgst: 9_250, sgst: 9_250 },
			],
		]);
		const { months } = await monthly.year();
		expect(months).toHaveLength(12);
		expect(months.slice(6, 9).map((m) => [m.month, m.gstr1Tax, m.gstr3bTax, m.booksTax])).toEqual([
			['2026-10', 7_000, 7_000, 7_000],
			['2026-11', 9_000, 9_000, 9_000],
			['2026-12', 18_500, 18_500, 18_500],
		]);
	});
});

describe('the annual return’s filed side', () => {
	it('holds what the IFFs reported beside the quarter’s GSTR-1, and agrees with the books', async () => {
		const quarterly = company('qrmp');
		await quarterly.filed('IFF', '2026-10');
		await quarterly.filed('IFF', '2026-11');
		await quarterly.filed('GSTR-1', '2026-12');
		await quarterly.filed('GSTR-3B', '2026-12');
		const { rows } = await quarterly.year();
		expect(rows.find(({ table }) => table === '4')).toMatchObject({ returns: 690_000, books: 690_000 });
		// One HSN code, whichever return lists it.
		expect(rows.find(({ table }) => table === '17')).toMatchObject({ returns: 1, books: 1 });
	});

	it('counts an IFF whose quarter’s GSTR-1 isn’t filed yet', async () => {
		const quarterly = company('qrmp');
		await quarterly.filed('IFF', '2026-10');
		const { rows, months } = await quarterly.year();
		expect(rows.find(({ table }) => table === '4')).toMatchObject({ returns: 100_000, books: 690_000 });
		expect(months.find(({ month }) => month === '2026-12')).toMatchObject({ gstr1Tax: null, gstr3bTax: null });
	});

	it('sets a quarter’s returns beside the quarter’s books, on one line named by its last month', async () => {
		const quarterly = company('qrmp');
		await quarterly.filed('IFF', '2026-10');
		await quarterly.filed('IFF', '2026-11');
		await quarterly.filed('GSTR-1', '2026-12');
		await quarterly.filed('GSTR-3B', '2026-12');
		const { months } = await quarterly.year();
		expect(months.map(({ month }) => month)).toEqual(['2026-06', '2026-09', '2026-12', '2027-03']);
		expect(months[2]).toEqual({
			month: '2026-12',
			gstr1Tax: 34_500,
			gstr3bTax: 34_500,
			booksTax: 34_500,
			gstr3bCredit: 0,
			booksCredit: 0,
		});
	});
});
