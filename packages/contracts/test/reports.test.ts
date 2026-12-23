import { describe, expect, it } from 'vitest';

import {
	FinancialStatement,
	FinancialYearSpan,
	PlByLocation,
	PlByLocationFileQuery,
	PlByLocationQuery,
	StatementCompare,
	StatementFileFormat,
	StatementFileQuery,
	StatementWords,
	ReportCatalogue,
	ReportDataset,
	ReportDefinition,
	ReportDefinitionEdit,
	ReportDefinitionWrite,
	ReportFieldInfo,
	ReportFieldType,
	ReportFilter,
	ReportRun,
	ReportSpec,
	ReportTable,
	StatementKind,
	StatementQuery,
} from '../src/reports';

/** Reports (accounts brief U, V): the statements by location and the custom report builder. */

const accepted = (input: unknown) => expect(input).toBe(true);
const refused = (input: unknown) => expect(input).toBe(false);
const keys = (count: number) => Array.from({ length: count }, (_, at) => `field${at}`);

describe('the financial statements', () => {
	it('shows a balance sheet as at a day or a profit and loss for a period, compared or not, at a location or all', () => {
		expect(StatementKind.options).toEqual(['balanceSheet', 'profitLoss']);
		expect(StatementCompare.options).toEqual(['yearBefore', 'none']);
		expect(StatementQuery.parse({})).toEqual({});
		expect(StatementQuery.parse({ asAt: '2027-03-31', locationId: 'loc_kolkata' })).toEqual({
			asAt: '2027-03-31',
			locationId: 'loc_kolkata',
		});
		expect(StatementQuery.parse({ from: '2026-04-01', to: '2027-03-31', compare: 'none' })).toEqual({
			from: '2026-04-01',
			to: '2027-03-31',
			compare: 'none',
		});
		refused(StatementQuery.safeParse({ asAt: '31-03-2027' }).success);
		refused(StatementQuery.safeParse({ locationId: '' }).success);
		refused(StatementQuery.safeParse({ compare: 'twoYears' }).success);
		// As a file: the PDF or the workbook, with its notes or without.
		expect(StatementFileFormat.options).toEqual(['pdf', 'xlsx']);
		expect(StatementFileQuery.parse({ asAt: '2027-03-31', notes: 'no' })).toEqual({
			asAt: '2027-03-31',
			notes: 'no',
		});
		refused(StatementFileQuery.safeParse({ notes: 'true' }).success);
	});

	it('names the layout a statement came from, and carries its lines, notes and checks as they read', () => {
		const statement = {
			asAt: '2027-03-31',
			lastAsAt: null,
			rows: [
				{
					key: 'sales',
					label: 'Sales',
					depth: 0,
					side: 'credit',
					thisYearPaise: 10_000_000,
					lastYearPaise: null,
					ledgers: [{ id: 'led_sales', name: 'Sales', thisYearPaise: 10_000_000, lastYearPaise: null }],
				},
			],
			problems: [],
			code: 'RP-NCE-PL',
			name: 'Profit and loss',
			version: 1,
			kind: 'profitLoss',
			from: '2026-04-01',
			to: '2027-03-31',
			compare: { from: '2025-04-01', to: '2026-03-31', blank: true },
			booksStartOn: '2026-04-01',
			financialYear: { from: '2026-04-01', to: '2027-03-31', label: '2026-27' },
			location: null,
			company: {
				tradeName: 'K.R. Marketing',
				legalName: 'Ananya Sen',
				kind: 'proprietorship',
				pan: 'DBYPS6736R',
				cin: null,
				llpin: null,
				people: [{ name: 'Ananya Sen', role: 'proprietor' }],
				address: '11/1A, K.B. Bose Road, Barasat, West Bengal 700124',
				place: 'Barasat',
				gstins: [{ gstin: '19DBYPS6736R1ZZ', state: 'West Bengal' }],
			},
			lines: [
				{
					key: 'sales',
					kind: 'line',
					label: 'Sales',
					words: null,
					depth: 0,
					note: 1,
					thisPaise: 10_000_000,
					lastPaise: null,
					warn: [],
				},
			],
			notes: [
				{
					number: 1,
					key: 'sales',
					title: 'Sales',
					kind: 'ledgers',
					rows: [{ ledgerId: 'led_sales', label: 'Sales', words: null, paise: 10_000_000 }],
					paise: 10_000_000,
					openingOn: null,
				},
			],
			checks: [{ kind: 'balanced', column: 'this', paise: 1, line: null, cleared: null }],
		};
		const parsed = FinancialStatement.parse(statement);
		expect(parsed).toEqual({
			...statement,
			// §9 and §9b: the company's phone and email, and a location's own details (none: the whole business).
			company: { ...statement.company, phone: '', email: '', here: null },
			capitalAccount: null,
			rows: [{ ...statement.rows[0], ledgers: [{ ...statement.rows[0]?.ledgers[0], overdraft: false }] }],
		});
		expect(StatementWords.options).toContain('lossYearCapital');
		refused(
			FinancialStatement.safeParse({ ...statement, lines: [{ ...statement.lines[0], kind: 'note' }] }).success,
		);
		refused(
			FinancialStatement.safeParse({ ...statement, lines: [{ ...statement.lines[0], warn: ['both'] }] }).success,
		);
		refused(
			FinancialStatement.safeParse({ ...statement, company: { ...statement.company, kind: 'trust' } }).success,
		);
		refused(
			FinancialStatement.safeParse({
				...statement,
				notes: [{ ...statement.notes[0], rows: [{ ledgerId: null, label: '', words: 'cash', paise: 1 }] }],
			}).success,
		);
		refused(
			FinancialStatement.safeParse({ ...statement, checks: [{ ...statement.checks[0], kind: 'fine' }] }).success,
		);
		refused(FinancialStatement.safeParse({ ...statement, version: 1.5 }).success);
		// Revision 6, C3: a balance sheet's owners' funds as a capital account, a column per owner or partner account.
		const capitalAccount = {
			style: 'rows',
			underKey: 'owners_funds',
			replaces: ['year_profit'],
			openingOn: '2026-04-01',
			columns: [
				{
					name: '',
					openingPaise: 40_000_000,
					broughtInPaise: 100_000_000,
					profitPaise: -102_822_624,
					drawingsPaise: 2_500_000,
					otherPaise: 0,
					closingPaise: 34_677_376,
				},
			],
		};
		expect(FinancialStatement.parse({ ...statement, capitalAccount }).capitalAccount).toEqual(capitalAccount);
		refused(
			FinancialStatement.safeParse({ ...statement, capitalAccount: { ...capitalAccount, style: 'tree' } })
				.success,
		);
		refused(
			FinancialStatement.safeParse({
				...statement,
				capitalAccount: { ...capitalAccount, columns: [{ ...capitalAccount.columns[0], otherPaise: 0.5 }] },
			}).success,
		);
		refused(FinancialStatement.safeParse({ ...statement, code: undefined }).success);
		// Owner lock (12 Dec 2026): the company's own financial year comes with every statement, as two days.
		refused(FinancialStatement.safeParse({ ...statement, financialYear: undefined }).success);
		refused(FinancialStatement.safeParse({ ...statement, financialYear: { from: '2026-04-01' } }).success);
		const calendar = { from: '2026-01-01', to: '2026-12-31', label: '2026' };
		expect(FinancialYearSpan.parse(calendar)).toEqual(calendar);
		refused(FinancialYearSpan.safeParse({ ...calendar, label: '' }).success);
	});

	it('sets profit and loss for a period side by side by location, in paise', () => {
		expect(PlByLocationQuery.parse({ from: '2026-04-01', to: '2027-03-31' })).toEqual({
			from: '2026-04-01',
			to: '2027-03-31',
		});
		refused(PlByLocationQuery.safeParse({ from: '2026-04-01' }).success);
		expect(PlByLocationFileQuery.parse({ from: '2026-04-01', to: '2027-03-31', notes: 'yes' }).notes).toBe('yes');
		const pl = {
			from: '2026-04-01',
			to: '2027-03-31',
			code: 'RP-NCE-PL',
			name: 'Profit and loss',
			locations: [
				{ id: 'loc_kolkata', name: 'Kolkata' },
				{ id: 'loc_barasat', name: 'Barasat' },
			],
			rows: [
				{
					key: 'sales',
					label: 'Sales',
					depth: 0,
					side: 'credit',
					byLocation: { loc_kolkata: 7_000_000, loc_barasat: 3_000_000 },
					totalPaise: 10_000_000,
				},
			],
			problems: ['report_source_unknown:role:freight_in'],
			financialYear: { from: '2026-04-01', to: '2027-03-31', label: '2026-27' },
		};
		// A location with no short code reads an empty one; the business comes with the report.
		expect(PlByLocation.parse(pl)).toEqual({
			...pl,
			locations: pl.locations.map((l) => ({ ...l, shortCode: '' })),
		});
		refused(PlByLocation.safeParse({ ...pl, rows: [{ ...pl.rows[0], depth: -1 }] }).success);
		refused(PlByLocation.safeParse({ ...pl, rows: [{ ...pl.rows[0], side: 'both' }] }).success);
		refused(PlByLocation.safeParse({ ...pl, rows: [{ ...pl.rows[0], byLocation: { loc_kolkata: 0.5 } }] }).success);
		refused(PlByLocation.safeParse({ ...pl, financialYear: null }).success);
	});
});

