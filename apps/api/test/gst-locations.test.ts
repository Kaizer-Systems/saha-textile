import { describe, expect, it, vi } from 'vitest';

import { GstLocations } from '../src/gst/gst-locations';
import { GstModule } from '../src/gst/gst.module';

/** Audit V-02: one rule for which registration a location's business falls under (`GstLocations`). */

const LOCATIONS = [
	{
		id: 'loc_barasat',
		active: true,
		warehouse: true,
		shipsOnline: true,
		createdAt: '2025-04-01',
		stateCode: '19',
		gstRegistrationId: 'reg_wb',
	},
	{
		id: 'loc_hindustan_park',
		active: true,
		warehouse: true,
		shipsOnline: false,
		createdAt: '2025-04-02',
		stateCode: '19',
		gstRegistrationId: null,
	},
	{
		id: 'loc_agartala',
		active: true,
		warehouse: true,
		shipsOnline: false,
		createdAt: '2025-04-03',
		stateCode: '16',
		gstRegistrationId: 'reg_tr',
	},
];
const REGISTRATIONS: Record<string, unknown> = {
	reg_wb: { id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', stateCode: '19' },
	reg_tr: { id: 'reg_tr', gstin: '16DBYPS6736R1Z5', stateCode: '16' },
};

function build(options: { locations?: unknown[]; gstin?: string | null; byGstin?: unknown } = {}) {
	const company = {
		findRegistrationByGstin: vi.fn(async (_gstin: string) =>
			options.byGstin === undefined ? REGISTRATIONS['reg_wb'] : options.byGstin,
		),
	};
	const places = new GstLocations(
		{ list: async () => options.locations ?? LOCATIONS } as never,
		{ get: async () => (options.gstin === undefined ? null : { gstin: options.gstin }) } as never,
		company as never,
	);
	return { places, company };
}

describe('a GSTIN’s locations (audit V-02)', () => {
	it('puts a store with no link in the home GSTIN’s State under it: the registration of Shop details’ GSTIN', async () => {
		const { places, company } = build({ gstin: ' 19DBYPS6736R1ZZ ' });
		const wb = await places.under('reg_wb');
		expect(company.findRegistrationByGstin).toHaveBeenCalledWith('19DBYPS6736R1ZZ');
		expect(wb.home).toEqual({ id: 'reg_wb', stateCode: '19' });
		expect(wb.all).toBe(LOCATIONS);
		expect([...wb.here]).toEqual(['loc_barasat', 'loc_hindustan_park']);
		expect([...(await places.under('reg_tr')).here]).toEqual(['loc_agartala']);
	});

	it('has no home without Shop details, a GSTIN on them or a registration for it: only links count', async () => {
		for (const missing of [
			build(),
			build({ gstin: null }),
			build({ gstin: '' }),
			build({ gstin: '19DBYPS6736R1ZZ', byGstin: null }),
		]) {
			const wb = await missing.places.under('reg_wb');
			expect(wb.home).toBeNull();
			expect([...wb.here]).toEqual(['loc_barasat']);
		}
	});

	it('answers which registration one location’s business falls under: the resolver every part of the books uses', async () => {
		const { places } = build({ gstin: '19DBYPS6736R1ZZ' });
		expect(await places.registrationOf('loc_hindustan_park')).toBe('reg_wb');
		expect(await places.registrationOf('loc_agartala')).toBe('reg_tr');
		expect(await places.registrationOf('loc_gone')).toBeNull();
		// A store in another State with no registration of its own falls under none.
		const guwahati = { ...LOCATIONS[1], id: 'loc_guwahati', stateCode: '18' };
		const more = build({ gstin: '19DBYPS6736R1ZZ', locations: [...LOCATIONS, guwahati] });
		expect(await more.places.registrationOf('loc_guwahati')).toBeNull();
	});

	it('names the registration a location’s documents are numbered under: its own, else the home registration', async () => {
		const guwahati = { ...LOCATIONS[1], id: 'loc_guwahati', stateCode: '18' };
		const { places } = build({ gstin: '19DBYPS6736R1ZZ', locations: [...LOCATIONS, guwahati] });
		expect(await places.registrationIdAt('loc_agartala')).toBe('reg_tr');
		expect(await places.registrationIdAt('loc_hindustan_park')).toBe('reg_wb');
		// Until the owner decides V-02, a store in another State with no registration of its own, and a location no
		// longer listed, take the home registration's series too.
		expect(await places.registrationIdAt('loc_guwahati')).toBe('reg_wb');
		expect(await places.registrationIdAt('loc_gone')).toBe('reg_wb');
		// Without a home registration only a location's own link counts.
		const bare = build();
		expect(await bare.places.registrationIdAt('loc_agartala')).toBe('reg_tr');
		expect(await bare.places.registrationIdAt('loc_hindustan_park')).toBeNull();
	});

	it('is provided and exported by the GST module', () => {
		expect(Reflect.getMetadata('providers', GstModule)).toContain(GstLocations);
		expect(Reflect.getMetadata('exports', GstModule)).toContain(GstLocations);
	});
});
