import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EVERY_PLACE, type PlaceReach } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrdersController } from '../src/admin-orders/admin-orders.controller';
import {
	actList,
	listReach,
	LocationReachGuard,
	seeList,
	seeListOr,
	seesPlace,
} from '../src/locations/location-reach.guard';
import type { PlaceMark } from '../src/locations/place.decorator';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * The place guard (V-19, owner 2026-12-06; Users and Roles round 3 as decided 2026-12-23): a route's marks, the
 * record's own locations and the person's Works here / Can only look marks decide; nothing else does.
 */

const MAD = 'loc_mad';
const BAR = 'loc_bar';
const HPK = 'loc_hpk';
/** Works at Madhyamgram, may only look at Barasat, has no access to Hindustan Park. */
const manager: PlaceReach = { see: { every: false, ids: [MAD, BAR] }, act: { every: false, ids: [MAD] } };
const nowhere: PlaceReach = { see: { every: false, ids: [] }, act: { every: false, ids: [] } };
const auditor: PlaceReach = { see: EVERY_PLACE, act: { every: false, ids: [] } };

const principalOf = (patch: Record<string, unknown> = {}) =>
	({ userId: 'adm_manager', audience: 'admin', permissions: [], ...patch }) as never;

/** Records by id: the locations each belongs to; an id not listed does not exist. */
const guardOf = (
	marks: PlaceMark[] | undefined,
	reach: PlaceReach,
	records: Record<string, (string | null)[]> = {},
	activeIds: string[] = [MAD, BAR, HPK],
) => {
	const locate = vi.fn(async (id: string) => records[id]);
	const access = { reach: vi.fn(async () => ({ reach, places: null, activeIds })) };
	const guard = new LocationReachGuard(
		{ getAllAndOverride: () => marks } as never,
		access as never,
		{
			of: () => ({ locate, missing: () => ({ message: 'order_missing', issues: [{ code: 'order_missing' }] }) }),
		} as never,
	);
	return { guard, locate, access };
};
const context = (request: Record<string, unknown>) =>
	({ switchToHttp: () => ({ getRequest: () => request }), getHandler: () => null, getClass: () => null }) as never;
const ask = (guard: LocationReachGuard, request: Record<string, unknown>) =>
	guard.canActivate(context({ principal: principalOf(), ...request })).catch((error: unknown) => error);
const record = (need: 'see' | 'act' | 'actEvery'): PlaceMark[] => [
	{ how: 'record', kind: 'order', need, param: 'id', from: 'params' },
];
const codeOf = (refusal: unknown) =>
	((refusal as ForbiddenException).getResponse() as { issues: { code: string }[] }).issues[0]?.code;

describe('LocationReachGuard: who it is for', () => {
	it('lets through a route with no mark, a request with no person, and a shopper', async () => {
		const { guard, access } = guardOf(undefined, manager);
		expect(await ask(guard, {})).toBe(true);
		const marked = guardOf(record('see'), manager);
		expect(await marked.guard.canActivate(context({ params: { id: 'ord_1' } }))).toBe(true);
		expect(
			await marked.guard.canActivate(
				context({ principal: principalOf({ audience: 'storefront' }), params: { id: 'ord_1' } }),
			),
		).toBe(true);
		expect(access.reach).not.toHaveBeenCalled();
		expect(marked.access.reach).not.toHaveBeenCalled();
	});

	it('reads nothing for an Administrator, or for a route that is not bound to a location', async () => {
		const admin = guardOf(record('actEvery'), nowhere, { ord_1: [BAR] });
		const principal = principalOf({ administrator: true });
		expect(await admin.guard.canActivate(context({ principal, params: { id: 'ord_1' } }))).toBe(true);
		expect(admin.access.reach).not.toHaveBeenCalled();
		expect(admin.locate).not.toHaveBeenCalled();
		const free = guardOf([{ how: 'free', reason: 'products are the same at every location' }], nowhere);
		expect(await ask(free.guard, {})).toBe(true);
		expect(free.access.reach).not.toHaveBeenCalled();
	});

	it('leaves the reach on the principal for the handler and the services', async () => {
		const { guard } = guardOf([{ how: 'reach', need: 'see' }], manager);
		const principal = principalOf();
		await guard.canActivate(context({ principal }));
		expect((principal as { reach?: PlaceReach }).reach).toEqual(manager);
	});
});

