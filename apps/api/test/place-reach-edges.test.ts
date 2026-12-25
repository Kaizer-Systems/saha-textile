import { ForbiddenException } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { EVERY_PLACE, type PlaceReach } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { LocationReachGuard, mustWorkAt, seenRows } from '../src/locations/location-reach.guard';
import { type PlaceMark, Reach } from '../src/locations/place.decorator';

/** What services and handlers ask of the reach the place guard left on a person (Users and Roles round 3). */

const MAD = 'loc_mad';
const BAR = 'loc_bar';
const HPK = 'loc_hpk';
/** Works at Madhyamgram, may only look at Barasat. */
const manager: PlaceReach = { see: { every: false, ids: [MAD, BAR] }, act: { every: false, ids: [MAD] } };
const nowhere: PlaceReach = { see: { every: false, ids: [] }, act: { every: false, ids: [] } };
const owner: PlaceReach = { see: EVERY_PLACE, act: EVERY_PLACE };

describe('a write that names a location on one of its lines', () => {
	it('is refused where the person does not work, and passes a line with none, an owner, or a job', () => {
		expect(() => mustWorkAt({ reach: manager }, [MAD, null, undefined])).not.toThrow();
		expect(() => mustWorkAt({ reach: manager }, [MAD, BAR])).toThrow(ForbiddenException);
		expect(() => mustWorkAt({ reach: owner }, [HPK])).not.toThrow();
		expect(() => mustWorkAt(undefined, [HPK])).not.toThrow();
	});
});

describe('the rows a person is shown', () => {
	const rows = [
		{ id: 'mad', at: [MAD] },
		{ id: 'split', at: [HPK, BAR] },
		{ id: 'hpk', at: [HPK] },
		{ id: 'company', at: [null, undefined] },
	];
	const shown = (reach: PlaceReach | undefined) =>
		seenRows(reach ? { reach } : undefined, rows, (row) => row.at).map((row) => row.id);

	it('are those at a location they may see, with the whole company’s own for anyone who has a location', () => {
		expect(shown(manager)).toEqual(['mad', 'split', 'company']);
		expect(shown(owner)).toEqual(['mad', 'split', 'hpk', 'company']);
		expect(shown(nowhere)).toEqual([]);
		expect(shown(undefined)).toEqual([]);
	});
});

describe('the reach a handler takes', () => {
	/** The factory behind `@Reach()`, as Nest calls it for a request. */
	const reachOf = (request: Record<string, unknown>): PlaceReach => {
		class Handler {
			list(reach: PlaceReach) {
				return reach;
			}
		}
		Reach()(Handler.prototype, 'list', 0);
		const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, Handler, 'list') as Record<
			string,
			{ factory: (data: unknown, context: unknown) => PlaceReach }
		>;
		const [arg] = Object.values(args);
		return (arg as { factory: (data: unknown, context: unknown) => PlaceReach }).factory(undefined, {
			switchToHttp: () => ({ getRequest: () => request }),
		});
	};

	it('is the one the guard worked out, and no location at all where the guard did not run', () => {
		expect(reachOf({ principal: { reach: manager } })).toBe(manager);
		expect(reachOf({ principal: {} })).toEqual(nowhere);
		expect(reachOf({})).toEqual(nowhere);
	});
});

describe('a route with several marks, or a request with a part left out', () => {
	const guardOf = (marks: PlaceMark[]) => {
		const locate = vi.fn(async (): Promise<(string | null)[]> => [MAD]);
		const guard = new LocationReachGuard(
			{ getAllAndOverride: () => marks } as never,
			{ reach: vi.fn(async () => ({ reach: manager, places: null, activeIds: [MAD, BAR, HPK] })) } as never,
			{ of: () => ({ locate, missing: () => 'Purchase entry not found' }) } as never,
		);
		const ask = (request: Record<string, unknown>) =>
			guard.canActivate({
				switchToHttp: () => ({
					getRequest: () => ({ principal: { userId: 'adm_1', audience: 'admin' }, ...request }),
				}),
				getHandler: () => null,
				getClass: () => null,
			} as never);
		return { ask, locate };
	};

	it('judges the marks that are bound to a location and passes over the one that is not', async () => {
		const { ask } = guardOf([
			{ how: 'free', reason: 'the reader’s own setting' },
			{ how: 'named', need: 'see', from: 'query', field: 'locationId', required: false },
		]);
		expect(await ask({ query: { locationId: BAR } })).toBe(true);
		await expect(ask({ query: { locationId: HPK } })).rejects.toBeInstanceOf(ForbiddenException);
		// No query at all names no location.
		expect(await ask({})).toBe(true);
	});

	it('answers a record route whose address holds no id as a record that does not exist', async () => {
		const { ask, locate } = guardOf([
			{ how: 'record', kind: 'purchaseEntry', need: 'see', param: 'id', from: 'params' },
		]);
		await expect(ask({})).rejects.toMatchObject({ status: 404, message: 'Purchase entry not found' });
		expect(locate).not.toHaveBeenCalled();
	});

	it('looks up a record named in the body even when the address carries nothing', async () => {
		const { ask, locate } = guardOf([
			{ how: 'record', kind: 'purchaseEntry', need: 'act', param: 'entryId', from: 'body' },
		]);
		expect(await ask({ body: { entryId: 'pe_1' } })).toBe(true);
		expect(locate).toHaveBeenCalledWith('pe_1', {});
	});
});
