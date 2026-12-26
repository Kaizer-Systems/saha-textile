import type { LocationHours } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	EVERY_PLACE,
	firstLocationFromShop,
	homeOf,
	inScope,
	locationFromStore,
	placeFromAddress,
	shortCodeFor,
	locationProblems,
	locationScope,
	normaliseKinds,
	placesRefusal,
	type PlacesWrite,
} from '../src/locations/location-rules';
import { closesTooEarly } from '../src/locations/opening-hours';

const base = {
	warehouse: true,
	store: false,
	office: false,
	showOnStoresPage: false,
	shortCode: 'BRS',
	stateCode: '19',
	gstRegistrationId: null,
	address: '11/1A, K.B. Bose Road',
	pin: '700124',
};

describe('locations (accounts brief K, L)', () => {
	it('makes a store a warehouse too and an office hold no stock', () => {
		expect(normaliseKinds({ ...base, store: true, warehouse: false })).toMatchObject({
			store: true,
			warehouse: true,
			office: false,
		});
		expect(normaliseKinds({ ...base, warehouse: false, office: true })).toMatchObject({ office: true });
	});

	it('refuses a taken short code, a GSTIN from another State, the Stores page without a store, and stopping stock while holding some', () => {
		expect(locationProblems(base, { otherShortCodes: ['BRS'], registrationStateCode: null })).toEqual([
			'short_code_taken',
		]);
		expect(
			locationProblems(
				{ ...base, gstRegistrationId: 'reg_tr' },
				{ otherShortCodes: [], registrationStateCode: '16' },
			),
		).toEqual(['gstin_other_state']);
		expect(
			locationProblems({ ...base, showOnStoresPage: true }, { otherShortCodes: [], registrationStateCode: null }),
		).toEqual(['stores_page_needs_store']);
		expect(
			locationProblems(
				{ ...base, warehouse: false },
				{ otherShortCodes: [], registrationStateCode: null, wasWarehouse: true, stockUnits: 3 },
			),
		).toEqual(expect.arrayContaining(['kind_needed', 'used_cannot_stop_holding_stock']));
	});

	it('refuses a day that closes no later than it opens, except on a closed day or a row saved that way before', () => {
		const row = (day: number, from: string, to: string, open = true) => ({ day, open, from, to });
		const free = { otherShortCodes: [], registrationStateCode: null };
		const problems = (hours: LocationHours[], savedHours?: LocationHours[]) =>
			locationProblems({ ...base, hours }, { ...free, savedHours });
		expect(problems([row(1, '10:00', '20:00'), row(0, '20:00', '10:00', false)])).toEqual([]);
		expect(problems([row(1, '10:00', '20:00'), row(2, '20:00', '10:00')])).toEqual(['closes_too_early']);
		expect(problems([row(2, '10:00', '10:00')])).toEqual(['closes_too_early']);
		// Saved before the rule: it holds nothing up until one of its hours changes, or the day is opened again.
		const saved = [row(2, '20:00', '10:00'), row(3, '20:00', '10:00', false)];
		expect(problems(saved, saved)).toEqual([]);
		expect(closesTooEarly([row(2, '19:00', '10:00')], saved)).toEqual([2]);
		expect(closesTooEarly([row(2, '20:00', '10:15')], saved)).toEqual([2]);
		expect(closesTooEarly([row(3, '20:00', '10:00')], saved)).toEqual([3]);
		expect(closesTooEarly([row(4, '20:00', '10:00')], saved)).toEqual([4]);
	});

	it('shows staff only where they work, and lets owners pick one location or all', () => {
		const works = { worksAt: ['a', 'b'], homeLocationId: 'b', maySeeAll: false, maySwitch: false };
		const active = { superAdmin: false, activeIds: ['a', 'b', 'c'] };
		// Anyone with two or more locations moves the pill; one put on none, or on a place not theirs, reads as home.
		const staff = locationScope({ ...works, currentLocationId: 'c' }, active);
		expect(staff).toEqual({ all: false, ids: ['a', 'b'], current: 'b' });
		expect(inScope(staff, 'b')).toBe(true);
		expect(inScope(staff, 'c')).toBe(false);
		expect(locationScope({ ...works, currentLocationId: 'a' }, active).current).toBe('a');
		const owner = locationScope(null, { superAdmin: true, activeIds: ['a', 'b'] });
		expect(owner).toEqual({ all: true, ids: ['a', 'b'], current: null });
		expect(inScope(owner, 'b')).toBe(true);
	});

	it('makes the first location from Shop details', () => {
		expect(
			firstLocationFromShop({
				tradeName: 'K.R. Marketing',
				legalName: 'x',
				address: '11/1A, K.B. Bose Road',
				city: 'Barasat',
				pin: '700124',
				stateCode: '19',
			}),
		).toMatchObject({
			name: 'Barasat warehouse',
			shortCode: 'BAR',
			warehouse: true,
			store: false,
			shipsOnline: true,
			counterCashBox: false,
			stateCode: '19',
		});
	});

	it('reads the State and city an address names, from the end', () => {
		expect(placeFromAddress('Colonel Chowmuhani, Krishna Nagar, Agartala, Tripura')).toEqual({
			stateCode: '16',
			city: 'Agartala',
		});
		expect(placeFromAddress('51/2, Golpark, Hindustan Park, Gariahat, Kolkata, West Bengal 700029')).toEqual({
			stateCode: '19',
			city: 'Kolkata',
		});
		expect(placeFromAddress('Plot 4, Bhubaneswar, Orissa')).toEqual({ stateCode: '21', city: 'Bhubaneswar' });
		expect(placeFromAddress('Rash Behari Avenue')).toEqual({ stateCode: null, city: '' });
	});

	it('makes short codes from a place and keeps them unique', () => {
		expect(shortCodeFor('Agartala', [])).toBe('AGA');
		expect(shortCodeFor('Hindustan Park', [])).toBe('HP');
		expect(shortCodeFor('Agartala', ['AGA'])).toBe('AGA2');
		expect(shortCodeFor('Agartala', ['aga', 'AGA2'])).toBe('AGA3');
	});

	it('turns a Stores page entry into a store location, its State from the address first', () => {
		const store = {
			id: 'store_1',
			name: 'Saha Textile, Agartala',
			address: 'Colonel Chowmuhani, Agartala, Tripura',
			pinCode: '799001',
			phone: null,
			openingHours: 'Mon–Sat 11:00–21:30, Sun closed',
			active: true,
		};
		const wrongDirectory = { stateCode: '36', city: 'Nirmal' };
		expect(
			locationFromStore(store, { takenShortCodes: ['BAR'], pinDirectory: wrongDirectory, shopStateCode: '19' }),
		).toMatchObject({
			name: 'Agartala store',
			shortCode: 'AGA',
			store: true,
			warehouse: true,
			showOnStoresPage: true,
			storeLocationId: 'store_1',
			stateCode: '16',
			city: 'Agartala',
			openingHours: 'Mon–Sat 11:00–21:30, Sun closed',
		});
		const noState = { ...store, name: 'Gariahat', address: 'Rash Behari Avenue' };
		expect(
			locationFromStore(noState, {
				takenShortCodes: [],
				pinDirectory: { stateCode: '19', city: 'Kolkata' },
				shopStateCode: '19',
			}),
		).toMatchObject({ name: 'Gariahat store', stateCode: '19', city: 'Kolkata' });
		expect(
			locationFromStore(noState, { takenShortCodes: [], pinDirectory: null, shopStateCode: '19' }),
		).toMatchObject({ stateCode: '19', city: '' });
	});
});

