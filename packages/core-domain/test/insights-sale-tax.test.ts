import type { GstRegistration, Location } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { chargesNoGst, saleTaxSetup } from '../src';

/** The GST a sale will be billed with before its tax invoice is issued: the invoice's own rules, worked out by hand. */

const terms = (kind: 'regular' | 'composition', from: string) => ({ from, kind }) as GstRegistration['terms'][number];
const registration = (over: Partial<GstRegistration>) =>
	({
		id: 'g-wb',
		gstin: 'WB-GSTIN',
		stateCode: '19',
		terms: [terms('regular', '2020-04-01')],
		lut: null,
		...over,
	}) as GstRegistration;
const location = (over: Partial<Location>) =>
	({
		id: 'kolkata',
		stateCode: '19',
		gstRegistrationId: null,
		active: true,
		warehouse: true,
		shipsOnline: true,
		createdAt: '2026-01-01T00:00:00.000Z',
		...over,
	}) as Location;
const setup = saleTaxSetup({
	locations: [
		location({}),
		location({ id: 'mumbai', stateCode: '27', gstRegistrationId: 'g-mh', createdAt: '2026-02-01T00:00:00.000Z' }),
		location({ id: 'puri', stateCode: '21', createdAt: '2026-03-01T00:00:00.000Z' }),
	],
	registrations: [
		registration({ lut: { arn: 'AD190326000001X', validTill: '2027-03-31' } }),
		// Regular until March 2026, under composition from April.
		registration({
			id: 'g-mh',
			gstin: 'MH-GSTIN',
			stateCode: '27',
			terms: [terms('composition', '2026-04-01'), terms('regular', '2020-04-01')],
		}),
	],
	shopGstin: ' WB-GSTIN ',
	shipping: { abroadPolicy: 'standardExport', homeCountry: 'IN' },
});
const to = (countryCode: string, shipsFromLocationId: string | null = null) =>
	({ shipsFromLocationId, addresses: { delivery: { countryCode, country: countryCode } } }) as never;

describe('which registration a sale is billed under', () => {
	it('takes the location’s own link, else the home registration, in its State or not', () => {
		expect(setup.registrationAt('mumbai')).toMatchObject({ id: 'g-mh' });
		expect(setup.registrationAt('kolkata')).toMatchObject({ id: 'g-wb' });
		expect(setup.registrationAt('puri')).toMatchObject({ id: 'g-wb' });
		// An order with no place yet leaves from the oldest warehouse that ships online orders.
		expect(setup.registrationAt(null)).toMatchObject({ id: 'g-wb' });
	});

	it('answers none before the shop has a GSTIN, and such a sale is read at the rate list', () => {
		const none = saleTaxSetup({ locations: [], registrations: [], shopGstin: null, shipping: null });
		expect(none.registrationAt('kolkata')).toBeNull();
		expect(chargesNoGst(to('US'), {}, '2026-11-28', none)).toBe(false);
	});
});

describe('a sale whose invoice charges no GST', () => {
	it('is any sale of a seller under composition, from the day it took it up', () => {
		expect(chargesNoGst(to('IN', 'mumbai'), {}, '2026-03-31', setup)).toBe(false);
		expect(chargesNoGst(to('IN', 'mumbai'), {}, '2026-04-01', setup)).toBe(true);
		// The piece itself leaves from there, whatever the order's main place.
		expect(chargesNoGst(to('IN', 'kolkata'), { fromLocationId: 'mumbai' }, '2026-04-01', setup)).toBe(true);
	});

	it('is a sale going abroad under a letter of undertaking in force, and never one at home', () => {
		expect(chargesNoGst(to('US'), {}, '2027-03-31', setup)).toBe(true);
		expect(chargesNoGst(to('US'), {}, '2027-04-01', setup)).toBe(false);
		expect(chargesNoGst(to('IN'), {}, '2026-11-28', setup)).toBe(false);
		// A counter sale has no delivery address.
		expect(chargesNoGst({ shipsFromLocationId: 'kolkata' }, {}, '2026-11-28', setup)).toBe(false);
	});

	it('is no sale abroad while export is off, or before the shipping settings are saved', () => {
		const off = { ...setup, shipping: { abroadPolicy: 'exportOffIndianInvoice', homeCountry: 'IN' } as const };
		expect(chargesNoGst(to('US'), {}, '2026-11-28', off)).toBe(false);
		expect(chargesNoGst(to('US'), {}, '2026-11-28', { ...setup, shipping: null })).toBe(false);
	});
});
