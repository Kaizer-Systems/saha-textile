import { describe, expect, it, vi } from 'vitest';

import { GstLocations } from '../src/gst/gst-locations';
import { GstModule } from '../src/gst/gst.module';

/** Audit V-02: the GST returns read a GSTIN's locations by the rule its sales and transfers follow. */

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
		getRegistration: vi.fn(async (id: string) => REGISTRATIONS[id] ?? null),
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
	it('puts a store with no link in the home GSTIN’s State under it: the default stock location’s, by id', async () => {
		const { places, company } = build({ gstin: '16DBYPS6736R1Z5' });
		const wb = await places.under('reg_wb');
		// The stock location's link wins over Shop details' GSTIN text (audit 2 B-05).
		expect(company.getRegistration).toHaveBeenCalledWith('reg_wb');
		expect(company.findRegistrationByGstin).not.toHaveBeenCalled();
		expect(wb.home).toEqual({ id: 'reg_wb', stateCode: '19' });
		expect(wb.all).toBe(LOCATIONS);
		expect([...wb.here]).toEqual(['loc_barasat', 'loc_hindustan_park']);
		expect([...(await places.under('reg_tr')).here]).toEqual(['loc_agartala']);
	});

	it('falls back to the GSTIN on Shop details when the stock location has no link', async () => {
		const unlinked = LOCATIONS.map((l) => (l.id === 'loc_barasat' ? { ...l, gstRegistrationId: null } : l));
		const { places, company } = build({ locations: unlinked, gstin: ' 19DBYPS6736R1ZZ ' });
		expect([...(await places.under('reg_wb')).here]).toEqual(['loc_barasat', 'loc_hindustan_park']);
		expect(company.findRegistrationByGstin).toHaveBeenCalledWith('19DBYPS6736R1ZZ');
		// Without Shop details, a GSTIN on them, or a registration for it, only links count.
		for (const missing of [
			build({ locations: unlinked }),
			build({ locations: unlinked, gstin: null }),
			build({ locations: unlinked, gstin: '' }),
			build({ locations: unlinked, gstin: '19DBYPS6736R1ZZ', byGstin: null }),
			build({ locations: [] }),
		]) {
			const wb = await missing.places.under('reg_wb');
			expect(wb.home).toBeNull();
		}
		// A stock location linked to a registration no longer found: no home either.
		const gone = build({ locations: [{ ...LOCATIONS[0], gstRegistrationId: 'reg_gone' }] });
		expect((await gone.places.under('reg_wb')).home).toBeNull();
	});

	it('is provided by the GST module', () => {
		expect(Reflect.getMetadata('providers', GstModule)).toContain(GstLocations);
	});
});
