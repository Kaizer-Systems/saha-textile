import { describe, expect, it } from 'vitest';

import {
	EVERY_PLACE,
	homeOf,
	inScope,
	locationScope,
	mayActAt,
	maySeeAt,
	noPlace,
	placeIds,
	placeReach,
	placesIn,
	placesRefusal,
	placeVerdict,
	type PlaceReach,
	type PlacesWrite,
} from '../src/locations/location-rules';

/** Users and Roles round 3: Works here, Can only look, and everything else no access. */

const marks = { worksAt: ['a', 'b'], looksAt: ['c'], maySeeAll: false, everyPlace: 'none' as const };
const activeIds = ['a', 'b', 'c', 'd'];
const reach = (over: object = {}, administrator = false) =>
	placeReach({ ...marks, ...over }, { administrator, activeIds });
const nowhere = placeReach(null, { administrator: false, activeIds });

describe('where a person may look and act', () => {
	it('acts where they work, and looks there and at the locations marked Can only look', () => {
		expect(reach()).toEqual({
			see: { every: false, ids: ['a', 'b', 'c'] },
			act: { every: false, ids: ['a', 'b'] },
		});
		expect(nowhere).toEqual({ see: noPlace(), act: noPlace() });
	});

	it('leaves out a location switched off, and counts one marked twice once', () => {
		expect(placeReach({ ...marks, looksAt: ['a', 'c'] }, { administrator: false, activeIds: ['a', 'c'] })).toEqual({
			see: { every: false, ids: ['a', 'c'] },
			act: { every: false, ids: ['a'] },
		});
	});

	it('reaches everywhere as an Administrator or working at every location, and sees everywhere when they may look', () => {
		const everywhere: PlaceReach = { see: EVERY_PLACE, act: EVERY_PLACE };
		expect(reach({}, true)).toEqual(everywhere);
		expect(placeReach(null, { administrator: true, activeIds })).toEqual(everywhere);
		expect(reach({ everyPlace: 'work' })).toEqual(everywhere);
		expect(reach({ everyPlace: 'look' })).toEqual({ see: EVERY_PLACE, act: { every: false, ids: ['a', 'b'] } });
		// A row saved before round 3 says it with the older flag.
		expect(reach({ everyPlace: undefined, maySeeAll: true })).toEqual(everywhere);
	});

	it('shows a record with no location to anyone who may see one, and lets only someone who works somewhere act on it', () => {
		const looker = reach({ worksAt: [] });
		for (const locationId of [null, undefined, '']) {
			expect([maySeeAt(looker, locationId), mayActAt(looker, locationId)]).toEqual([true, false]);
			expect([maySeeAt(nowhere, locationId), mayActAt(nowhere, locationId)]).toEqual([false, false]);
			expect([maySeeAt(reach(), locationId), mayActAt(reach(), locationId)]).toEqual([true, true]);
			expect([maySeeAt(reach({}, true), locationId), mayActAt(reach({}, true), locationId)]).toEqual([
				true,
				true,
			]);
		}
		expect([maySeeAt(reach(), 'c'), mayActAt(reach(), 'c'), maySeeAt(reach(), 'd')]).toEqual([true, false, false]);
	});

	it('never writes "every location" as an empty list', () => {
		expect(placeIds(EVERY_PLACE)).toBeNull();
		expect(placeIds(noPlace())).toEqual([]);
		expect(placeIds(reach().see)).toEqual(['a', 'b', 'c']);
		expect(placesIn(EVERY_PLACE, ['a', 'z'])).toEqual(['a', 'z']);
		expect(placesIn(reach().act, ['a', 'c', 'z'])).toEqual(['a']);
	});
});

describe('what a route answers about a record’s locations', () => {
	it('is found when any of its locations may be seen', () => {
		expect(placeVerdict(reach(), ['d', 'c'], 'see')).toBe('ok');
		expect(placeVerdict(reach(), ['d'], 'see')).toBe('none');
		expect(placeVerdict(reach(), [], 'see')).toBe('ok');
		expect(placeVerdict(nowhere, [], 'see')).toBe('none');
	});

	it('may be acted on at one of its locations, or needs every one of them', () => {
		expect(placeVerdict(reach(), ['a', 'c'], 'act')).toBe('ok');
		expect(placeVerdict(reach(), ['a', 'c'], 'actEvery')).toBe('look_only');
		expect(placeVerdict(reach(), ['a', 'b'], 'actEvery')).toBe('ok');
		expect(placeVerdict(reach(), ['c'], 'act')).toBe('look_only');
		expect(placeVerdict(reach(), ['d'], 'act')).toBe('none');
	});
});

