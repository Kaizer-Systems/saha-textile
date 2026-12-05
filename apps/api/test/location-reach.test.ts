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
		const guard = new LocationReachGuard(locations, ordersAt({}));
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
		const guard = new LocationReachGuard(reachOf({ all: true, ids: [] }), orders);
		expect(await guard.canActivate(context(orderRoute('ord_1')))).toBe(true);
		expect(orders.findById).not.toHaveBeenCalled();
	});

	it('lets a missing order, an unrouted order and an order of a reached store through', async () => {
		const guard = new LocationReachGuard(
			reachOf({ all: false, ids: ['loc_mad'] }),
			ordersAt({ ord_none: null, ord_unset: undefined, ord_mad: 'loc_mad' }),
		);
		for (const id of ['ord_gone', 'ord_none', 'ord_unset', 'ord_mad'])
			expect(await guard.canActivate(context(orderRoute(id)))).toBe(true);
	});

	it('answers an order of another store exactly like a missing one, on every route under it', async () => {
		const guard = new LocationReachGuard(
			reachOf({ all: false, ids: ['loc_mad'] }),
			ordersAt({ ord_bar: 'loc_bar' }),
		);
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
