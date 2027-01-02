import { describe, expect, it, vi } from 'vitest';

import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { inSteps } from './steps';

/**
 * Brief 26 B13: whose stores attendance shows is worked out as every other screen works it out (the locations'
 * scope): a super admin with no saved location access sees every store instead of being refused. Without the
 * locations' scope, a person's saved access decides it as before; nobody signed in has no store.
 */

const status = (error: unknown) => (error as { status?: number }).status;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;

const LOCATIONS = [
	{ id: 'loc_bar', name: 'Barasat store', active: true },
	{ id: 'loc_salt', name: 'Salt Lake store', active: true },
	{ id: 'loc_old', name: 'Old godown', active: false },
];
/** The owner (Administrator role) never had location access saved. */
const owner = { userId: 'adm_owner', permissions: ['attendance.index'] } as never;

function build(options: { reach?: { all: boolean; ids: string[] } | null; access?: unknown } = {}) {
	const days = { pending: vi.fn(async (_stores: readonly string[] | null) => []) };
	const locations = {
		adminUserLocations: vi.fn(async (_userId: string) => options.access ?? null),
		list: async () => LOCATIONS,
	};
	const reach = options.reach ? { scope: vi.fn(async (_principal: unknown) => options.reach) } : null;
	const service = new AttendanceDaysService(
		days as never,
		{ list: async () => [] } as never,
		locations as never,
		{} as never,
		{ get: async () => null } as never,
		{} as never,
		inSteps,
		null,
		null,
		null,
		reach as never,
	);
	return { service, days, locations, reach };
}

describe('the stores attendance shows, by the locations’ scope (B13)', () => {
	it('are every store for someone who sees them all, with no saved access needed', async () => {
		const { service, days, locations, reach } = build({ reach: { all: true, ids: [] } });
		await service.pending(owner);
		expect(days.pending).toHaveBeenCalledWith(null);
		expect((await service.stores(owner)).map((s) => s.id)).toEqual(['loc_bar', 'loc_salt']);
		expect(reach?.scope).toHaveBeenCalledWith(owner);
		expect(locations.adminUserLocations).not.toHaveBeenCalled();
		// Past the store check: only the missing permission stops the upload now.
		const refused = await service
			.biometric(owner, { locationId: 'loc_bar' } as never)
			.catch((e: unknown) => [status(e), code(e)]);
		expect(refused).toEqual([403, 'attendance_biometric_needs_edit']);
	});

	it('are the stores in their charge otherwise', async () => {
		const ids = ['loc_salt'];
		const { service, days } = build({ reach: { all: false, ids } });
		await service.pending(owner);
		expect(days.pending).toHaveBeenCalledWith(['loc_salt']);
		expect(days.pending.mock.calls[0]?.[0]).not.toBe(ids);
		expect((await service.stores(owner)).map((s) => s.id)).toEqual(['loc_salt']);
		const refused = await service
			.biometric(owner, { locationId: 'loc_bar' } as never)
			.catch((e: unknown) => [status(e), code(e)]);
		expect(refused).toEqual([403, 'attendance_not_your_store']);
	});

	it('are none for nobody signed in, without asking the locations', async () => {
		const { service, days, reach } = build({ reach: { all: true, ids: [] } });
		await service.pending(undefined);
		expect(days.pending).toHaveBeenCalledWith([]);
		expect(reach?.scope).not.toHaveBeenCalled();
	});
});

describe('the stores attendance shows, without the locations’ scope (B13)', () => {
	it('follow the saved access: all, the stores worked at, or none', async () => {
		const scoped = async (access: unknown) => {
			const { service, days } = build({ access });
			await service.pending(owner);
			return days.pending.mock.calls[0]?.[0];
		};
		expect(await scoped({ maySeeAll: true, worksAt: [] })).toBeNull();
		expect(await scoped({ maySeeAll: false, worksAt: ['loc_bar'] })).toEqual(['loc_bar']);
		expect(await scoped({ maySeeAll: false })).toEqual([]);
		expect(await scoped(null)).toEqual([]);
		// The owner with nothing saved is refused here: the gap the locations' scope closes.
		const refused = await build()
			.service.biometric(owner, { locationId: 'loc_bar' } as never)
			.catch((e: unknown) => [status(e), code(e)]);
		expect(refused).toEqual([403, 'attendance_not_your_store']);
	});

	it('are none for nobody signed in', async () => {
		const { service, days, locations } = build();
		await service.pending(undefined);
		expect(days.pending).toHaveBeenCalledWith([]);
		expect(locations.adminUserLocations).not.toHaveBeenCalled();
	});
});