describe('the custom report builder', () => {
	it('reports on ledger lines, invoice lines, invoices or the audit trail, in five kinds of field', () => {
		expect(ReportDataset.options).toEqual([
			'ledgerLines',
			'invoiceLines',
			'invoices',
			'auditLines',
			// Business Insights B3.
			'orderLines',
			'orders',
			'customers',
			'returns',
			'stock',
			'purchases',
			'shipments',
			// Brief 26 revision 11 (K9).
			'payments',
		]);
		expect(ReportFieldType.options).toEqual(['text', 'number', 'money', 'date', 'percent']);
		const field = { key: 'taxable', type: 'money', summable: true };
		expect(ReportFieldInfo.parse(field)).toEqual(field);
		refused(ReportFieldInfo.safeParse({ ...field, type: 'boolean' }).success);
		const sources = {
			orderLines: [],
			orders: [],
			customers: [],
			returns: [],
			stock: [],
			purchases: [],
			shipments: [],
		};
		const catalogue = {
			ledgerLines: [field],
			invoiceLines: [],
			invoices: [field],
			auditLines: [],
			payments: [field],
			...sources,
		};
		expect(ReportCatalogue.parse(catalogue)).toEqual(catalogue);
		refused(ReportCatalogue.safeParse({ ledgerLines: [], invoices: [] }).success);
		refused(ReportCatalogue.safeParse({ ledgerLines: [], invoiceLines: [], invoices: [] }).success);
	});

	it('filters a field by an operation and up to 50 values of up to 80 letters', () => {
		const filter = { field: ' buyer ', op: 'in', values: ['Ananya Sen'] };
		expect(ReportFilter.parse(filter)).toEqual({ ...filter, field: 'buyer' });
		for (const op of ['is', 'isNot', 'in', 'contains', 'gt', 'lt', 'between'])
			accepted(ReportFilter.safeParse({ ...filter, op }).success);
		refused(ReportFilter.safeParse({ ...filter, op: 'like' }).success);
		accepted(ReportFilter.safeParse({ ...filter, values: keys(50) }).success);
		refused(ReportFilter.safeParse({ ...filter, values: keys(51) }).success);
		refused(ReportFilter.safeParse({ ...filter, values: ['x'.repeat(81)] }).success);
		refused(ReportFilter.safeParse({ ...filter, field: '  ' }).success);
		refused(ReportFilter.safeParse({ ...filter, field: 'x'.repeat(41) }).success);
	});

	it('B3: takes the new sources, an aggregate per column, date groups and a Columns field', () => {
		for (const dataset of ['orderLines', 'orders', 'customers', 'returns', 'stock', 'purchases', 'shipments'])
			accepted(ReportSpec.safeParse({ dataset, columns: ['x'] }).success);
		const spec = ReportSpec.parse({
			dataset: 'orderLines',
			columns: ['kind', 'sales', 'customer'],
			groupBy: ['kind'],
			aggregates: { sales: 'avg', customer: 'distinct' },
			buckets: { date: 'quarter' },
			pivot: ' month ',
		});
		expect(spec).toMatchObject({
			aggregates: { sales: 'avg', customer: 'distinct' },
			buckets: { date: 'quarter' },
			pivot: 'month',
		});
		for (const aggregate of ['sum', 'count', 'avg', 'min', 'max', 'distinct'])
			accepted(ReportSpec.safeParse({ dataset: 'orders', columns: ['x'], aggregates: { x: aggregate } }).success);
		refused(ReportSpec.safeParse({ dataset: 'orders', columns: ['x'], aggregates: { x: 'median' } }).success);
		refused(ReportSpec.safeParse({ dataset: 'orders', columns: ['x'], buckets: { date: 'hour' } }).success);
		refused(
			ReportSpec.safeParse({ dataset: 'orders', columns: ['x'], aggregates: { ['x'.repeat(41)]: 'sum' } })
				.success,
		);
		const many = Object.fromEntries(keys(21).map((key) => [key, 'count']));
		refused(ReportSpec.safeParse({ dataset: 'orders', columns: ['x'], aggregates: many }).success);
		refused(ReportSpec.safeParse({ dataset: 'orders', columns: ['x'], pivot: '' }).success);
	});

	it('takes 1 to 20 columns, with no filters, groups, totals or sort unless chosen', () => {
		expect(ReportSpec.parse({ dataset: 'invoices', columns: ['document'] })).toEqual({
			dataset: 'invoices',
			columns: ['document'],
			filters: [],
			// Brief 26 N9: a saved report's conditions read as one "all" group.
			match: 'all',
			groups: [],
			groupBy: [],
			totals: [],
			sort: null,
			// Business Insights B3: sums, no date groups and no pivot unless chosen.
			aggregates: {},
			buckets: {},
			pivot: null,
		});
		accepted(ReportSpec.safeParse({ dataset: 'invoices', columns: keys(20) }).success);
		refused(ReportSpec.safeParse({ dataset: 'invoices', columns: [] }).success);
		refused(ReportSpec.safeParse({ dataset: 'invoices', columns: keys(21) }).success);
		refused(ReportSpec.safeParse({ dataset: 'payroll', columns: ['document'] }).success);
		// N9: groups nest up to three deep.
		const leaf = { match: 'any', filters: [{ field: 'buyer', op: 'notEmpty', values: [] }] };
		const three = { match: 'all', filters: [], groups: [{ match: 'none', filters: [], groups: [leaf] }] };
		accepted(ReportSpec.safeParse({ dataset: 'invoices', columns: ['document'], groups: [three] }).success);
		expect(
			ReportSpec.safeParse({
				dataset: 'invoices',
				columns: ['document'],
				groups: [{ match: 'all', filters: [], groups: [three] }],
			}).error?.issues[0]?.message,
		).toBe('report_groups_too_deep');
		refused(ReportSpec.safeParse({ dataset: 'invoices', columns: ['document'], match: 'some' }).success);
	});

	it('takes at most 10 filters, 3 groups and 12 totals, and a sort up or down', () => {
		const base = { dataset: 'invoices', columns: ['document'] };
		const filter = { field: 'buyer', op: 'is', values: ['x'] };
		accepted(ReportSpec.safeParse({ ...base, filters: Array.from({ length: 10 }, () => filter) }).success);
		refused(ReportSpec.safeParse({ ...base, filters: Array.from({ length: 11 }, () => filter) }).success);
		accepted(ReportSpec.safeParse({ ...base, groupBy: keys(3) }).success);
		refused(ReportSpec.safeParse({ ...base, groupBy: keys(4) }).success);
		accepted(ReportSpec.safeParse({ ...base, totals: keys(12) }).success);
		refused(ReportSpec.safeParse({ ...base, totals: keys(13) }).success);
		expect(ReportSpec.parse({ ...base, sort: { field: 'taxable', direction: 'desc' } }).sort).toEqual({
			field: 'taxable',
			direction: 'desc',
		});
		refused(ReportSpec.safeParse({ ...base, sort: { field: 'taxable', direction: 'up' } }).success);
	});

	it('runs a spec over a period, in full unless it is the preview', () => {
		const run = { spec: { dataset: 'invoices', columns: ['document'] }, from: '2026-11-01', to: '2026-11-30' };
		expect(ReportRun.parse(run).preview).toBe(false);
		expect(ReportRun.parse({ ...run, preview: true }).preview).toBe(true);
		refused(ReportRun.safeParse({ ...run, from: '1 Nov 2026' }).success);
		refused(ReportRun.safeParse({ ...run, spec: { dataset: 'invoices', columns: [] } }).success);
	});

	it('gives the table: typed columns, rows of text, numbers or empty, totals, the count and whether it was cut', () => {
		const table = {
			columns: [
				{ key: 'location', type: 'text' },
				{ key: 'taxable', type: 'money' },
			],
			rows: [
				['Kolkata', 400_000],
				[null, 0],
			],
			totals: [null, 400_000],
			count: 2,
			truncated: false,
		};
		expect(ReportTable.parse(table)).toEqual(table);
		refused(ReportTable.safeParse({ ...table, rows: [[true]] }).success);
		refused(ReportTable.safeParse({ ...table, totals: ['x'] }).success);
		refused(ReportTable.safeParse({ ...table, count: -1 }).success);
	});
});

