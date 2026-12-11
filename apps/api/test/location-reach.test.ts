import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrdersController } from '../src/admin-orders/admin-orders.controller';
import { LocationReachGuard, listReach } from '../src/locations/location-reach.guard';

/** V-19 (owner, 2026-12-06): records and lists follow the reader's store access. */
const principal = { userId: 'adm_manager', permissions: [] } as never;
const reachOf = (scope: { all: boolean; ids: string[] }) => ({
	scope: vi.fn(async () => ({ ...scope, current: null })),
});
const ordersAt = (locations: Record<string, string | null | undefined>) => ({
	findById: vi.fn(async (id: string) =>
		id in locations ? ({ id, shipsFromLocationId: locations[id] } as never) : null,
	),
});
/** No purchases, counts or adjustments: only the orders rule finds anything. */
const none = { findById: vi.fn(async () => null) };
const guardOf = (locations: ReturnType<typeof reachOf>, orders: { findById: (id: string) => Promise<unknown> }) =>
	new LocationReachGuard(locations, orders as never, none, none, none, none, none);
const context = (request: Record<string, unknown>) =>
	({ switchToHttp: () => ({ getRequest: () => request }) }) as never;
const orderRoute = (id: string, url = '/admin/orders/:id/comments') => ({
	principal,
	routeOptions: { url },
	params: { id },
});

describe('LocationReachGuard', () => {
	it('lets through routes that are not under a record and requests without a route, id or person', async () => {
		const locations = reachOf({ all: false, ids: [] });
		const guard = guardOf(locations, ordersAt({}));
		expect(await guard.canActivate(context({ principal, routeOptions: { url: '/admin/orders' } }))).toBe(true);
		expect(await guard.canActivate(context({ principal }))).toBe(true);
		expect(await guard.canActivate(context({ principal, routeOptions: { url: '/admin/orders/:id' } }))).toBe(true);
		expect(
			await guard.canActivate(context({ routeOptions: { url: '/admin/orders/:id' }, params: { id: 'ord_1' } })),
		).toBe(true);
		expect(locations.scope).not.toHaveBeenCalled();
	});

	it('lets every store through for a reach of all, without reading the record', async () => {
		const orders = ordersAt({ ord_1: 'loc_bar' });
		const guard = guardOf(reachOf({ all: true, ids: [] }), orders);
		expect(await guard.canActivate(context(orderRoute('ord_1')))).toBe(true);
		expect(orders.findById).not.toHaveBeenCalled();
	});

	it('lets a missing order, an unrouted order and an order of a reached store through', async () => {
		const guard = guardOf(
			reachOf({ all: false, ids: ['loc_mad'] }),
			ordersAt({ ord_none: null, ord_unset: undefined, ord_mad: 'loc_mad' }),
		);
		for (const id of ['ord_gone', 'ord_none', 'ord_unset', 'ord_mad'])
			expect(await guard.canActivate(context(orderRoute(id)))).toBe(true);
	});

	it('answers an order of another store exactly like a missing one, on every route under it', async () => {
		const guard = guardOf(reachOf({ all: false, ids: ['loc_mad'] }), ordersAt({ ord_bar: 'loc_bar' }));
		for (const url of [
			'/admin/orders/:id',
			'/admin/orders/:id/invoices/:invoiceId',
			'/admin/orders/:id/ships-from',
		]) {
			const refused = await guard
				.canActivate(context(orderRoute('ord_bar', url)))
				.catch((error: unknown) => error);
			expect(refused).toBeInstanceOf(NotFoundException);
			expect((refused as NotFoundException).getResponse()).toMatchObject({
				issues: [expect.objectContaining({ code: 'order_missing' })],
			});
		}
	});
});

