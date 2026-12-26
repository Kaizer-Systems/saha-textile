import type { Location, LocationWrite, AdminUserLocations } from '@saha-textile/contracts';

import { GST_STATES } from '../company/gst-identity';
import { closesTooEarly } from './opening-hours';

/**
 * Location rules (accounts brief K1–K3, L1–L3; owner-approved 2026-11-23). Pure: the API checks saves with them
 * and the admin shows the same problems.
 */

export type LocationProblem =
	| 'kind_needed'
	| 'office_holds_no_stock'
	| 'short_code_taken'
	| 'gstin_other_state'
	| 'stores_page_needs_store'
	| 'address_needed'
	| 'closes_too_early'
	| 'used_cannot_stop_holding_stock';

/** A store is always a warehouse (K2 rules); an office holds no stock. */
export function normaliseKinds<T extends Pick<LocationWrite, 'warehouse' | 'store' | 'office' | 'showOnStoresPage'>>(
	write: T,
): T {
	const store = write.store;
	return {
		...write,
		warehouse: store ? true : write.warehouse,
		office: store || write.warehouse ? false : write.office,
	};
}

export function locationProblems(
	write: Pick<
		LocationWrite,
		| 'warehouse'
		| 'store'
		| 'office'
		| 'showOnStoresPage'
		| 'shortCode'
		| 'stateCode'
		| 'gstRegistrationId'
		| 'address'
		| 'pin'
		| 'hours'
	>,
	context: {
		/** Other locations' short codes. */
		otherShortCodes: readonly string[];
		/** The State of the GST registration picked, if any. */
		registrationStateCode: string | null;
		/** Stock held there now (F4); turning Warehouse off needs zero. */
		stockUnits?: number;
		wasWarehouse?: boolean;
		/** Its hours as saved: a row that isn't changed is not judged. */
		savedHours?: Location['hours'];
	},
): LocationProblem[] {
	const problems: LocationProblem[] = [];
	if (!write.warehouse && !write.store && !write.office) problems.push('kind_needed');
	if (write.office && (write.warehouse || write.store)) problems.push('office_holds_no_stock');
	if (context.otherShortCodes.includes(write.shortCode.toUpperCase())) problems.push('short_code_taken');
	if (write.gstRegistrationId && context.registrationStateCode && context.registrationStateCode !== write.stateCode)
		problems.push('gstin_other_state');
	if (write.showOnStoresPage && !write.store) problems.push('stores_page_needs_store');
	if ((write.store || write.showOnStoresPage) && (!write.address.trim() || !write.pin))
		problems.push('address_needed');
	if (closesTooEarly(write.hours ?? [], context.savedHours).length) problems.push('closes_too_early');
	if (context.wasWarehouse && !write.warehouse && (context.stockUnits ?? 0) > 0)
		problems.push('used_cannot_stop_holding_stock');
	return problems;
}

/** The older `maySeeAll` and the round-3 `everyPlace` as one answer: a row from before round 3 reads through the flag. */
export function everyPlaceOf(
	user: Pick<AdminUserLocations, 'maySeeAll' | 'everyPlace'> | null | undefined,
): 'none' | 'look' | 'work' {
	return user?.everyPlace ?? (user?.maySeeAll ? 'work' : 'none');
}

/**
 * A set of locations as every list filter and place check takes it: every location, or exactly these. Two shapes,
 * never one list with a special meaning: an empty list means nothing, and "every location" is said in so many words
 * (audit IB-1: an empty list read as "no filter" showed every location's ledger to a person with none).
 */
export type PlaceSet = { readonly every: true } | { readonly every: false; readonly ids: readonly string[] };

export const EVERY_PLACE: PlaceSet = { every: true };
export const noPlace = (): PlaceSet => ({ every: false, ids: [] });

/** Whether a location is in a set. */
export const placeIn = (set: PlaceSet, locationId: string): boolean => set.every || set.ids.includes(locationId);

