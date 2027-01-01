import type { SupplierMsme } from '@saha-textile/contracts';
import { SMALL_SUPPLIER_RULES, SMALL_SUPPLIER_SET } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { WorklistService } from '../src/payroll/worklist';
import { SmallSuppliersService } from '../src/purchasing/small-suppliers.service';
import { SuppliersController } from '../src/purchasing/suppliers.controller';
import { SmallSupplierDuesController, SmallSupplierDuesService } from '../src/reports/small-supplier-dues';
import { inSteps } from './steps';

/**
 * The time the law gives to pay a micro or small supplier, on its bills, on the worklist and in the year-end report
 * (MSMED Act 2006, section 15). Counted by hand: nothing agreed in writing gives 15 days from the day the goods were
 * taken, so goods of 1 November are to be paid for by 16 November.
 */
const NOW = new Date('2026-11-20T06:00:00.000Z');
const msme = (over: Partial<SupplierMsme> = {}): SupplierMsme => ({
	udyam: 'UDYAM-WB-10-0012345',
	size: 'micro',
	activity: 'manufacturer',
	agreedDays: null,
	...over,
});
const paper = (id: string, supplierId: string, acceptedOn: string, leftINR: number, over = {}) => ({
	kind: 'purchaseEntry',
	id,
	number: `PE/${id}`,
	billNumber: `B-${id}`,
	supplierId,
	supplierName: `Supplier ${supplierId}`,
	billDate: acceptedOn,
	acceptedOn,
	dueOn: '2027-01-31',
	locationId: null,
	totalINR: 1_000,
	leftINR,
	...over,
});
const templates = { ruleSetEntries: vi.fn(async () => SMALL_SUPPLIER_RULES.entries) };

function small(papers: ReturnType<typeof paper>[], registrations: [string, SupplierMsme | null][]) {
	const dues = {
		of: vi.fn(async (id: string) => ({ papers: papers.filter((row) => row.supplierId === id), owedINR: 0 })),
		open: vi.fn(async () => ({ papers, bySupplier: new Map() })),
	};
	const suppliers = { registrations: vi.fn(async () => new Map(registrations)) };
	return {
		service: new SmallSuppliersService(suppliers as never, dues as never, templates as never),
		dues,
		suppliers,
	};
}

describe('a small supplier’s bills (SmallSuppliersService)', () => {
	const PAPERS = [
		paper('near', 'sup_a', '2026-11-10', 500),
		paper('late', 'sup_a', '2026-11-01', 47_200),
		paper('older', 'sup_a', '2026-10-01', 0.5),
		// Paid, or paid over: nothing is left, so no day is given.
		paper('paid', 'sup_a', '2026-09-01', 0),
		paper('over', 'sup_a', '2026-09-01', -20),
		paper('open', 'sup_a', '2026-11-19', 900),
	];

	it('gives each unpaid bill its last day, the first due first, and adds up what is past it', async () => {
		const { service } = small(PAPERS, [['sup_a', msme()]]);
		const read = await service.ofSupplier('sup_a', NOW);
		expect(templates.ruleSetEntries).toHaveBeenCalledWith(SMALL_SUPPLIER_SET);
		expect(read.cover).toBe('covered');
		expect(read.papers.map((row) => [row.id, row.on, row.state, row.daysLate])).toEqual([
			['older', '2026-10-16', 'late', 35],
			['late', '2026-11-16', 'late', 4],
			['near', '2026-11-25', 'near', 0],
			['open', '2026-12-04', 'open', 0],
		]);
		expect(read.lateINR).toBe(47_200.5);
		expect(read.papers[1]).toEqual({
			kind: 'purchaseEntry',
			id: 'late',
			number: 'PE/late',
			billNumber: 'B-late',
			leftINR: 47_200,
			on: '2026-11-16',
			acceptedOn: '2026-11-01',
			days: 15,
			basis: 'none_agreed',
			state: 'late',
			daysLate: 4,
		});
	});

	it('says why no day is given: nobody asked, not registered, a medium enterprise or a trader', async () => {
		const cover = async (registrations: [string, SupplierMsme | null][]) => {
			const { cover: why, papers, lateINR } = await small(PAPERS, registrations).service.ofSupplier('sup_a', NOW);
			return [why, papers.length, lateINR];
		};
		expect(await cover([])).toEqual(['not_asked', 0, 0]);
		expect(await cover([['sup_a', null]])).toEqual(['not_registered', 0, 0]);
		expect(await cover([['sup_a', msme({ size: 'medium' })]])).toEqual(['size', 0, 0]);
		expect(await cover([['sup_a', msme({ activity: 'trader' })]])).toEqual(['activity', 0, 0]);
	});

	it('gives the worklist only what is near or past its day, at the locations asked for, so many at most', async () => {
		const { service, dues, suppliers } = small(
			[...PAPERS, paper('b1', 'sup_b', '2026-10-20', 100), paper('c1', 'sup_c', '2026-10-01', 100)],
			[
				['sup_a', msme()],
				['sup_b', msme({ size: 'small', agreedDays: 30 })],
			],
		);
		const rows = await service.toPaySoon(['loc_1'], 3, NOW);
		expect(dues.open).toHaveBeenCalledWith(['loc_1']);
		expect(suppliers.registrations).toHaveBeenCalledWith(['sup_a', 'sup_b', 'sup_c']);
		expect(rows.map((row) => [row.id, row.on, row.supplierName])).toEqual([
			['older', '2026-10-16', 'Supplier sup_a'],
			['late', '2026-11-16', 'Supplier sup_a'],
			// 20 October and 30 days: 19 November.
			['b1', '2026-11-19', 'Supplier sup_b'],
		]);
	});

	it('reads today without being told the day, and answers through the suppliers route', async () => {
		const { service } = small([paper('late', 'sup_a', '2020-01-01', 5)], [['sup_a', msme()]]);
		expect((await service.toPaySoon(null, 5)).map((row) => row.state)).toEqual(['late']);
		const read = await new SuppliersController({} as never, service).payByLaw('sup_a');
		expect([read.cover, read.lateINR]).toEqual(['covered', 5]);
	});
});

