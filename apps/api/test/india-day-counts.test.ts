import { describe, expect, it, vi } from 'vitest';

import { recentSessionReset } from '../src/auth/session-notice';
import { PurchaseOrdersService } from '../src/purchasing/purchase-orders.service';
import { PurchaseReturnsService } from '../src/purchasing/purchase-returns.service';
import { StockReportsService } from '../src/purchasing/stock-reports.service';
import { StockService } from '../src/purchasing/stock.service';
import { CaroStockService } from '../src/reports/caro-stock';
import { DEMO_ORDERS_WINDOW } from '../src/sandbox/demo-orders-plan';
import { DemoOrdersRun } from '../src/sandbox/demo-orders-run';
import { demoOrdersProblems } from '../src/sandbox/demo-orders-tool';

import { dayChecks, dayRefusal } from './day-checks';

/**
 * Checks and counts by day use the day in India of a stored time: 18:30 UTC is midnight there, so 20:30 UTC on
 * 31 March is 02:00 on 1 April.
 */
const LATE_MARCH = '2027-03-31T18:29:59.999Z';
const EARLY_APRIL = '2027-03-31T20:30:00.000Z';
const owner = { userId: 'adm_1', permissions: ['stock.cost'] } as never;

describe('a purchase return', () => {
	const settle = (sentAt: string, date: string) => {
		const service = new PurchaseReturnsService(
			{
				findById: async () => ({
					id: 'pr_1',
					status: 'sent',
					purchaseEntryId: 'pe_1',
					sentAt,
					totalINR: 1_000,
					settledINR: 0,
					settlements: [],
				}),
			} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{
				today: () => '2027-04-10',
				// The next thing done once the date is accepted: the settlement is written down.
				guardStale: async () => {
					throw new Error('the date is accepted');
				},
			} as never,
			{} as never,
			{} as never,
			{} as never,
			undefined,
			undefined,
			dayChecks({ now: '2027-04-10T06:00:00.000Z' }),
		);
		return service.settle('pr_1', { how: 'write_off', amountINR: 100, date } as never, 'adm_1');
	};

	it('sent at 02:00 on 1 April can’t be settled on 31 March, the day before it was sent', async () => {
		await expect(settle(EARLY_APRIL, '2027-03-31')).rejects.toMatchObject(dayRefusal('settled_before_sent'));
		await expect(settle(EARLY_APRIL, '2027-04-01')).rejects.toThrow('the date is accepted');
		await expect(settle(LATE_MARCH, '2027-03-31')).rejects.toThrow('the date is accepted');
		await expect(settle(LATE_MARCH, '2027-03-30')).rejects.toMatchObject(dayRefusal('settled_before_sent'));
	});
});

describe('a purchase order copied as a new draft', () => {
	const copied = async (createdAt: string) => {
		const service = new PurchaseOrdersService(
			{
				findById: async () => ({
					id: 'po_1',
					status: 'sent',
					supplierId: 'sup_1',
					createdAt,
					expectedBy: '2027-04-08',
					deliverToLocationId: 'loc_1',
					lines: [],
				}),
			} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{ today: () => '2027-06-10' } as never,
			{} as never,
			undefined,
			undefined,
			undefined,
			undefined,
			dayChecks({ now: '2027-06-10T06:00:00.000Z' }),
		);
		const create = vi.spyOn(service, 'create').mockResolvedValue({} as never);
		await service.copy('po_1', 'adm_1');
		return create.mock.calls[0]?.[0];
	};

	it('gives the supplier the same number of days as the order had', async () => {
		// Made on 1 April at 02:00 for 8 April: seven days, so 17 June.
		expect(await copied(EARLY_APRIL)).toMatchObject({ expectedBy: '2027-06-17' });
		// Made on 31 March: eight days.
		expect(await copied(LATE_MARCH)).toMatchObject({ expectedBy: '2027-06-18' });
	});
});

const fact = {
	variantId: 'v1',
	productId: 'p1',
	sku: 'SAR-1',
	title: { en: 'Baluchari saree' },
	optionsLabel: '',
	galleryAssetId: null,
	soldBy: 'piece',
	onHand: 1,
	held: 0,
	reserved: 0,
	lowStockLevel: null,
	madeToOrder: false,
	tracked: true,
	categoryName: 'Sarees',
};
const layer = (receivedAt: string) => ({
	id: 'l1',
	variantId: 'v1',
	receivedAt,
	quantityReceived: 1,
	quantityRemaining: 1,
	unitCostINR: 310,
	sourceType: 'purchase_invoice',
});