describe('setting where a person works is a grant (Users and Roles round 3)', () => {
	const places = (patch: Partial<PlacesWrite>): PlacesWrite => ({
		worksAt: [],
		looksAt: [],
		homeLocationId: null,
		everyPlace: 'none',
		...patch,
	});
	const known = ['loc_bar', 'loc_grh', 'loc_shop'];
	const administrator = { administrator: true, reach: { see: EVERY_PLACE, act: EVERY_PLACE } };
	/** Works at Barasat and can only look at Gariahat. */
	const manager = {
		administrator: false,
		reach: { see: { every: false, ids: ['loc_bar', 'loc_grh'] }, act: { every: false, ids: ['loc_bar'] } },
	} as const;

	it('takes known locations only, each marked once, with a home among those worked at', () => {
		const answer = (patch: Partial<PlacesWrite>) => placesRefusal(administrator, null, places(patch), known);
		expect(answer({ worksAt: ['loc_none'] })).toBe('location_unknown');
		expect(answer({ looksAt: ['loc_none'] })).toBe('location_unknown');
		expect(answer({ worksAt: ['loc_bar'], looksAt: ['loc_bar'] })).toBe('place_marked_twice');
		expect(answer({ worksAt: ['loc_bar'], homeLocationId: 'loc_grh' })).toBe('home_location_not_worked_at');
		expect(answer({ worksAt: ['loc_bar'], looksAt: ['loc_grh'], homeLocationId: 'loc_bar' })).toBeNull();
		expect(homeOf({ worksAt: ['loc_bar', 'loc_grh'], homeLocationId: 'loc_grh' })).toBe('loc_grh');
		expect(homeOf({ worksAt: ['loc_bar'], homeLocationId: null })).toBe('loc_bar');
		expect(homeOf({ worksAt: [], homeLocationId: null })).toBeNull();
	});

	it('gives only what the giver has, and judges only what is added', () => {
		/** The person's record as it stood before the change. */
		const standing = ({ worksAt = [], looksAt = [], everyPlace }: Partial<PlacesWrite>) => ({
			worksAt: [...worksAt],
			looksAt: [...looksAt],
			everyPlace,
			maySeeAll: false,
		});
		const answer = (before: Partial<PlacesWrite> | null, after: Partial<PlacesWrite>) =>
			placesRefusal(manager, before && standing(before), places(after), known);
		expect(answer(null, { worksAt: ['loc_bar'], looksAt: ['loc_grh'] })).toBeNull();
		expect(answer(null, { worksAt: ['loc_grh'] })).toBe('places_beyond_own');
		expect(answer(null, { looksAt: ['loc_shop'] })).toBe('places_beyond_own');
		expect(answer(null, { everyPlace: 'look' })).toBe('places_beyond_own');
		expect(answer(null, { everyPlace: 'work' })).toBe('works_everywhere_by_administrator_only');
		// What someone with more reach gave earlier may stay on the card, or be taken away.
		expect(answer({ worksAt: ['loc_shop'] }, { worksAt: ['loc_shop', 'loc_bar'] })).toBeNull();
		expect(answer({ everyPlace: 'work' }, { everyPlace: 'work' })).toBeNull();
		expect(answer({ worksAt: ['loc_shop'] }, {})).toBeNull();
		expect(placesRefusal(administrator, null, places({ everyPlace: 'work' }), known)).toBeNull();
	});
});
