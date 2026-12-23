import { describe, expect, it } from 'vitest';

import { locationsUnder, registrationOfLocation } from '../src/gst/location-gstin';

/** Audit V-02: which GST registration a location's business falls under. */

const HOME = { id: 'reg_wb', stateCode: '19' };
const PLACES = [
	{ id: 'loc_barasat', stateCode: '19', gstRegistrationId: 'reg_wb' },
	// A West Bengal store never linked to a registration: the shop's own GSTIN covers it.
	{ id: 'loc_hindustan_park', stateCode: '19', gstRegistrationId: null },
	{ id: 'loc_agartala', stateCode: '16', gstRegistrationId: 'reg_tr' },
	// A store in another State with no registration of its own falls under none.
	{ id: 'loc_patna', stateCode: '10', gstRegistrationId: null },
];

describe('the registration a location falls under (audit V-02)', () => {
	it('is its own link, else the shop’s registration in the same State, else none', () => {
		expect(registrationOfLocation(PLACES[0] as never, HOME)).toBe('reg_wb');
		expect(registrationOfLocation(PLACES[1] as never, HOME)).toBe('reg_wb');
		expect(registrationOfLocation(PLACES[2] as never, HOME)).toBe('reg_tr');
		expect(registrationOfLocation(PLACES[3] as never, HOME)).toBeNull();
		// Without a shop GSTIN, only links count.
		expect(registrationOfLocation(PLACES[1] as never, null)).toBeNull();
	});

	it('lists the locations under a registration', () => {
		expect([...locationsUnder('reg_wb', PLACES, HOME)]).toEqual(['loc_barasat', 'loc_hindustan_park']);
		expect([...locationsUnder('reg_tr', PLACES, HOME)]).toEqual(['loc_agartala']);
		expect([...locationsUnder('reg_wb', PLACES, null)]).toEqual(['loc_barasat']);
	});
});