/** The locations of `ids` that are in a set; with `every`, all of them. */
export const placesIn = (set: PlaceSet, ids: readonly string[]): string[] =>
	set.every ? [...ids] : ids.filter((id) => set.ids.includes(id));

/**
 * Where a person may look and where they may act (Users and Roles round 3, as decided 23 Dec 2026). It comes from
 * the marks alone: each location a person has is Works here or Can only look, and anything else is no access;
 * "looks at every location" and "works at every location" include locations added later. The pill and the old
 * "May switch" switch change nothing here.
 */
export interface PlaceReach {
	/** Locations whose lists and records the person may see. Always holds every location of `act`. */
	see: PlaceSet;
	/** Locations where the person may change something. */
	act: PlaceSet;
}

/**
 * A person's reach. An Administrator sees and acts everywhere. Only ACTIVE locations of a person's marks count: a
 * location switched off drops out of both sets (its records stay reachable to those who see every location).
 */
export function placeReach(
	user: Pick<AdminUserLocations, 'worksAt' | 'looksAt' | 'maySeeAll' | 'everyPlace'> | null,
	options: { administrator: boolean; activeIds: readonly string[] },
): PlaceReach {
	const every = options.administrator ? 'work' : everyPlaceOf(user);
	if (every === 'work') return { see: EVERY_PLACE, act: EVERY_PLACE };
	const active = new Set(options.activeIds);
	const works = (user?.worksAt ?? []).filter((id) => active.has(id));
	const act: PlaceSet = { every: false, ids: works };
	if (every === 'look') return { see: EVERY_PLACE, act };
	const looks = (user?.looksAt ?? []).filter((id) => active.has(id) && !works.includes(id));
	return { see: { every: false, ids: [...works, ...looks] }, act };
}

/**
 * Whether a person may see a record at a location. A record with no location yet (an order nobody has assigned)
 * is seen by anyone who may see at least one location.
 */
export function maySeeAt(reach: PlaceReach, locationId: string | null | undefined): boolean {
	if (!locationId) return reach.see.every || reach.see.ids.length > 0;
	return placeIn(reach.see, locationId);
}

/**
 * Whether a person may act on a record at a location. A record with no location yet needs at least one Works here
 * location: looking alone never acts.
 */
export function mayActAt(reach: PlaceReach, locationId: string | null | undefined): boolean {
	if (!locationId) return reach.act.every || reach.act.ids.length > 0;
	return placeIn(reach.act, locationId);
}

/**
 * What a route asks of a record's locations (the place guard, Users and Roles round 3):
 * `see` to read it; `act` to change it or one part of it; `actEvery` to change every location's part at once.
 */
export type PlaceNeed = 'see' | 'act' | 'actEvery';

/**
 * How a place check ends: `ok`; `look_only` when the person may see the record and may not make this change (the
 * record opens, the action is refused in words); `none` when the record is outside their reach altogether, which
 * every caller answers exactly as it answers a record that does not exist.
 */
export type PlaceVerdict = 'ok' | 'look_only' | 'none';

/**
 * The one rule for a record and the locations it belongs to. A record is judged by ITS OWN locations, never by the
 * header pill. Most records have one location; an order split between two (one stock-out note and one invoice
 * each) or a transfer (the sender and the receiver) has several:
 *
 * - it is read by anyone who may see any one of its locations;
 * - a change to the record they share (`act`) needs Works here at one of them, and whoever makes it checks the
 *   part's own location where the change touches one location's part (a note, its invoice, a parcel);
 * - a change to every location's part at once (`actEvery`: cancelling the whole order) needs Works here at all.
 *
 * A record with no location yet (`null`, or an empty list) is seen by anyone with at least one location and acted
 * on only by someone who works somewhere (`maySeeAt`, `mayActAt`).
 */