describe('giving a person their places', () => {
	const none: PlacesWrite = { worksAt: [], looksAt: [], homeLocationId: null, everyPlace: 'none' };
	const giver = { administrator: false, reach: reach() };
	const administrator = { administrator: true, reach: reach({}, true) };
	const refused = (after: Partial<PlacesWrite>, by = giver, before: Parameters<typeof placesRefusal>[1] = null) =>
		placesRefusal(by, before, { ...none, ...after }, activeIds);

	it('gives Works here only where the giver works, and Can only look where they may see', () => {
		expect(refused({ worksAt: ['a'], looksAt: ['c'] })).toBeNull();
		expect(refused({ worksAt: ['c'] })).toBe('places_beyond_own');
		expect(refused({ looksAt: ['d'] })).toBe('places_beyond_own');
		expect(refused({ worksAt: ['d'], looksAt: ['c'] }, administrator)).toBeNull();
	});

	it('checks only what is added: a place given earlier by someone with more reach may stay, or become look-only', () => {
		const before = { ...marks, worksAt: ['d'], looksAt: [] };
		expect(refused({ worksAt: ['d', 'a'] }, giver, before)).toBeNull();
		expect(refused({ looksAt: ['d'] }, giver, before)).toBeNull();
		// Look-only made into Works here is a new grant.
		expect(refused({ worksAt: ['d'] }, giver, { ...marks, worksAt: [], looksAt: ['d'] })).toBe('places_beyond_own');
	});

	it('refuses a card that says two things of one place, a home not worked at, or a location it does not know', () => {
		expect(refused({ worksAt: ['a'], looksAt: ['a'] })).toBe('place_marked_twice');
		expect(refused({ worksAt: ['a'], homeLocationId: 'b' })).toBe('home_location_not_worked_at');
		expect(refused({ worksAt: ['a'], homeLocationId: 'a' })).toBeNull();
		expect(refused({ worksAt: ['gone'] }, administrator)).toBe('location_unknown');
		// One switched off since it was given stays on the card.
		expect(refused({ worksAt: ['gone'] }, administrator, { ...marks, worksAt: ['gone'] })).toBeNull();
	});

	it('lets an Administrator alone give every location to work at, and only someone who sees them all give a look at all', () => {
		const looksEverywhere = { administrator: false, reach: reach({ everyPlace: 'look' }) };
		expect(refused({ everyPlace: 'work' }, looksEverywhere)).toBe('works_everywhere_by_administrator_only');
		expect(refused({ everyPlace: 'work' }, administrator)).toBeNull();
		expect(refused({ everyPlace: 'work' }, giver, { ...marks, everyPlace: 'work' })).toBeNull();
		expect(refused({ everyPlace: 'look' })).toBe('places_beyond_own');
		expect(refused({ everyPlace: 'look' }, looksEverywhere)).toBeNull();
		expect(refused({ everyPlace: 'look' }, giver, { ...marks, everyPlace: 'look' })).toBeNull();
	});

	it('takes the first location worked at as home when none is picked', () => {
		expect(homeOf({ worksAt: ['a', 'b'], homeLocationId: 'b' })).toBe('b');
		expect(homeOf({ worksAt: ['a', 'b'], homeLocationId: null })).toBe('a');
		expect(homeOf({ worksAt: [], homeLocationId: null })).toBeNull();
	});
});

describe('the location chip', () => {
	it('narrows an Administrator’s lists to the location picked', () => {
		const owner = locationScope(
			{ worksAt: [], homeLocationId: null, maySeeAll: true, maySwitch: true, currentLocationId: 'b' },
			{ superAdmin: true, activeIds: ['a', 'b'] },
		);
		expect([inScope(owner, 'b'), inScope(owner, 'a'), inScope(owner, null)]).toEqual([true, false, true]);
	});
});
