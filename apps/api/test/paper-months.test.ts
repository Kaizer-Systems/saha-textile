import { ConflictException, NotFoundException } from '@nestjs/common';
import type { GstReturnDraft } from '@saha-textile/contracts';
import { GSTR1_DOCUMENT_ROWS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { GstReturnTurns } from '../src/gst/gst-return-turns';
import { accountant, gstReturnBooks, paper } from './api-books-gst-returns';

/**
 * A leaf of the paper book, 28 November 2026, 5,000.00 with 125.00 CGST and 125.00 SGST, entered after a return of its
 * own month was closed. The real services work out which returns take it, and the returns themselves; the figures of each
 * one are worked by hand here.
 */

const leaf = (date = '2026-11-28') => paper('HB/0041', date, 5000);
const row = (draft: GstReturnDraft, table: string) => draft.summary.find((one) => one.table === table);

describe('a leaf entered late, in the returns', () => {
	it('is listed by December’s GSTR-1 and taxed by November’s GSTR-3B when only the first of them had gone', async () => {
		const books = gstReturnBooks('monthly', {
			invoices: [paper('TI/1', '2026-11-10', 1000), paper('TI/2', '2026-12-10', 2000)],
		});
		const gstr1 = await books.filed('GSTR-1', '2026-11', '2026-12-11');
		expect(row(gstr1, '4A')).toMatchObject({ records: 1, taxable: 1000 });

		const entered = await books.enter(leaf(), '2026-12-14');
		expect([entered.reportedIn, entered.taxIn]).toEqual(['2026-12', undefined]);

		const november = await books.filed('GSTR-3B', '2026-11', '2026-12-18');
		expect(row(november, '3.1a')).toMatchObject({ taxable: 6000, tax: 300 });
		expect(november.setOff?.cash).toEqual({ igst: 0, cgst: 15_000, sgst: 15_000 });

		const december = await books.filed('GSTR-1', '2026-12');
		expect(row(december, '4A')).toMatchObject({ records: 2, taxable: 7000, tax: 350 });
		const paid = await books.filed('GSTR-3B', '2026-12');
		expect(row(paid, '3.1a')).toMatchObject({ taxable: 2000, tax: 100 });
		expect(row(paid, '5.1')).toMatchObject({ records: 0, tax: 0 });

		// The year's books and returns both hold 8,000.00 of supplies.
		const { rows } = await books.year();
		expect(rows.find(({ table }) => table === '4')).toMatchObject({ returns: 800_000, books: 800_000 });
	});

	it('has its number in the table 13 of the GSTR-1 that lists it', async () => {
		const between = vi.fn(async (..._asked: unknown[]) => ({
			issued: [
				{
					series: 'taxInvoice' as const,
					year: '2026-27',
					count: 41,
					number: 'HB/0041',
					day: '2026-11-28',
					cancelled: false,
				},
			],
			documentRows: [...GSTR1_DOCUMENT_ROWS.entries],
		}));
		const books = gstReturnBooks('monthly', { invoices: [], numbers: { between } });
		await books.filed('GSTR-1', '2026-11', '2026-12-11');
		await books.enter(leaf(), '2026-12-14');
		const december = await books.prepare('GSTR-1', '2026-12');
		expect(row(december, '13')).toMatchObject({ records: 1 });
		// The register is asked by the return's months, with the invoices this GSTR-1 lists.
		expect(between.mock.calls.at(-1)?.slice(1)).toEqual([
			'2026-12-01',
			'2026-12-31',
			{ invoices: [expect.objectContaining({ number: 'HB/0041' })], creditNotes: [] },
			['2026-12'],
		]);
	});

	it('pays its tax with December’s GSTR-3B, with interest, when both of November’s had gone', async () => {
		const books = gstReturnBooks('monthly', { invoices: [paper('TI/1', '2026-11-10', 1000)] });
		await books.filed('GSTR-1', '2026-11', '2026-12-11');
		await books.filed('GSTR-3B', '2026-11', '2026-12-18');
		expect(await books.enter(leaf(), '2026-12-26')).toMatchObject({ reportedIn: '2026-12', taxIn: '2026-12' });
		await books.filed('GSTR-1', '2026-12');
		const december = await books.prepare('GSTR-3B', '2026-12');
		expect(row(december, '3.1a')).toMatchObject({ taxable: 5000, tax: 250 });
		// Due 20 December, paid with the return due 20 January: 125.00 × 18% × 31 / 365 = 1.91 on each head.
		expect(row(december, '5.1')).toMatchObject({ records: 1, tax: 3.82 });
		expect(december.setOff?.interest).toEqual({ igst: 0, cgst: 191, sgst: 191 });
	});

	it('waits for the next quarter’s returns when a quarterly filer’s had gone', async () => {
		const books = gstReturnBooks('qrmp', { invoices: [paper('TI/1', '2026-12-10', 1000)] });
		await books.filed('GSTR-1', '2026-09', '2026-10-13');
		await books.filed('GSTR-3B', '2026-09', '2026-10-23');
		const entered = await books.enter(leaf('2026-08-20'), '2026-10-26');
		expect(entered).toMatchObject({ reportedIn: '2026-12', taxIn: '2026-12' });
		// Not in the IFF of a month in between, which takes papers by their own month only.
		expect(row(await books.prepare('IFF', '2026-10'), '4A')).toMatchObject({ records: 0 });
		const gstr1 = await books.filed('GSTR-1', '2026-12');
		expect(row(gstr1, '4A')).toMatchObject({ records: 2, taxable: 6000 });
		const gstr3b = await books.prepare('GSTR-3B', '2026-12');
		expect(row(gstr3b, '3.1a')).toMatchObject({ taxable: 6000, tax: 300 });
		// Due 24 October, paid with the return due 24 January: 125.00 × 18% × 92 / 365 = 5.67 on each head.
		expect(row(gstr3b, '5.1')).toMatchObject({ records: 1, tax: 11.34 });
	});

	it('adds to the turnover of the CMP-08 that takes it, for a composition GSTIN', async () => {
		const books = gstReturnBooks('monthly', {
			invoices: [paper('BS/1', '2026-09-10', 10_000), paper('BS/2', '2026-12-10', 20_000)],
			since: { kind: 'composition', compositionRatePercent: 1 },
		});
		expect(row(await books.filed('CMP-08', '2026-09', '2026-10-16'), 'cmp_outward')).toMatchObject({
			taxable: 10_000,
			tax: 100,
		});
		const entered = await books.enter(leaf('2026-09-28'), '2026-10-25');
		expect([entered.reportedIn, entered.taxIn]).toEqual([undefined, '2026-12']);
		expect(row(await books.prepare('CMP-08', '2026-12'), 'cmp_outward')).toMatchObject({
			taxable: 25_000,
			tax: 250,
		});
	});

	it('names the due day it can’t find when the GSTIN’s terms no longer reach back to the leaf', async () => {
		const kept = { ...leaf(), reportedIn: '2026-12', taxIn: '2026-12' };
		const books = gstReturnBooks('monthly', { invoices: [kept], since: { from: '2026-12-01' } });
		await books.filed('GSTR-1', '2026-12');
		expect((await books.prepare('GSTR-3B', '2026-12')).problems).toEqual([
			{ table: '4A', problem: 'gstr2b_missing', document: '2026-12' },
			{ table: '5.1', problem: 'interest_due_date_missing', document: '2026-12' },
		]);
	});
});

describe('a leaf and a return being approved', () => {
	const checked = async () => {
		const books = gstReturnBooks('monthly', { invoices: [paper('TI/1', '2026-11-10', 1000)] });
		return { books, draft: await books.prepare('GSTR-1', '2026-11', undefined, '2026-12-08') };
	};

	it('is in the return’s figures when it came first, so the draft is prepared again before it is approved', async () => {
		const { books, draft } = await checked();
		expect(await books.enter(leaf(), '2026-12-09')).not.toHaveProperty('reportedIn');
		expect(await books.returns.changes(draft.id)).toMatchObject({
			changed: true,
			documents: [{ number: 'HB/0041', change: 'issued' }],
		});
		await expect(books.approved(draft, '2026-12-10')).rejects.toMatchObject({
			response: { message: 'gst_return_figures_changed' },
		});
	});

	it('goes to the next return when the approval came first, also before the return is marked filed', async () => {
		const { books, draft } = await checked();
		expect(await books.approved(draft, '2026-12-10')).toMatchObject({ status: 'approved' });
		expect(await books.enter(leaf(), '2026-12-10')).toMatchObject({ reportedIn: '2026-12' });
	});

	it('is counted when it comes in the middle of the approval, which then checks again', async () => {
		const { books, draft } = await checked();
		const at = new Date('2026-12-10T06:00:00.000Z');
		const step = (to: string, version: number) =>
			books.returns.step(draft.id, { to, version } as never, accountant, at);
		const { version } = await step('checked', draft.version);
		books.meanwhile(() => books.enter(leaf(), '2026-12-10'));
		await expect(step('approved', version)).rejects.toMatchObject({
			response: { message: 'gst_return_figures_changed' },
		});
	});
});

describe('the turns of one GSTIN', () => {
	const bench = () => {
		let taken = 0;
		const takeTurns = vi.fn(async (..._given: unknown[]) => {
			taken += 1;
		});
		const context = { session: 'in-test' };
		const turns = new GstReturnTurns(
			{ takeTurns, turnsTaken: async () => taken } as never,
			{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work(context) } as never,
		);
		return { turns, takeTurns, context };
	};

	it('are taken inside the transaction that issues the paper', async () => {
		const { turns, takeTurns, context } = bench();
		await turns.take('reg', context);
		expect(takeTurns).toHaveBeenCalledExactlyOnceWith(['gst-returns:reg'], null, context);
	});

	it('close a return on work nobody was in between of, and work again when somebody was', async () => {
		const { turns, context } = bench();
		const save = vi.fn(async () => 'saved');
		const work = vi.fn(async () => save);
		expect(await turns.close('reg', work)).toBe('saved');
		expect(save).toHaveBeenCalledExactlyOnceWith(context);

		work.mockImplementationOnce(async () => {
			await turns.take('reg', context);
			return save;
		});
		expect(await turns.close('reg', work)).toBe('saved');
		expect([work.mock.calls.length, save.mock.calls.length]).toEqual([3, 2]);
	});

	it('give up after three tries with nothing saved', async () => {
		const { turns, context } = bench();
		const save = vi.fn(async () => 'saved');
		const busy = turns.close('reg', async () => {
			await turns.take('reg', context);
			return save;
		});
		await expect(busy).rejects.toBeInstanceOf(ConflictException);
		await expect(busy).rejects.toMatchObject({ response: { message: 'gst_draft_changed' } });
		expect(save).not.toHaveBeenCalled();
	});
});

describe('the paper’s months before anything is saved', () => {
	const on = new Date('2026-12-14T06:00:00.000Z');

	it('come with the day the month’s GSTR-1 was filed, once that return no longer takes the paper', async () => {
		const books = gstReturnBooks('monthly', { invoices: [paper('TI/1', '2026-11-10', 1000)] });
		await books.filed('GSTR-1', '2026-10', '2026-11-11');
		const { paperMonths } = books;
		expect(await paperMonths.preview('reg', '2026-11-28', on)).toEqual({ filedOn: null });
		await books.filed('GSTR-1', '2026-11', '2026-12-11');
		expect(await paperMonths.preview('reg', '2026-11-28', on)).toEqual({
			reportedIn: '2026-12',
			filedOn: '2026-12-11',
		});
		// A day before the GSTIN was registered has no return at all.
		expect(await paperMonths.preview('reg', '2026-03-28', on)).toEqual({ filedOn: null });
	});

	it('come without a day when the return is only approved here', async () => {
		const books = gstReturnBooks('monthly', { invoices: [paper('TI/1', '2026-11-10', 1000)] });
		await books.approved(await books.prepare('GSTR-1', '2026-11', undefined, '2026-12-08'), '2026-12-10');
		expect(await books.paperMonths.preview('reg', '2026-11-28', on)).toEqual({
			reportedIn: '2026-12',
			filedOn: null,
		});
	});

	it('come with the quarter’s day for a quarterly filer', async () => {
		const books = gstReturnBooks('qrmp', { invoices: [] });
		await books.filed('GSTR-1', '2026-09', '2026-10-13');
		expect(await books.paperMonths.preview('reg', '2026-08-20', on)).toEqual({
			reportedIn: '2026-12',
			filedOn: '2026-10-13',
		});
	});

	it('are refused for a GSTIN the company doesn’t have, today as on any day', async () => {
		const { paperMonths } = gstReturnBooks('monthly', { invoices: [] });
		await expect(paperMonths.preview('other', '2026-11-28')).rejects.toBeInstanceOf(NotFoundException);
		await expect(paperMonths.monthsFor('other', '2026-11-28', {} as never)).rejects.toMatchObject({
			response: { message: 'gst_registration_unknown' },
		});
	});
});