describe('on the worklist', () => {
	const BILLS = [
		{ kind: 'purchaseEntry', id: 'pe_1', number: 'PE/1', billNumber: 'NW-12', on: '2026-11-16', daysLate: 4 },
		{ kind: 'expenseBill', id: 'eb_1', number: 'EB/1', billNumber: 'C-4', on: '2026-11-22', daysLate: 0 },
		{ kind: 'selfInvoice', id: 'si_1', number: 'SI/1', billNumber: '', on: '2026-11-23', daysLate: 0 },
		{ kind: 'openingBill', id: 'open_1', number: null, billNumber: '', on: '2026-11-24', daysLate: 0 },
	].map((bill) => ({
		...bill,
		supplierId: 'sup_a',
		supplierName: 'Nadia Weavers',
		leftINR: 47_200,
		acceptedOn: '2026-11-01',
	}));
	const build = (toPaySoon: unknown, scope: unknown = null) =>
		new WorklistService(
			{} as never,
			{} as never,
			{ list: async () => [] } as never,
			{} as never,
			{} as never,
			{ list: async () => ({ items: [] }) } as never,
			{} as never,
			inSteps,
			...(Array.from({ length: 11 }, () => null) as never[] as []),
			scope as never,
			null,
			null,
			null,
			toPaySoon ? ({ toPaySoon } as never) : null,
		);
	const payer = { userId: 'adm_1', permissions: ['purchase.payment'] } as never;

	it('says each bill to pay, opened at the bill, for whoever may pay a supplier', async () => {
		const toPaySoon = vi.fn(async () => BILLS);
		const rows = await build(toPaySoon).rows(payer, NOW);
		expect(toPaySoon).toHaveBeenCalledWith(null, 50, NOW);
		expect(rows[0]).toEqual({
			id: 'pay_by_law:purchaseEntry:pe_1',
			kind: 'pay_by_law',
			needs: 'fix',
			area: 'purchases',
			params: { name: 'Nadia Weavers', number: 'NW-12', amount: 47_200, day: '2026-11-16', late: 4 },
			askedBy: null,
			since: '2026-11-01',
			open: { path: ['/purchase-entries', 'pe_1'], query: {} },
			answerable: false,
		});
		expect(rows.slice(1).map((row) => [row.params['number'], row.open.path])).toEqual([
			['C-4', ['/expense-bills', 'eb_1']],
			['SI/1', ['/accounts/self-invoices', 'si_1']],
			// A bill from before the books started is on its supplier's page.
			['', ['/suppliers', 'sup_a']],
		]);
		const reader = { userId: 'adm_2', permissions: ['purchase.index'] } as never;
		expect(await build(toPaySoon).rows(reader, NOW)).toEqual([]);
		expect(toPaySoon).toHaveBeenCalledTimes(1);
	});

	it('keeps to the locations the person works at, and leaves only these rows out when they can’t be read', async () => {
		const toPaySoon = vi.fn(async () => BILLS);
		const reach = { scope: vi.fn(async () => ({ all: false, ids: ['loc_1'] })) };
		await build(toPaySoon, reach).rows(payer, NOW);
		expect(reach.scope).toHaveBeenCalledWith(payer);
		expect(toPaySoon).toHaveBeenCalledWith(['loc_1'], 50, NOW);
		expect(await build(vi.fn(async () => Promise.reject(new Error('unreadable')))).rows(payer, NOW)).toEqual([]);
		expect(await build(null).rows(payer, NOW)).toEqual([]);
	});
});