describe('saved reports', () => {
	const write = {
		name: ' Margin by location ',
		spec: { dataset: 'invoices', columns: ['location', 'marginPercent'], groupBy: ['location'] },
		from: '2026-11-01',
		to: '2026-11-30',
	};

	it('saves the choices under “Saved by you”, for the person who saved it, with the days kept unless a period moves', () => {
		expect(ReportDefinitionWrite.parse(write)).toMatchObject({
			name: 'Margin by location',
			folder: 'Saved by you',
			periodPreset: null,
			openTo: 'me',
			roleIds: [],
		});
		expect(
			ReportDefinitionWrite.parse({
				...write,
				folder: ' Sales ',
				periodPreset: ' this_month ',
				openTo: 'roles',
				roleIds: ['role_accounts'],
			}),
		).toMatchObject({ folder: 'Sales', periodPreset: 'this_month', openTo: 'roles', roleIds: ['role_accounts'] });
	});

	it('refuses an empty or long name or folder, an unknown audience, more than 20 roles, or a long preset', () => {
		refused(ReportDefinitionWrite.safeParse({ ...write, name: '  ' }).success);
		refused(ReportDefinitionWrite.safeParse({ ...write, name: 'x'.repeat(81) }).success);
		refused(ReportDefinitionWrite.safeParse({ ...write, folder: '' }).success);
		refused(ReportDefinitionWrite.safeParse({ ...write, folder: 'x'.repeat(61) }).success);
		refused(ReportDefinitionWrite.safeParse({ ...write, openTo: 'public' }).success);
		accepted(ReportDefinitionWrite.safeParse({ ...write, roleIds: keys(20) }).success);
		refused(ReportDefinitionWrite.safeParse({ ...write, roleIds: keys(21) }).success);
		refused(ReportDefinitionWrite.safeParse({ ...write, periodPreset: 'x'.repeat(31) }).success);
	});

	it('keeps who saved it and when, and edits it at its version', () => {
		const saved = {
			...ReportDefinitionWrite.parse(write),
			id: 'rpt_1',
			createdBy: 'adm_1',
			createdByName: 'Accountant',
			createdAt: '2026-11-24T10:00:00.000Z',
			updatedAt: '2026-11-24T10:00:00.000Z',
			version: 0,
		};
		expect(ReportDefinition.parse(saved)).toEqual(saved);
		accepted(ReportDefinition.safeParse({ ...saved, createdBy: null }).success);
		refused(ReportDefinition.safeParse({ ...saved, version: -1 }).success);
		expect(ReportDefinitionEdit.parse({ ...write, version: 3 }).version).toBe(3);
		refused(ReportDefinitionEdit.safeParse(write).success);
	});
});