describe('LocationReachGuard: purchases, counts and adjustments (§1 and §3, 7 Dec 2026)', () => {
	/** One record per store for each kind; `_none` has no location, `_old` lacks the field. */
	const recordsAt = (field: string) =>
		({
			findById: vi.fn(async (id: string) => {
				if (id.endsWith('_gone')) return null;
				if (id.endsWith('_old')) return { id };
				return { id, [field]: id.endsWith('_none') ? null : id.endsWith('_bar') ? 'loc_bar' : 'loc_mad' };
			}),
		}) as never;
	const guard = new LocationReachGuard(
		reachOf({ all: false, ids: ['loc_mad'] }),
		ordersAt({}) as never,
		recordsAt('deliverToLocationId'),
		recordsAt('locationId'),
		recordsAt('locationId'),
		recordsAt('locationId'),
		recordsAt('locationId'),
	);
	const routes: Array<[url: string, prefix: string, missing: string]> = [
		['/admin/purchase-orders/:id', 'po', 'Purchase order not found'],
		['/admin/purchase-orders/:id/receive-draft', 'po', 'Purchase order not found'],
		['/admin/purchases/entries/:id', 'pe', 'Purchase entry not found'],
		['/admin/purchases/entries/:id/receipt-pdf', 'pe', 'Purchase entry not found'],
		['/admin/purchase-returns/for-entry/:entryId', 'pe', 'Purchase entry not found'],
		['/admin/purchase-returns/:id', 'pr', 'Purchase return not found'],
		['/admin/purchase-returns/:id/challan-pdf', 'pr', 'Purchase return not found'],
		['/admin/stock-counts/:id', 'sc', 'Stock count not found'],
		['/admin/stock-counts/:id/sheet-pdf', 'sc', 'Stock count not found'],
		['/admin/stock/adjustments/:id/reverse', 'adj', 'Adjustment not found'],
		['/admin/stock/approvals/:id/approve', 'adj', 'Request not found'],
	];
	const ask = (url: string, id: string) =>
		guard.canActivate(
			context({
				principal,
				routeOptions: { url },
				params: url.includes(':entryId') ? { entryId: id } : { id },
			}),
		);

	it('lets through a record at a reached location, with none, made before locations, or missing', async () => {
		for (const [url, prefix] of routes)
			for (const end of ['mad', 'none', 'old', 'gone']) expect(await ask(url, `${prefix}_${end}`)).toBe(true);
	});

	it('answers a record at another location exactly as its route answers a missing one', async () => {
		for (const [url, prefix, missing] of routes) {
			const refused = await ask(url, `${prefix}_bar`).catch((error: unknown) => error);
			expect(refused).toBeInstanceOf(NotFoundException);
			expect((refused as NotFoundException).message).toBe(missing);
		}
	});

	it('leaves the lists and the routes without a record id alone', async () => {
		for (const url of [
			'/admin/purchase-orders',
			'/admin/purchase-orders/items/search',
			'/admin/purchase-returns/returnable',
			'/admin/stock/approvals',
			'/admin/stock/adjustments/preview',
		])
			expect(await guard.canActivate(context({ principal, routeOptions: { url }, params: {} }))).toBe(true);
	});
});

describe('listReach', () => {
	it('is null for every store and the store ids otherwise', () => {
		expect(listReach({ all: true, ids: ['loc_a'] })).toBeNull();
		expect(listReach({ all: false, ids: ['loc_a'] })).toEqual(['loc_a']);
	});
});

describe('AdminOrdersController.list', () => {
	it('hands the stores in the reader’s reach to the order list', async () => {
		const list = vi.fn(async () => ({ items: [] }));
		const controller = new AdminOrdersController(
			{} as never,
			{ list } as never,
			{} as never,
			{} as never,
			{} as never,
			reachOf({ all: false, ids: ['loc_mad'] }),
		);
		await controller.list({ filter: 'all', page: 1, pageSize: 20 } as never, principal);
		expect(list).toHaveBeenCalledWith(expect.objectContaining({ filter: 'all' }), expect.any(Date), ['loc_mad']);
	});
});

describe('AdminOrdersController.cardStock (part 7, §8)', () => {
	it('reads a card’s stock in every location, for a counter’s store or an online order', async () => {
		const cardStock = vi.fn(async () => ({ productId: 'p_1' }));
		const controller = new AdminOrdersController(
			{ cardStock } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			reachOf({ all: true, ids: [] }),
		);
		await controller.cardStock('p_1', { at: 'loc_mad' }, principal);
		expect(cardStock).toHaveBeenLastCalledWith('p_1', 'loc_mad', principal);
		await controller.cardStock('p_1', {});
		expect(cardStock).toHaveBeenLastCalledWith('p_1', null, undefined);
	});
});