describe('unpaid to small suppliers when the year ended (SmallSupplierDuesService)', () => {
	/** A row of what a supplier was owed, as the creditors' ageing works it out. */
	const row = (id: string, acceptedOn: string, inr: number) => ({
		dueOn: acceptedOn,
		amountPaise: inr * 100,
		paper: { kind: 'purchaseEntry', id, number: `PE/${id}`, billNumber: id, acceptedOn, totalINR: 1_000 },
	});
	const OWED = [
		{
			partyId: 'sup_a',
			name: 'Nadia Weavers',
			rows: [
				// 16 March is its last day: past it on 31 March.
				row('feb', '2027-03-01', 700),
				// 31 March is its last day: over when the year is over, so past it too.
				row('mid', '2027-03-16', 1_000),
				// 4 April is its last day: still within it.
				row('end', '2027-03-20', 300),
				// A set-off kept only on the account settles the oldest first: 200 off the first bill.
				{ dueOn: '2027-03-25', amountPaise: -20_000 },
			],
		},
		{ partyId: 'sup_b', name: 'Bose Traders', rows: [row('b', '2027-01-01', 50)] },
		{ partyId: 'sup_c', name: 'Never Asked', rows: [row('c', '2027-01-01', 80), row('c2', '2027-01-02', 20)] },
		{ partyId: 'sup_d', name: 'Paid Up', rows: [row('d', '2027-01-01', 0)] },
		{ partyId: 'sup_e', name: 'Not Registered', rows: [row('e', '2027-01-01', 5)] },
		// Owed by the account alone (a reversed set-off): no bill to give a day to.
		{ partyId: 'sup_f', name: 'Account Only', rows: [{ dueOn: '2027-01-01', amountPaise: 900 }] },
	];
	const build = (startMonth: number | null = 4) => {
		const books = { suppliersAsAt: vi.fn(async () => OWED) };
		const registrations = new Map<string, SupplierMsme | null>([
			['sup_a', msme()],
			['sup_b', msme({ activity: 'trader' })],
			['sup_e', null],
			['sup_f', msme()],
		]);
		const service = new SmallSupplierDuesService(
			books as never,
			{ getProfile: async () => (startMonth ? { financialYearStartMonth: startMonth } : null) } as never,
			{ registrations: vi.fn(async () => registrations) } as never,
			templates as never,
		);
		return { service, books };
	};

	it('lists each bill with its last day, what is past it apart from what is within it, and who was never asked', async () => {
		const { service, books } = build();
		const report = await service.report({ year: '2026-27' }, new Date('2027-05-10T06:00:00.000Z'));
		expect(books.suppliersAsAt).toHaveBeenCalledWith('2027-03-31');
		expect(report).toMatchObject({ year: '2026-27', asAt: '2027-03-31' });
		expect(report.rows.map((r) => [r.id, r.on, r.leftINR, r.late, r.daysLate])).toEqual([
			['feb', '2027-03-16', 500, true, 15],
			['mid', '2027-03-31', 1_000, true, 0],
			['end', '2027-04-04', 300, false, 0],
		]);
		expect(report.rows[0]).toMatchObject({ supplierId: 'sup_a', supplierName: 'Nadia Weavers', totalINR: 1_000 });
		expect(report.totals).toEqual({ lateINR: 1_500, withinINR: 300 });
		expect(report.incomeTax?.code).toBe('37(2)(g)');
		expect(report.notAsked).toEqual([{ supplierId: 'sup_c', supplierName: 'Never Asked', leftINR: 100 }]);
	});

	it('names the 1961 Act’s section for a year that ended under it, and none for one before the rule', async () => {
		const { service } = build(null);
		const later = new Date('2027-05-10T06:00:00.000Z');
		expect((await service.report({ year: '2025-26' }, later)).incomeTax?.code).toBe('43B(h)');
		expect((await service.report({ year: '2022-23' }, later)).incomeTax).toBeNull();
	});

	it('reads a year still running as it stands today: a bill on its last day is not late yet', async () => {
		const { service, books } = build();
		const report = await service.report({ year: '2026-27' }, new Date('2027-03-16T06:00:00.000Z'));
		expect(books.suppliersAsAt).toHaveBeenCalledWith('2027-03-16');
		expect(report.rows.find((r) => r.id === 'feb')).toMatchObject({ on: '2027-03-16', late: false, daysLate: 0 });
	});

	it('answers through its route, for today', async () => {
		const { service } = build();
		expect((await new SmallSupplierDuesController(service).report({ year: '2026-27' })).year).toBe('2026-27');
	});
});
