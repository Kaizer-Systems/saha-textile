import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';

import { injectGiver } from './giver';

/** The signed-in person as a giver of access (Users and Roles, the grant rules). */

const LOCATIONS = [
	{ id: 'loc_1', active: true },
	{ id: 'loc_2', active: true },
	{ id: 'loc_shut', active: false },
];

async function giverOf(options: {
	user?: { id: string; role: string } | null;
	permissions?: string[];
	administrator?: boolean;
	places?: object | 'down';
}) {
	const locations = {
		list: vi.fn(() => of(LOCATIONS)),
		adminUserLocations: vi.fn((_id: string) =>
			options.places === 'down' ? throwError(() => new Error('down')) : of(options.places ?? {}),
		),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: LocationsGateway, useValue: locations },
			{
				provide: AuthStore,
				useValue: {
					user: () => (options.user === undefined ? { id: 'me', role: 'staff' } : options.user),
					permissions: () => options.permissions ?? ['setting.index'],
					administrator: () => options.administrator ?? false,
				},
			},
		],
	});
	const giver = TestBed.runInInjectionContext(() => injectGiver());
	const first = giver();
	for (let i = 0; i < 5; i += 1) {
		TestBed.tick();
		await new Promise((done) => setTimeout(done, 5));
	}
	return { first, giver: giver(), locations };
}

describe('the signed-in person as a giver', () => {
	it('is ready once their own locations are read, reaching only the open ones they are marked at', async () => {
		const { first, giver, locations } = await giverOf({
			places: { worksAt: ['loc_1', 'loc_shut'], looksAt: ['loc_2'], everyPlace: 'none' },
		});
		expect(first).toEqual({
			userId: 'me',
			administrator: false,
			level: 'staff',
			permissions: ['setting.index'],
			reach: null,
			ready: false,
		});
		expect(locations.adminUserLocations).toHaveBeenCalledWith('me');
		expect(giver.ready).toBe(true);
		expect(giver.reach).toEqual({
			see: { every: false, ids: ['loc_1', 'loc_2'] },
			act: { every: false, ids: ['loc_1'] },
		});
	});

	it('takes an Administrator from the sign-in answer, not from the level a Store manager shares', async () => {
		const places = { worksAt: ['loc_1'], looksAt: [], everyPlace: 'none' };
		const manager = await giverOf({ user: { id: 'me', role: 'admin' }, places });
		expect(manager.giver).toMatchObject({ level: 'admin', administrator: false });
		expect(manager.giver.reach?.act).toEqual({ every: false, ids: ['loc_1'] });
		const administrator = await giverOf({ user: { id: 'me', role: 'admin' }, administrator: true, places });
		expect(administrator.giver.administrator).toBe(true);
		expect(administrator.giver.reach).toEqual({ see: { every: true }, act: { every: true } });
	});

	it('asks for no locations, and waits for none, without "See Settings pages"', async () => {
		const { first, giver, locations } = await giverOf({ permissions: ['admin_user_role.assign'] });
		expect(first.ready).toBe(true);
		expect(giver).toMatchObject({ reach: null, ready: true, permissions: ['admin_user_role.assign'] });
		expect(locations.list).not.toHaveBeenCalled();
		expect(locations.adminUserLocations).not.toHaveBeenCalled();
	});

	it('is nobody before someone is signed in, and never ready while the locations cannot be read', async () => {
		const nobody = await giverOf({ user: null });
		expect(nobody.giver).toMatchObject({ userId: '', level: 'staff', reach: null, ready: false });
		expect(nobody.locations.adminUserLocations).not.toHaveBeenCalled();
		const down = await giverOf({ places: 'down' });
		expect(down.giver).toMatchObject({ reach: null, ready: false });
	});
});
