import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WorklistService } from '../src/payroll/worklist';
import { inSteps } from './steps';

/**
 * The worklist's rows that nobody asked for, worked out at each read: items short at a location (A-13), planned
 * reversals the books have not taken (IB-3), paper invoice books with a leaf missing, and live products that could not be
 * invoiced or measured. Each shows only
 * to those who may put it right, and one that can't be read leaves out its own rows alone.
 */

const NOW = new Date('2026-12-23T06:00:00.000Z');

const SHORT = [
	{
		variantId: 'var_red',
		locationId: 'loc_shop',
		title: 'Red silk saree',
		sku: 'RS-1',
		short: 2,
		soldBy: 'piece',
		since: '2026-12-22T05:00:00.000Z',
	},
	{
		variantId: 'var_lace',
		locationId: 'loc_closed',
		title: 'Cotton lace',
		sku: 'CL-1',
		short: 15,
		soldBy: 'metre',
		since: '2026-12-21T05:00:00.000Z',
	},
];
const UNRATED = [
	{
		product: { id: 'prd_1', title: { en: 'Red silk saree' }, lifecycle: { liveAt: '2026-12-20T05:00:00.000Z' } },
		hsn: '50079090',
		skus: ['RS-1', 'RS-2', 'RS-3', 'RS-4'],
		onVariant: true,
	},
	{
		product: { id: 'prd_2', title: { en: 'Plain blouse' }, lifecycle: { liveAt: null } },
		hsn: '62114290',
		skus: ['PB-1'],
		onVariant: false,
	},
];
const NO_TEMPLATE = [
	{
		id: 'prd_3',
		sku: 'BL-1',
		title: { en: 'Stitched blouse' },
		addonTemplateCode: 'blouse_old',
		lifecycle: { liveAt: '2026-12-19T05:00:00.000Z' },
	},
	{ id: 'prd_4', sku: 'BL-2', title: { en: 'Lined blouse' }, addonTemplateCode: null, lifecycle: { liveAt: null } },
];

interface Parts {
	cashMoves?: unknown;
	stockAt?: unknown;
	reach?: unknown;
	ledger?: unknown;
	hsnRates?: unknown;
	products?: unknown;
	paperBooks?: unknown;
	photoWork?: unknown;
	contactNotices?: unknown;
}

const build = (parts: Parts) =>
	new WorklistService(
		{ myRequests: vi.fn(async () => []), myPenaltyRequests: vi.fn(async () => []) } as never,
		{} as never,
		{ list: async () => [] } as never,
		{ list: async () => [{ id: 'loc_shop', name: 'Gariahat shop' }] } as never,
		{} as never,
		{ list: async () => ({ items: [] }) } as never,
		{} as never,
		inSteps,
		null,
		null,
		null,
		(parts.cashMoves ?? null) as never,
		null,
		null,
		null,
		null,
		null,
		null,
		(parts.stockAt ?? null) as never,
		(parts.reach ?? null) as never,
		(parts.ledger ?? null) as never,
		(parts.hsnRates ?? null) as never,
		(parts.products ?? null) as never,
		null,
		(parts.paperBooks ?? null) as never,
		(parts.photoWork ?? null) as never,
		(parts.contactNotices ?? null) as never,
	);

const may = (...permissions: string[]) => ({ userId: 'adm_1', permissions }) as never;
const unreadable = () => vi.fn(async () => Promise.reject(new Error('connection lost')));
const works = { scope: vi.fn(async () => ({ all: false, ids: ['loc_shop', 'loc_closed'] })) };

afterEach(() => vi.restoreAllMocks());

describe('items short at a location (A-13)', () => {
	it('names the item, its location and how many are short, at the locations the person works at', async () => {
		const belowZero = vi.fn(async () => SHORT);
		const rows = await build({ stockAt: { belowZero }, reach: works }).rows(may('stock.adjust'), NOW);
		expect(belowZero).toHaveBeenCalledWith(['loc_shop', 'loc_closed'], 50);
		expect(rows[0]).toEqual({
			id: 'stock_below_zero:var_red:loc_shop',
			kind: 'stock_below_zero',
			needs: 'check',
			area: 'stock',
			params: { title: 'Red silk saree', sku: 'RS-1', location: 'Gariahat shop', short: 2, soldBy: 'piece' },
			askedBy: null,
			since: '2026-12-22T05:00:00.000Z',
			open: { path: ['/stock/items', 'var_red'], query: {} },
			answerable: false,
		});
		// A location that is no longer on the list has no name to show.
		expect(rows[1]).toMatchObject({ id: 'stock_below_zero:var_lace:loc_closed', params: { location: '' } });
		expect(rows).toHaveLength(2);
	});

	it('asks for every location when the person works at all of them', async () => {
		const belowZero = vi.fn(async () => []);
		const reach = { scope: vi.fn(async () => ({ all: true, ids: [] })) };
		expect(await build({ stockAt: { belowZero }, reach }).rows(may('stock.adjust'), NOW)).toEqual([]);
		expect(belowZero).toHaveBeenCalledWith(null, 50);
	});

	it('shows none to someone who may not change stock, and none where the stock is not part of this composition', async () => {
		const belowZero = vi.fn(async () => SHORT);
		expect(await build({ stockAt: { belowZero }, reach: works }).rows(may('stock.index'), NOW)).toEqual([]);
		expect(belowZero).not.toHaveBeenCalled();
		expect(await build({ stockAt: { belowZero } }).rows(may('stock.adjust'), NOW)).toEqual([]);
		expect(await build({ reach: works }).rows(may('stock.adjust'), NOW)).toEqual([]);
		expect(belowZero).not.toHaveBeenCalled();
	});
});