describe('LocationReachGuard: a record under an id', () => {
	const records = { ord_mad: [MAD], ord_bar: [BAR], ord_hpk: [HPK], ord_split: [HPK, MAD], ord_none: [] };

	it('opens a record at a Works here or Can only look location, a split order at any one of its locations, and one not placed yet', async () => {
		const { guard } = guardOf(record('see'), manager, records);
		for (const id of ['ord_mad', 'ord_bar', 'ord_split', 'ord_none'])
			expect(await ask(guard, { params: { id } })).toBe(true);
	});

	it('answers a record of a location with no access exactly as one that does not exist', async () => {
		for (const need of ['see', 'act', 'actEvery'] as const) {
			const { guard } = guardOf(record(need), manager, records);
			const outside = await ask(guard, { params: { id: 'ord_hpk' } });
			const gone = await ask(guard, { params: { id: 'ord_gone' } });
			expect(outside).toBeInstanceOf(NotFoundException);
			expect(gone).toBeInstanceOf(NotFoundException);
			expect((outside as NotFoundException).getResponse()).toEqual((gone as NotFoundException).getResponse());
		}
	});

	it('refuses a change in a Can only look location in words, with the one place reason', async () => {
		const { guard } = guardOf(record('act'), manager, records);
		expect(await ask(guard, { params: { id: 'ord_mad' } })).toBe(true);
		const refused = await ask(guard, { params: { id: 'ord_bar' } });
		expect(refused).toBeInstanceOf(ForbiddenException);
		expect(codeOf(refused)).toBe('location_out_of_scope');
	});

	it('lets one location change the record a split order shares, and asks for every location to change all of it', async () => {
		expect(await ask(guardOf(record('act'), manager, records).guard, { params: { id: 'ord_split' } })).toBe(true);
		const refused = await ask(guardOf(record('actEvery'), manager, records).guard, { params: { id: 'ord_split' } });
		expect(refused).toBeInstanceOf(ForbiddenException);
		expect(await ask(guardOf(record('actEvery'), manager, records).guard, { params: { id: 'ord_mad' } })).toBe(
			true,
		);
	});

	it('lets a record with no location yet be changed only by someone who works somewhere', async () => {
		expect(await ask(guardOf(record('act'), manager, records).guard, { params: { id: 'ord_none' } })).toBe(true);
		expect(
			await ask(guardOf(record('act'), auditor, records).guard, { params: { id: 'ord_none' } }),
		).toBeInstanceOf(ForbiddenException);
		expect(
			await ask(guardOf(record('see'), nowhere, records).guard, { params: { id: 'ord_none' } }),
		).toBeInstanceOf(NotFoundException);
	});

	it('reads the id from the query or the body when the mark says so, and passes a request that names none', async () => {
		const marks: PlaceMark[] = [
			{ how: 'record', kind: 'purchaseEntry', need: 'act', param: 'entryId', from: 'body' },
		];
		const { guard, locate } = guardOf(marks, manager, records);
		expect(await ask(guard, { body: {} })).toBe(true);
		expect(locate).not.toHaveBeenCalled();
		expect(await ask(guard, { body: { entryId: 'ord_bar' } })).toBeInstanceOf(ForbiddenException);
		expect(await ask(guard, { body: { entryId: 'ord_mad' } })).toBe(true);
	});
});

describe('LocationReachGuard: a location the request names', () => {
	const named = (need: 'see' | 'act', required: boolean): PlaceMark[] => [
		{ how: 'named', need, from: 'body', field: 'locationId', required },
	];

	it('refuses a new record with no location, and one at a location the person does not work at', async () => {
		const { guard } = guardOf(named('act', true), manager);
		const none = await ask(guard, { body: {} });
		expect(none).toBeInstanceOf(BadRequestException);
		expect(codeOf(none)).toBe('location_needed');
		expect(await ask(guard, { body: { locationId: null } })).toBeInstanceOf(BadRequestException);
		for (const locationId of [BAR, HPK]) {
			const refused = await ask(guard, { body: { locationId } });
			expect(refused).toBeInstanceOf(ForbiddenException);
			expect(codeOf(refused)).toBe('location_out_of_scope');
		}
		expect(await ask(guard, { body: { locationId: MAD } })).toBe(true);
	});

	it('checks every id of a list, and lets an optional location be left out', async () => {
		const { guard } = guardOf(named('see', false), manager);
		expect(await ask(guard, { body: {} })).toBe(true);
		expect(await ask(guard, { body: { locationId: [MAD, BAR] } })).toBe(true);
		expect(await ask(guard, { body: { locationId: [MAD, HPK] } })).toBeInstanceOf(ForbiddenException);
	});
});

