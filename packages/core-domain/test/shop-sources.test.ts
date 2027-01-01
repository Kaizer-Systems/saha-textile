import type { ShopDetails } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { homeRegistrationOf, principalPlaceOf, type ShopSources, shopDetailsNow } from '../src/details/shop-sources';

/** Each detail of the business is typed in one place, and Settings › Shop details reads it there. */
const registration = (id: string, gstin: string, over: object = {}) => ({
	id,
	gstin,
	stateCode: gstin.slice(0, 2),
	active: true,
	createdAt: '2026-04-01T05:00:00.000Z',
	...over,
});
const place = (id: string, over: Partial<ShopSources['locations'][number]> = {}) => ({
	id,
	address: `${id} Road`,
	city: 'Kolkata',
	pin: '700001',
	stateCode: '19',
	gstRegistrationId: null,
	active: true,
	createdAt: '2026-04-01T05:00:00.000Z',
	...over,
});
const typed: ShopDetails = {
	legalName: 'Typed before',
	tradeName: 'Typed trade',
	gstin: '19OLD',
	address: 'Typed Road',
	city: 'Howrah',
	pin: '711101',
	phone: '9830012345',
	email: 'office@example.test',
	updatedAt: null,
	updatedBy: null,
};
const bengal = registration('gst_wb', '19NEW');
const odisha = registration('gst_od', '21NEW', { createdAt: '2026-05-01T05:00:00.000Z' });

describe('the home registration', () => {
	it('is the one named, under whatever GSTIN it has now, else the one whose GSTIN was typed', () => {
		const both = [odisha, bengal];
		expect(homeRegistrationOf({ registrationId: 'gst_od', gstin: '19NEW' }, both)).toBe(odisha);
		expect(homeRegistrationOf({ gstin: ' 21NEW ' }, both)).toBe(odisha);
		expect(homeRegistrationOf({ gstin: null }, both)).toBe(bengal);
		expect(homeRegistrationOf({ gstin: null }, [])).toBeNull();
	});

	it('is the oldest in use where the named one is switched off, and that one again once it is back', () => {
		const closed = { ...bengal, active: false };
		const named = { registrationId: 'gst_wb', gstin: null };
		const later = registration('gst_a', '27NEW', { createdAt: odisha.createdAt });
		expect(homeRegistrationOf(named, [closed, odisha, later])).toBe(later);
		expect(homeRegistrationOf(named, [bengal, odisha])).toBe(bengal);
		expect(homeRegistrationOf(named, [closed])).toBe(closed);
	});

	it('is none while the GSTIN that was typed has no registration: another one never moves the home State', () => {
		expect(homeRegistrationOf({ gstin: '19OLD' }, [odisha])).toBeNull();
	});
});

describe('the principal place of business', () => {
	it('is the location named, else the one with the PIN code typed, else the oldest under the home registration', () => {
		const old = place('hat');
		const pin = place('sil', { pin: '711101', createdAt: '2026-05-01T05:00:00.000Z' });
		const far = place('ctc', { stateCode: '21', createdAt: '2026-01-01T05:00:00.000Z' });
		const all = [pin, old, far];
		const kept = { pin: '', gstin: null };
		expect(principalPlaceOf({ ...kept, locationId: 'sil' }, bengal, all)).toBe(pin);
		expect(principalPlaceOf({ ...kept, pin: '711101' }, bengal, all)).toBe(pin);
		expect(principalPlaceOf(kept, bengal, all)).toBe(old);
		// One named before and closed since, or under another registration now, is the principal place no more.
		expect(principalPlaceOf({ ...kept, locationId: 'sil' }, bengal, [{ ...pin, active: false }, old])).toBe(old);
		expect(principalPlaceOf({ ...kept, locationId: 'ctc' }, bengal, all)).toBe(old);
		expect(principalPlaceOf(kept, bengal, [far])).toBeNull();
	});

	it('without a registration is one in the State of the typed GSTIN, or any while there is no GSTIN', () => {
		const far = place('ctc', { stateCode: '21' });
		expect(principalPlaceOf({ pin: '', gstin: '19OLD' }, null, [far])).toBeNull();
		expect(principalPlaceOf({ pin: '', gstin: '21OLD' }, null, [far])).toBe(far);
		expect(principalPlaceOf({ pin: '', gstin: null }, null, [far])).toBe(far);
	});
});

describe('the shop’s details', () => {
	it('come from the company, the home registration and the principal place, with the phone and email typed there', () => {
		const sources = {
			company: { legalName: 'K.R. Marketing', tradeName: '', pan: 'AAPFS4821K' },
			registrations: [bengal],
			locations: [place('hat')],
		};
		expect(shopDetailsNow({ ...typed, gstin: '19NEW' }, sources)).toEqual({
			...typed,
			legalName: 'K.R. Marketing',
			tradeName: '',
			pan: 'AAPFS4821K',
			gstin: '19NEW',
			address: 'hat Road',
			city: 'Kolkata',
			pin: '700001',
			registrationId: 'gst_wb',
			locationId: 'hat',
		});
	});

	it('stay as typed before where their place has nothing yet', () => {
		const nothing = { registrationId: null, locationId: null };
		expect(shopDetailsNow(typed, { company: null, registrations: [], locations: [] })).toEqual({
			...typed,
			...nothing,
		});
		const bare = { company: { legalName: '', tradeName: '', pan: null }, registrations: [], locations: [] };
		expect(shopDetailsNow(typed, bare)).toMatchObject({ legalName: 'Typed before', tradeName: 'Typed trade' });
		const unaddressed = { ...bare, locations: [place('hat', { address: '' })] };
		expect(shopDetailsNow({ ...typed, gstin: null }, unaddressed)).toMatchObject({
			address: 'Typed Road',
			pin: '711101',
			locationId: 'hat',
		});
	});
});