export function placeVerdict(
	reach: PlaceReach,
	locations: readonly (string | null | undefined)[],
	need: PlaceNeed,
): PlaceVerdict {
	const places = locations.length ? locations : [null];
	const sees = places.some((id) => maySeeAt(reach, id));
	if (need === 'see') return sees ? 'ok' : 'none';
	const acts =
		need === 'actEvery' ? places.every((id) => mayActAt(reach, id)) : places.some((id) => mayActAt(reach, id));
	if (acts) return 'ok';
	return sees ? 'look_only' : 'none';
}

/**
 * A set of locations as the list filters written before `PlaceSet` take it: null for every location, else exactly
 * these (an empty list is nothing).
 */
export const placeIds = (set: PlaceSet): string[] | null => (set.every ? null : [...set.ids]);

/** Why a change to a person's places is refused; null when it may be saved. */
export type PlacesRefusal =
	/** A location that does not exist, or is switched off, among the ones newly given. */
	| 'location_unknown'
	/** Home must be one of the Works here locations. */
	| 'home_location_not_worked_at'
	/** A location marked both Works here and Can only look. */
	| 'place_marked_twice'
	/** A location, or an "every location" answer, beyond what the giver has themselves. */
	| 'places_beyond_own'
	/** "Works at every location" is given by an Administrator only. */
	| 'works_everywhere_by_administrator_only';

/** A person's places as they are saved. */
export interface PlacesWrite {
	worksAt: readonly string[];
	looksAt: readonly string[];
	homeLocationId: string | null;
	everyPlace: 'none' | 'look' | 'work';
}

/**
 * Setting where a person works is a grant, under the same rules as a role: you can give only what you hold.
 * Works here at a location needs the giver to work there; Can only look needs the giver to see it; "looks at every
 * location" needs the giver to see every location; "works at every location" needs an Administrator. Only what is
 * ADDED is checked, so anyone allowed to set places may take one away, or save a card that still holds a location
 * given earlier by someone with more reach. `before` is null for a person with no places yet (and an invitation).
 */
export function placesRefusal(
	giver: { administrator: boolean; reach: PlaceReach },
	before: Pick<AdminUserLocations, 'worksAt' | 'looksAt' | 'maySeeAll' | 'everyPlace'> | null,
	after: PlacesWrite,
	knownActiveIds: readonly string[],
): PlacesRefusal | null {
	if (after.looksAt.some((id) => after.worksAt.includes(id))) return 'place_marked_twice';
	if (after.homeLocationId && !after.worksAt.includes(after.homeLocationId)) return 'home_location_not_worked_at';
	const hadWork = new Set(before?.worksAt ?? []);
	const hadLook = new Set([...(before?.looksAt ?? []), ...hadWork]);
	const newWork = after.worksAt.filter((id) => !hadWork.has(id));
	const newLook = after.looksAt.filter((id) => !hadLook.has(id));
	const known = new Set(knownActiveIds);
	if ([...newWork, ...newLook].some((id) => !known.has(id))) return 'location_unknown';
	const had = everyPlaceOf(before);
	if (after.everyPlace === 'work' && had !== 'work' && !giver.administrator)
		return 'works_everywhere_by_administrator_only';
	if (giver.administrator) return null;
	if (after.everyPlace === 'look' && had === 'none' && !giver.reach.see.every) return 'places_beyond_own';
	if (newWork.some((id) => !placeIn(giver.reach.act, id))) return 'places_beyond_own';
	if (newLook.some((id) => !placeIn(giver.reach.see, id))) return 'places_beyond_own';
	return null;
}

/** Home as saved: the one picked, or the first Works here location (the server's fallback since L1). */
export const homeOf = (write: Pick<PlacesWrite, 'worksAt' | 'homeLocationId'>): string | null =>
	write.homeLocationId ?? write.worksAt[0] ?? null;

export interface LocationScope {
	/** Every location (Administrators, people who work at every location, and the chip on All locations). */
	all: boolean;
	/** The locations this user may ACT at; with `all` false, lists show only these. */
	ids: readonly string[];
	/** What the chip is on: one location, or null for all. */
	current: string | null;
}

