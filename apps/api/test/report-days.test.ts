import { istDay } from '@saha-textile/core-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BooksViewDays } from '../src/date-rules/books-view-days';
import { GstByMonthService } from '../src/gst/gst-by-month.service';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { StockReportsService } from '../src/purchasing/stock-reports.service';
import { BooksExportService } from '../src/reports/books-export';
import { CaroStockService } from '../src/reports/caro-stock';
import { dateRulesOver, refusedDay } from './date-rules-memory';

/**
 * From and until of a report, asked for by a script: the same days work as in the page's boxes, the real rule says why
 * another is refused, and a refused range reads nothing.
 */

const NOW = new Date('2026-12-26T05:00:00.000Z');
beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

/** A store nothing may ask. */
const unread = new Proxy(
	{},
	{
		get: (_, name) => () => {
			throw new Error(`${String(name)} was read`);
		},
	},
) as never;

/** The books start on 1 July 2026; `posted` are the days of older entries that still stand. */
const dates = dateRulesOver({ booksStartOn: '2026-07-01' });
const viewed = (posted: string[] = []) =>
	new BooksViewDays(dates, { postedDays: async () => posted.map((first) => ({ first }) as never) });

const booksExport = (days = viewed()) => {
	const service = new BooksExportService(unread, unread, unread, unread, unread, null, days);
	return (from: string, to: string) => service.export({ format: 'tally_xml', from, to }, undefined);
};
const caroStock = (days = viewed()) => {
	const service = new CaroStockService(unread, unread, unread, unread, unread, days);
	return (from: string, to: string) => service.report({ from, to, locationId: null });
};
const gstMonths = (days = viewed()) => {
	const service = new GstByMonthService(unread, unread, unread, unread, days);
	return (from: string, to: string) => service.months({ gstRegistrationId: 'gst_1', from, to });
};

describe('the days a report on the books covers', () => {
	for (const [name, ask] of [
		['the books exported', booksExport()],
		['the stock counts against CARO', caroStock()],
	] as const)
		it(`${name}: from the books’ eve to today`, async () => {
			expect(istDay(NOW)).toBe('2026-12-26');
			const works = { field: 'booksView.asAt', first: '2026-06-30', last: '2026-12-26' };
			expect(await refusedDay(ask('2026-07-01', '2026-12-27'))).toEqual({
				code: 'date_after_today',
				path: 'to',
				sent: '2026-12-27',
				...works,
			});
			expect(await refusedDay(ask('2026-04-01', '2026-12-26'))).toEqual({
				code: 'date_before_books',
				path: 'from',
				sent: '2026-04-01',
				...works,
			});
			// Both days work: only now is anything read.
			expect(await refusedDay(ask('2026-06-30', '2026-12-26'))).toMatch(/was read$/);
		});

	it('goes back to an older entry that still stands', async () => {
		expect(await refusedDay(caroStock(viewed(['2026-05-02']))('2026-05-02', '2026-12-26'))).toMatch(/was read$/);
		expect(await refusedDay(caroStock(viewed(['2026-05-02']))('2026-05-01', '2026-12-26'))).toMatchObject({
			code: 'date_before_books',
			first: '2026-05-02',
		});
	});

	it('is refused the wrong way round, the export in the words every report has', async () => {
		expect(await refusedDay(caroStock()('2026-12-02', '2026-12-01'))).toMatchObject({
			code: 'date_before_start',
			path: 'to',
		});
		expect(await refusedDay(booksExport()('2026-12-02', '2026-12-01'))).toMatchObject({
			code: 'report_period_backwards',
		});
	});

	it('GST by month: from the month of the books’ eve to the month that runs', async () => {
		const works = { field: 'booksView.month', first: '2026-06', last: '2026-12' };
		expect(await refusedDay(gstMonths()('2026-07', '2027-01'))).toEqual({
			code: 'date_after_today',
			path: 'to',
			sent: '2027-01',
			...works,
		});
		expect(await refusedDay(gstMonths()('2026-05', '2026-12'))).toEqual({
			code: 'date_before_books',
			path: 'from',
			sent: '2026-05',
			...works,
		});
		expect(await refusedDay(gstMonths()('2026-06', '2026-12'))).toMatch(/was read$/);
	});
});

describe('the days of a purchase list and of the stock movements', () => {
	it('bills that differ: any day a bill was written, up to today', async () => {
		const unused = Array.from({ length: 24 }, () => unread) as unknown as ConstructorParameters<
			typeof PurchaseEntriesService
		>;
		unused[24] = dates;
		const service = new PurchaseEntriesService(...unused);
		const ask = (from: string, to: string) => refusedDay(service.differences({ from, to }));
		expect(await ask('2026-04-01', '2026-12-27')).toEqual({
			code: 'date_after_today',
			path: 'to',
			field: 'purchaseDifference.billedOn',
			sent: '2026-12-27',
			first: null,
			last: '2026-12-26',
		});
		expect(await ask('2026-12-02', '2026-12-01')).toMatchObject({ code: 'date_before_start', path: 'to' });
		expect(await ask('2019-01-01', '2026-12-26')).toBe('Error: postedBetween was read');
	});

	it('stock movements: either end may be left open, and neither is after today', async () => {
		const service = new StockReportsService(unread, unread, unread, unread, unread, dates);
		const ask = (range: { from?: string; to?: string }) =>
			refusedDay(service.movements({ ...range, page: 1, pageSize: 30 }));
		expect(await ask({ from: '2026-12-27' })).toMatchObject({ code: 'report_day_in_future', path: 'from' });
		expect(await ask({ to: '2062-12-26' })).toMatchObject({ code: 'report_day_in_future', path: 'to' });
		expect(await ask({ from: '2026-12-02', to: '2026-12-01' })).toMatchObject({ path: 'to' });
		for (const range of [{}, { from: '2019-01-01' }, { to: '2026-12-26' }])
			expect(await ask(range)).toBe('Error: ledger was read');
	});
});