describe('stock ages', () => {
	it('a piece is 90 days old, in the first band, 90 days after the day it was received', async () => {
		const ageing = async (receivedAt: string) => {
			const service = new StockReportsService(
				{
					list: async () => ({ items: [fact] }),
					openLayers: async () => [layer(receivedAt)],
					lastSoldOn: async () => new Map(),
				} as never,
				{} as never,
				{} as never,
				{ today: () => '2027-06-30', thumbnails: async () => new Map() } as never,
				{} as never,
				dayChecks(),
			);
			const report = await service.ageing({ page: 1, pageSize: 20 }, owner);
			return [report.rows[0]?.oldestPieceDays, report.bands.findIndex((band) => band.units > 0)];
		};
		// 1 April to 30 June is 90 days; 31 March to 30 June is 91, the next band.
		expect(await ageing(EARLY_APRIL)).toEqual([90, 0]);
		expect(await ageing(LATE_MARCH)).toEqual([91, 1]);
	});

	it('All stock says the day a piece last came in, and how many days ago', async () => {
		const row = async (receivedAt: string) => {
			const service = new StockService(
				{
					list: async () => ({ items: [fact], total: 1, counts: {}, sold: [] }),
					totals: async () => ({ pieces: 1, metresTenths: 0, low: 0, out: 0, held: 0 }),
					soldSince: async () => new Map(),
					valuationAsOf: async () => [],
					items: async () => new Map(),
					openLayers: async () => [layer(receivedAt)],
				} as never,
				{ open: async () => ({ items: [], total: 0, counts: {} }) } as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{ today: () => '2027-04-10', thumbnails: async () => new Map() } as never,
			);
			const { items } = await service.list({ page: 1, pageSize: 20 } as never, owner);
			return [items[0]?.lastReceivedOn, items[0]?.lastReceivedDays, items[0]?.oldestPieceDays];
		};
		expect(await row(EARLY_APRIL)).toEqual(['2027-04-01', 9, 9]);
		expect(await row(LATE_MARCH)).toEqual(['2027-03-31', 10, 10]);
	});
});

describe('the CARO stock verification report', () => {
	it('puts a count posted at 02:00 on 1 April in the year that starts that day', async () => {
		const counts = [
			{ id: 'march', postedAt: LATE_MARCH },
			{ id: 'april', postedAt: EARLY_APRIL },
			{ id: 'waiting', postedAt: null },
		].map((count) => ({ ...count, number: count.id, label: '', lines: [] }));
		const service = new CaroStockService(
			{ list: async () => ({ items: counts }), findById: async () => null } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
		);
		vi.spyOn(service, 'caro').mockImplementation(
			async (yearEnd: string) => ({ yearEnd, applies: true, basis: 'over', linePercent: 10 }) as never,
		);
		const inYear = async (from: string, to: string) =>
			(await service.report({ from, to, locationId: null })).counts.map((count) => count.id);
		expect(await inYear('2026-04-01', '2027-03-31')).toEqual(['march']);
		expect(await inYear('2027-04-01', '2028-03-31')).toEqual(['april']);
	});
});

describe('the sign-in page’s note after everyone was signed out', () => {
	it('names the day in India', () => {
		const now = Date.parse('2027-04-10T06:00:00.000Z');
		expect(recentSessionReset(LATE_MARCH, now)).toBe('2027-03-31');
		expect(recentSessionReset(EARLY_APRIL, now)).toBe('2027-04-01');
	});
});

describe('the sandbox’s demo orders', () => {
	it('may run from the first minute of the day after their last one', () => {
		const next = new Date(Date.parse(`${DEMO_ORDERS_WINDOW.to}T18:30:00.000Z`));
		const refused = (today: Date) =>
			demoOrdersProblems(
				{ today, orders: 1 } as never,
				{
					config: { sandbox: { enabled: true }, payments: { paypal: {} } },
					databaseName: 'saha_textile_sandbox',
				} as never,
			).some((problem) => problem.startsWith('The demo orders run to'));
		expect(refused(new Date(next.getTime() - 1))).toBe(true);
		expect(refused(next)).toBe(false);
	});

	it('stop at opening stock loaded at 02:00 on the day after the books begin', async () => {
		const setUp = (postedAt: string) =>
			new DemoOrdersRun(
				{
					signIn: async () => undefined,
					call: async (_method: string, path: string) =>
						({
							'/admin/company': { status: 200, json: { booksStartOn: '2025-04-01', updatedAt: null } },
							'/admin/opening-stock': { status: 200, json: [{ number: 'OS/1', postedAt }] },
						})[path] ?? { status: 503, json: { message: 'the opening stock is accepted' } },
				} as never,
				{ set: () => undefined },
			).setUp();
		await expect(setUp('2025-04-01T20:30:00.000Z')).rejects.toThrow('Opening stock OS/1 was posted on 2025-04-02');
		await expect(setUp('2025-04-01T18:29:59.999Z')).rejects.toThrow('the opening stock is accepted');
	});
});