/**
 * The scope the place checks written before Users and Roles round 3 read (L1–L3): the locations a person works at,
 * and the chip. It is exactly where the person may ACT, so a check that lists or changes by `ids` never lets a
 * look-only location be acted at; the route guard of the roles build reads `placeReach` for what may be SEEN, and
 * callers move to it as each module learns "look" from "act".
 *
 * The chip moves for anyone with two or more locations ("May switch" is no longer a rule). A super admin sees
 * everything; so does a person who works at every location.
 */
export function locationScope(
	user: Pick<
		AdminUserLocations,
		'worksAt' | 'homeLocationId' | 'maySeeAll' | 'everyPlace' | 'maySwitch' | 'currentLocationId'
	> | null,
	options: { superAdmin: boolean; activeIds: readonly string[] },
): LocationScope {
	const active = new Set(options.activeIds);
	if (options.superAdmin || everyPlaceOf(user) === 'work') {
		const current = user?.currentLocationId && active.has(user.currentLocationId) ? user.currentLocationId : null;
		return { all: current === null, ids: [...active], current };
	}
	const works = (user?.worksAt ?? []).filter((id) => active.has(id));
	const home = user?.homeLocationId && works.includes(user.homeLocationId) ? user.homeLocationId : (works[0] ?? null);
	const current = user?.currentLocationId && works.includes(user.currentLocationId) ? user.currentLocationId : home;
	return { all: false, ids: works, current };
}

/** Whether a record at a location is visible in a scope (records without a location stay visible to all). */
export function inScope(scope: LocationScope, locationId: string | null | undefined): boolean {
	if (!locationId) return true;
	if (scope.current) return scope.current === locationId;
	return scope.all || scope.ids.includes(locationId);
}

/**
 * The first location, made from Shop details when there is none yet (F2 migration). Its State is the shop GSTIN's,
 * never an assumed one (audit MC-05): only a shop with a GSTIN gets a first location.
 */
export function firstLocationFromShop(shop: {
	tradeName: string;
	legalName: string;
	address: string;
	city: string;
	pin: string;
	stateCode: string;
}): Omit<Location, 'id' | 'createdAt' | 'updatedAt' | 'updatedBy' | 'gstRegistrationId' | 'storeLocationId'> {
	const city = shop.city.trim() || 'Main';
	// An online business: its place holds stock and ships orders; a counter is added by hand when there is one.
	return {
		name: `${city} warehouse`,
		shortCode: (city.replace(/[^A-Za-z]/g, '').slice(0, 3) || 'MAIN').toUpperCase(),
		warehouse: true,
		store: false,
		office: false,
		courierPickup: true,
		shipsOnline: true,
		showOnStoresPage: false,
		address: shop.address,
		pin: /^\d{6}$/.test(shop.pin) ? shop.pin : '',
		city: shop.city,
		stateCode: shop.stateCode,
		phone: '',
		openingHours: '',
		shopsEstablishmentNo: '',
		invoiceIdentity: 'company',
		counterCashBox: false,
		pettyCashFloatINR: 0,
		active: true,
	};
}

/** Older or everyday spellings of a State as addresses write it. */
const STATE_ALIASES: Readonly<Record<string, string>> = {
	orissa: '21',
	pondicherry: '34',
	'new delhi': '07',
	'nct of delhi': '07',
};

const stateCodeOfPart = (part: string): string | null => {
	const key = part.trim().toLowerCase();
	return STATE_ALIASES[key] ?? GST_STATES.find((s) => !s.retired && s.name.toLowerCase() === key)?.code ?? null;
};

/**
 * The State and city an address names, reading its comma parts from the end ("…, Agartala, Tripura" →
 * Tripura, Agartala). Null State when no part is a State's name.
 */