describe('planned reversals the books have not taken (IB-3)', () => {
	it('opens each voucher with its day and why, for those who post to the books', async () => {
		const reversalsWaiting = vi.fn(async () => [
			{ id: 'vch_1', number: 'JV/26-27/000004', day: '2026-12-01', why: 'no_open_month' },
		]);
		const accountant = may('accounts.post');
		const service = build({ ledger: { reversalsWaiting } });
		expect(await service.rows(accountant, NOW)).toEqual([
			{
				id: 'reversal_waiting:vch_1',
				kind: 'reversal_waiting',
				needs: 'fix',
				area: 'accounts',
				params: { number: 'JV/26-27/000004', day: '2026-12-01', why: 'no_open_month' },
				askedBy: null,
				since: '2026-12-01',
				open: { path: ['/accounts/vouchers', 'vch_1'], query: {} },
				answerable: false,
			},
		]);
		expect(reversalsWaiting).toHaveBeenCalledWith(accountant, '2026-12-23');
		expect(await service.rows(may('accounts.index'), NOW)).toEqual([]);
		expect(reversalsWaiting).toHaveBeenCalledTimes(1);
	});
});

describe('paper invoice books with a leaf missing', () => {
	it('opens each book on its missing leaves, for those who post to the books', async () => {
		const missing = vi.fn(async () => [
			{
				id: 'pb_hb',
				shop: 'Hatibagan store',
				firstNumber: 'HB/0001',
				lastNumber: 'HB/0100',
				count: 3,
				first: 'HB/0042',
				since: '2026-12-14T06:00:00.000Z',
			},
		]);
		const accountant = may('accounts.post');
		const service = build({ paperBooks: { missing } });
		expect(await service.rows(accountant, NOW)).toEqual([
			{
				id: 'paper_leaf_missing:pb_hb',
				kind: 'paper_leaf_missing',
				needs: 'fix',
				area: 'accounts',
				params: {
					first: 'HB/0001',
					last: 'HB/0100',
					shop: 'Hatibagan store',
					count: 3,
					number: 'HB/0042',
				},
				askedBy: null,
				since: '2026-12-14T06:00:00.000Z',
				open: { path: ['/setting/document-numbering/paper-book', 'pb_hb'], query: { tab: 'missing' } },
				answerable: false,
			},
		]);
		expect(missing).toHaveBeenCalledWith(accountant);
		expect(await service.rows(may('accounts.index'), NOW)).toEqual([]);
		expect(missing).toHaveBeenCalledTimes(1);
	});
});