describe('LocationReachGuard: whole-company figures and lists', () => {
	it('opens a whole-company figure only for someone whose reach is every location', async () => {
		const see: PlaceMark[] = [{ how: 'every', need: 'see' }];
		const act: PlaceMark[] = [{ how: 'every', need: 'act' }];
		expect(await ask(guardOf(see, auditor).guard, {})).toBe(true);
		const refused = await ask(guardOf(see, manager).guard, {});
		expect(refused).toBeInstanceOf(ForbiddenException);
		expect(codeOf(refused)).toBe('location_out_of_scope');
		expect(await ask(guardOf(act, auditor).guard, {})).toBeInstanceOf(ForbiddenException);
		expect(await ask(guardOf(act, { see: EVERY_PLACE, act: EVERY_PLACE }).guard, {})).toBe(true);
		// Having each location the company has open is every location, said or not (a business with one location).
		expect(await ask(guardOf(see, manager, {}, [MAD, BAR]).guard, {})).toBe(true);
		expect(await ask(guardOf(act, manager, {}, [MAD]).guard, {})).toBe(true);
		expect(await ask(guardOf(act, manager, {}, [MAD, BAR]).guard, {})).toBeInstanceOf(ForbiddenException);
	});

	it('lets a list through for anyone, and a step limited to the reach only for someone who works somewhere', async () => {
		expect(await ask(guardOf([{ how: 'reach', need: 'see' }], nowhere).guard, {})).toBe(true);
		expect(await ask(guardOf([{ how: 'reach', need: 'act' }], manager).guard, {})).toBe(true);
		expect(await ask(guardOf([{ how: 'reach', need: 'act' }], auditor).guard, {})).toBeInstanceOf(
			ForbiddenException,
		);
	});
});

describe('the lists a reach gives', () => {
	it('listReach is null for every store and the store ids otherwise', () => {
		expect(listReach({ all: true, ids: ['loc_a'] })).toBeNull();
		expect(listReach({ all: false, ids: ['loc_a'] })).toEqual(['loc_a']);
	});

	it('seeList and actList read the reach on the principal; with none they are nothing, never everything', () => {
		expect(seeList({ reach: manager })).toEqual([MAD, BAR]);
		expect(actList({ reach: manager })).toEqual([MAD]);
		expect(seeList({ reach: auditor })).toBeNull();
		expect(seeList({})).toEqual([]);
		expect(seeList(undefined)).toEqual([]);
		expect(actList(undefined)).toEqual([]);
		expect(seeListOr({ reach: manager }, ['loc_x'])).toEqual([MAD, BAR]);
		expect(seeListOr(undefined, ['loc_x'])).toEqual(['loc_x']);
		expect(seesPlace({ reach: manager }, BAR)).toBe(true);
		expect(seesPlace({ reach: manager }, HPK)).toBe(false);
		expect(seesPlace(undefined, MAD)).toBe(false);
	});
});

describe('AdminOrdersController.list', () => {
	it('hands the locations the reader may see to the order list', async () => {
		const list = vi.fn(async () => ({ items: [] }));
		const controller = new AdminOrdersController(
			{} as never,
			{ list } as never,
			{} as never,
			{} as never,
			{} as never,
			{ sendNow: vi.fn(), sendInvoice: vi.fn() },
		);
		await controller.list({ filter: 'all', page: 1, pageSize: 20 } as never, principalOf({ reach: manager }));
		expect(list).toHaveBeenCalledWith(expect.objectContaining({ filter: 'all' }), expect.any(Date), [MAD, BAR]);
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
			{ sendNow: vi.fn(), sendInvoice: vi.fn() },
		);
		const principal = principalOf();
		await controller.cardStock('p_1', { at: 'loc_mad' }, principal);
		expect(cardStock).toHaveBeenLastCalledWith('p_1', 'loc_mad', principal);
		await controller.cardStock('p_1', {});
		expect(cardStock).toHaveBeenLastCalledWith('p_1', null, undefined);
	});
});