export function placeFromAddress(address: string): { stateCode: string | null; city: string } {
	const parts = address
		.split(',')
		.map((part) => part.replace(/\b\d{6}\b/g, '').trim())
		.filter(Boolean);
	for (let index = parts.length - 1; index >= 0; index -= 1) {
		const code = stateCodeOfPart(parts[index] as string);
		if (!code) continue;
		const before = parts[index - 1] ?? '';
		return { stateCode: code, city: /[A-Za-z]/.test(before) && !/\d/.test(before) ? before : '' };
	}
	return { stateCode: null, city: '' };
}

/** A short code from a place's name: initials of several words ("Hindustan Park" → HP), else its first three letters. */
export function shortCodeFor(place: string, taken: readonly string[]): string {
	const words = place.match(/[A-Za-z]+/g) ?? [];
	const initials = words.map((word) => word[0]).join('');
	const base = (words.length > 1 && initials.length >= 2 ? initials.slice(0, 4) : (words[0] ?? '').slice(0, 3))
		.toUpperCase()
		.padEnd(2, 'X');
	const used = new Set(taken.map((code) => code.toUpperCase()));
	if (!used.has(base)) return base;
	for (let n = 2; ; n += 1) {
		const code = `${base.slice(0, 5)}${n}`;
		if (!used.has(code)) return code;
	}
}

/**
 * A location made from a Stores page entry (F2 migration; brief: "Stores become locations with Show on the
 * shop's Stores page"). Its State comes from the address the entry shows; the PIN directory is only a
 * fallback, because its rows carry mistakes (a post office filed under the wrong State), then the shop's State.
 */
export function locationFromStore(
	store: {
		id: string;
		name: string;
		address: string;
		pinCode: string;
		phone: string | null;
		/** The entry's hours as one line (the API summarises them with the Stores page's own wording). */
		openingHours: string;
		active: boolean;
	},
	context: {
		takenShortCodes: readonly string[];
		pinDirectory: { stateCode: string | null; city: string | null } | null;
		shopStateCode: string;
	},
): Omit<Location, 'id' | 'createdAt' | 'updatedAt' | 'updatedBy' | 'gstRegistrationId'> {
	const fromAddress = placeFromAddress(store.address);
	const stateCode = fromAddress.stateCode ?? context.pinDirectory?.stateCode ?? context.shopStateCode;
	const city = fromAddress.city || context.pinDirectory?.city || '';
	// "Saha Textile, Agartala" names its place after the comma; a name without one is the place itself.
	const place = (store.name.includes(',') ? store.name.split(',').at(-1) : store.name)?.trim() || city || 'Store';
	return {
		name: `${place} store`.slice(0, 80),
		shortCode: shortCodeFor(place, context.takenShortCodes),
		warehouse: true,
		store: true,
		office: false,
		courierPickup: false,
		shipsOnline: false,
		showOnStoresPage: store.active,
		storeLocationId: store.id,
		address: store.address,
		pin: store.pinCode,
		city,
		stateCode,
		phone: store.phone ?? '',
		openingHours: store.openingHours.slice(0, 120),
		shopsEstablishmentNo: '',
		invoiceIdentity: 'company',
		counterCashBox: false,
		pettyCashFloatINR: 0,
		active: true,
	};
}

/** Brief 26 B8: why a location can't be switched off yet, each with how many; empty when it can. */
export type LocationInUse = 'open_cash_sheet' | 'stock_held' | 'staff_there' | 'open_transfers' | 'open_orders';

export function locationInUse(use: {
	openSheets: number;
	stockUnits: number;
	staff: number;
	openTransfers: number;
	openOrders: number;
}): { reason: LocationInUse; count: number }[] {
	const all: [LocationInUse, number][] = [
		['open_cash_sheet', use.openSheets],
		['stock_held', use.stockUnits],
		['staff_there', use.staff],
		['open_transfers', use.openTransfers],
		['open_orders', use.openOrders],
	];
	return all.filter(([, count]) => count > 0).map(([reason, count]) => ({ reason, count }));
}
