import type { GstRegistration, Location } from '@saha-textile/contracts';
import type { LocationScope } from '@saha-textile/core-domain';

import { PurchaseLocations } from '../src/purchasing/purchase-locations';

/**
 * Purchases tied to a location (brief "Locations, refunds and money from abroad" §1, 2026-12-07) for the API tests: the
 * real `PurchaseLocations` over locations, a reach and GST registrations kept in memory.
 */

/** A warehouse that ships online: the default stock location when it is the oldest. */
export const MAIN: Location = {
	id: 'loc_main',
	name: 'Main warehouse',
	shortCode: 'MAIN',
	warehouse: true,
	store: false,
	office: false,
	courierPickup: true,
	shipsOnline: true,
	showOnStoresPage: false,
	storeLocationId: null,
	address: '11/1A, K.B. Bose Road',
	pin: '700124',
	city: 'Barasat',
	stateCode: '19',
	phone: '',
	openingHours: '',
	shopsEstablishmentNo: '',
	gstRegistrationId: null,
	invoiceIdentity: 'company',
	numberSeries: 'gstin',
	counterCashBox: false,
	pettyCashFloatINR: 0,
	active: true,
	createdAt: '2025-03-01T00:00:00.000Z',
	updatedAt: '2025-03-01T00:00:00.000Z',
	updatedBy: null,
};

/** A store in another State with its own GSTIN (Agartala, Tripura). */
export const AGARTALA: Location = {
	...MAIN,
	id: 'loc_aga',
	name: 'Agartala store',
	shortCode: 'AGA',
	store: true,
	shipsOnline: false,
	address: 'Colonel Chowmuhani, Agartala',
	pin: '799001',
	city: 'Agartala',
	stateCode: '16',
	gstRegistrationId: 'gst_tripura',
	createdAt: '2025-03-02T00:00:00.000Z',
};

export const TRIPURA: Pick<GstRegistration, 'id' | 'stateCode' | 'terms'> = {
	id: 'gst_tripura',
	stateCode: '16',
	terms: [{ kind: 'regular', from: '2017-07-01' }] as GstRegistration['terms'],
};

/** The home registration, whose GSTIN is on Shop details (West Bengal, as the main warehouse). */
export const HOME: Pick<GstRegistration, 'id' | 'stateCode' | 'terms' | 'gstin'> = {
	id: 'gst_home',
	stateCode: '19',
	gstin: '19AAAPB1234C1Z5',
	terms: [{ kind: 'regular', from: '2017-07-01' }] as GstRegistration['terms'],
};

export interface PlacesOptions {
	locations?: Location[];
	scope?: Partial<LocationScope>;
	registrations?: Array<Pick<GstRegistration, 'id' | 'stateCode' | 'terms'>>;
	/** The home registration on Shop details (none when left out, as before the shop's GSTIN is saved). */
	home?: Pick<GstRegistration, 'id' | 'stateCode' | 'terms' | 'gstin'>;
	/** The home registration is under composition (a home registration with composition terms). */
	companyComposition?: boolean;
}

export function purchasePlaces(options: PlacesOptions = {}): PurchaseLocations {
	const locations = options.locations ?? [MAIN];
	const scope: LocationScope = { all: true, ids: locations.map((l) => l.id), current: null, ...options.scope };
	const home = options.companyComposition
		? { ...HOME, terms: [{ kind: 'composition', from: '2017-07-01' }] as GstRegistration['terms'] }
		: options.home;
	const registrations = [...(options.registrations ?? [TRIPURA]), ...(home ? [home] : [])];
	return new PurchaseLocations(
		{ list: async () => locations },
		{ scope: async () => scope },
		{
			getRegistration: async (id) => (registrations.find((r) => r.id === id) as GstRegistration) ?? null,
			findRegistrationByGstin: async (gstin) => (home && home.gstin === gstin ? (home as GstRegistration) : null),
		},
		{ get: async () => (home ? ({ gstin: home.gstin } as never) : null) },
	);
}
