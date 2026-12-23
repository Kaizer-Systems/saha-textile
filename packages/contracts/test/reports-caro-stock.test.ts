import { describe, expect, it } from 'vitest';

import { StockCount, StockCountStart } from '../src/inventory';
import { CaroClassRow, CaroStockQuery, CaroStockReport, Clause35Query, Clause35Report } from '../src/reports';

/** CARO 2020 3(ii)(a): each posted count's discrepancy by class of stock, flagged at 10% or more. */

const accepted = (input: unknown) => expect(input).toBe(true);
const refused = (input: unknown) => expect(input).toBe(false);

const pieces = {
	soldBy: 'piece',
	bookQty: 100,
	countedQty: 90,
	differenceQty: -10,
	percent: 10,
	differenceINR: -1_250.5,
	reportable: true,
};

describe('a class of stock in a count', () => {
	it('keeps pieces or metres in whole units, the share to report against and the value of the difference', () => {
		expect(CaroClassRow.parse(pieces)).toEqual(pieces);
		accepted(CaroClassRow.safeParse({ ...pieces, soldBy: 'metre', bookQty: 0, percent: null }).success);
		refused(CaroClassRow.safeParse({ ...pieces, soldBy: 'kilo' }).success);
		refused(CaroClassRow.safeParse({ ...pieces, countedQty: 90.5 }).success);
		refused(CaroClassRow.safeParse({ ...pieces, reportable: undefined }).success);
	});
});

describe('the stock verification report', () => {
	it('lists each posted count in the period with its classes, and how many are reportable', () => {
		const report = {
			from: '2026-04-01',
			to: '2027-03-31',
			counts: [
				{
					id: 'sc_1',
					number: 'SC/26-27/0003',
					label: 'Year-end count, Kolkata',
					postedAt: '2027-03-31T12:00:00.000Z',
					classes: [pieces],
				},
			],
			reportable: 1,
		};
		expect(CaroStockReport.parse(report)).toEqual({
			...report,
			locationId: null,
			counts: [{ ...report.counts[0], locationId: null }],
			caro: null,
		});
		accepted(CaroStockReport.safeParse({ ...report, counts: [], reportable: 0 }).success);
		refused(CaroStockReport.safeParse({ ...report, reportable: 0.5 }).success);
		refused(CaroStockReport.safeParse({ ...report, counts: [{ ...report.counts[0], id: '' }] }).success);
		refused(CaroStockReport.safeParse({ ...report, from: '1 Apr 2026' }).success);
	});
});

describe('counts by location (brief 25 SC1, SC2)', () => {
	it('asks for the report over a period, for one location’s counts or every count', () => {
		const period = { from: '2026-04-01', to: '2027-03-31' };
		expect(CaroStockQuery.parse(period)).toEqual({ ...period, locationId: null });
		expect(CaroStockQuery.parse({ ...period, locationId: 'loc_warehouse' }).locationId).toBe('loc_warehouse');
		refused(CaroStockQuery.safeParse({ ...period, locationId: '' }).success);
		refused(CaroStockQuery.safeParse({ ...period, to: '31-03-2027' }).success);
		refused(CaroStockQuery.safeParse({ from: period.from }).success);
	});

	it('names the location a report and each of its counts are for, null for every location', () => {
		const count = {
			id: 'sc_2',
			number: 'SC/26-27/0004',
			label: 'Year-end count, warehouse',
			locationId: 'loc_warehouse',
			postedAt: '2027-03-31T12:00:00.000Z',
			classes: [pieces],
		};
		const report = {
			from: '2026-04-01',
			to: '2027-03-31',
			locationId: 'loc_warehouse',
			counts: [count],
			reportable: 1,
		};
		expect(CaroStockReport.parse(report)).toEqual({ ...report, caro: null });
		refused(CaroStockReport.safeParse({ ...report, counts: [{ ...count, locationId: '' }] }).success);
	});

	it('starts a count at a location, or every location as one when none is named', () => {
		const start = { scope: { kind: 'all' } };
		expect(StockCountStart.parse(start)).toEqual({
			scope: { kind: 'all', categoryIds: [], variantIds: [] },
			locationId: null,
			blind: true,
			counterIds: [],
			label: '',
		});
		expect(StockCountStart.parse({ ...start, locationId: 'loc_kolkata' }).locationId).toBe('loc_kolkata');
		refused(StockCountStart.safeParse({ ...start, locationId: '' }).success);
		// A count made before locations reads as every location.
		expect(StockCount.shape.locationId.parse(undefined)).toBeNull();
		expect(StockCount.shape.locationId.parse('loc_kolkata')).toBe('loc_kolkata');
	});
});

describe('whether CARO applies to the year (A-27, RS-CARO)', () => {
	const period = { from: '2026-04-01', to: '2027-03-31', counts: [], reportable: 0 };

	it('says whether CARO applies to the year the period ends in, why not, and the line in force', () => {
		const applies = { yearEnd: '2027-03-31', applies: true, basis: 'applies', linePercent: 10 };
		expect(CaroStockReport.parse({ ...period, caro: applies }).caro).toEqual(applies);
		for (const basis of ['not_a_company', 'excluded_kind', 'small_company', 'private_within_limits'])
			accepted(
				CaroStockReport.safeParse({ ...period, caro: { ...applies, applies: false, basis, linePercent: null } })
					.success,
			);
		refused(CaroStockReport.safeParse({ ...period, caro: { ...applies, basis: 'exempt' } }).success);
		refused(CaroStockReport.safeParse({ ...period, caro: { ...applies, yearEnd: '31-03-2027' } }).success);
	});
});

describe('the quantities of goods traded (Form 3CD clause 35)', () => {
	const row = {
		productId: 'p_saree',
		title: 'Banarasi saree',
		soldBy: 'piece',
		opening: 15,
		openingLoaded: 1,
		purchases: 20,
		purchaseReturns: 2,
		sales: 15,
		salesReturns: 1,
		shortage: 4,
		excess: 1,
		other: 0,
		closing: 17,
	};
	const report = {
		year: '2026-27',
		from: '2026-04-01',
		to: '2027-03-31',
		taxAudit: {
			turnoverINR: 20_000_000,
			turnoverFrom: 'books',
			limitINR: 10_000_000,
			lowCashLimitINR: 100_000_000,
			applies: 'depends_on_cash_share',
		},
		items: [row],
	};

	it('asks for a financial year, and gives each item’s quantities beside whether a tax audit applies', () => {
		expect(Clause35Query.parse({ year: '2026-27' })).toEqual({ year: '2026-27' });
		refused(Clause35Query.safeParse({ year: '2026' }).success);
		expect(Clause35Report.parse(report)).toEqual(report);
		accepted(
			Clause35Report.safeParse({
				...report,
				taxAudit: {
					...report.taxAudit,
					turnoverFrom: 'confirmed',
					limitINR: null,
					lowCashLimitINR: null,
					applies: 'no_rule_data',
				},
			}).success,
		);
		refused(Clause35Report.safeParse({ ...report, taxAudit: { ...report.taxAudit, applies: 'maybe' } }).success);
		refused(Clause35Report.safeParse({ ...report, items: [{ ...row, sales: 1.5 }] }).success);
		refused(Clause35Report.safeParse({ ...report, items: [{ ...row, soldBy: 'kilo' }] }).success);
	});
});