describe('live products that could not be invoiced or measured', () => {
	it('opens a product with no GST rate at its code: on the variants, or on its Setup tab', async () => {
		const liveWithoutRate = vi.fn(async () => UNRATED);
		const service = build({ hsnRates: { liveWithoutRate } });
		const rows = await service.rows(may('product.edit'), NOW);
		expect(liveWithoutRate).toHaveBeenCalledWith(50, NOW);
		expect(rows.map(({ id, params, since, open }) => ({ id, params, since, open }))).toEqual([
			{
				id: 'hsn_no_rate:prd_2',
				params: { title: 'Plain blouse', sku: 'PB-1', hsn: '62114290' },
				// It went live before that day was kept, so it counts from now.
				since: '2026-12-23T06:00:00.000Z',
				open: { path: ['/product/edit', 'prd_2'], query: { tab: 'setup' } },
			},
			{
				id: 'hsn_no_rate:prd_1',
				params: { title: 'Red silk saree', sku: 'RS-1, RS-2, RS-3 +1', hsn: '50079090' },
				since: '2026-12-20T05:00:00.000Z',
				open: { path: ['/product/edit', 'prd_1'], query: { tab: 'inventory' } },
			},
		]);
		expect(rows[0]).toMatchObject({ kind: 'hsn_no_rate', needs: 'fix', area: 'accounts', answerable: false });
		expect(await service.rows(may('product.index'), NOW)).toEqual([]);
	});

	it('opens a product whose measurement template is gone at the field that chooses another', async () => {
		const listLiveWithoutAddonTemplate = vi.fn(async () => NO_TEMPLATE);
		const service = build({ products: { listLiveWithoutAddonTemplate } });
		const rows = await service.rows(may('product.edit'), NOW);
		expect(listLiveWithoutAddonTemplate).toHaveBeenCalledWith(50);
		expect(rows.map(({ id, params, since }) => ({ id, params, since }))).toEqual([
			{
				id: 'addon_template_gone:prd_4',
				params: { title: 'Lined blouse', sku: 'BL-2', template: '' },
				since: '2026-12-23T06:00:00.000Z',
			},
			{
				id: 'addon_template_gone:prd_3',
				params: { title: 'Stitched blouse', sku: 'BL-1', template: 'blouse_old' },
				since: '2026-12-19T05:00:00.000Z',
			},
		]);
		expect(rows[1]).toMatchObject({
			kind: 'addon_template_gone',
			needs: 'fix',
			area: 'content',
			open: { path: ['/product/edit', 'prd_3'], query: { tab: 'inventory' } },
			answerable: false,
		});
		expect(await service.rows(may('product.index'), NOW)).toEqual([]);
	});
});

describe('work on photos that is tried again every day', () => {
	it('is shown to those who may change media', async () => {
		const stuck = {
			id: 'photo_work_stuck:files',
			kind: 'photo_work_stuck',
			askedBy: null,
			since: NOW.toISOString(),
		};
		const service = build({ photoWork: { worklistRows: vi.fn(async () => [stuck]) } });
		expect(await service.rows(may('attachment.edit'), NOW)).toEqual([stuck]);
		expect(await service.rows(may('attachment.index'), NOW)).toEqual([]);
	});
});

describe('customers nobody told of a changed email or phone', () => {
	it('are shown to those who may change a customer', async () => {
		const row = {
			id: 'customer_not_warned:x',
			kind: 'customer_not_warned',
			askedBy: null,
			since: NOW.toISOString(),
		};
		const service = build({ contactNotices: { worklistRows: vi.fn(async () => [row]) } });
		expect(await service.rows(may('customer.update'), NOW)).toEqual([row]);
		expect(await service.rows(may('customer.index'), NOW)).toEqual([]);
	});
});

describe('a part that can’t be read', () => {
	it('leaves out its own rows with a line in the log, and never the rest or the bell’s count', async () => {
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const service = build({
			cashMoves: { rows: vi.fn(async () => []), bankRows: unreadable() },
			stockAt: { belowZero: unreadable() },
			reach: works,
			ledger: { reversalsWaiting: unreadable() },
			paperBooks: { missing: unreadable() },
			hsnRates: { liveWithoutRate: vi.fn(async () => UNRATED) },
			products: { listLiveWithoutAddonTemplate: unreadable() },
			photoWork: { worklistRows: unreadable() },
			contactNotices: { worklistRows: unreadable() },
		});
		const person = may('stock.adjust', 'accounts.post', 'product.edit', 'attachment.edit', 'customer.update');
		expect((await service.rows(person, NOW)).map((row) => row.id)).toEqual([
			'hsn_no_rate:prd_2',
			'hsn_no_rate:prd_1',
		]);
		expect(warn.mock.calls).toEqual([
			['Stock rows left out of the worklist: Error: connection lost'],
			['Bank rows left out of the worklist: Error: connection lost'],
			['Reversal rows left out of the worklist: Error: connection lost'],
			['Paper book rows left out of the worklist: Error: connection lost'],
			['Measurement template rows left out of the worklist: Error: connection lost'],
			['Photo work left out of the worklist: Error: connection lost'],
			['Customer rows left out of the worklist: Error: connection lost'],
		]);
		await expect(service.count(person)).resolves.toEqual({ count: 2 });
	});

	it('does the same for the products with no GST rate', async () => {
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const service = build({
			hsnRates: { liveWithoutRate: unreadable() },
			products: { listLiveWithoutAddonTemplate: vi.fn(async () => NO_TEMPLATE) },
		});
		expect((await service.rows(may('product.edit'), NOW)).map((row) => row.kind)).toEqual([
			'addon_template_gone',
			'addon_template_gone',
		]);
		expect(warn).toHaveBeenCalledExactlyOnceWith('Product rows left out of the worklist: Error: connection lost');
	});
});
