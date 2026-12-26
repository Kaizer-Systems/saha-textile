import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BrandGateway } from '@core/brand/brand.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { MenuStore } from '@core/state/menu.store';
import { NavService } from '@data-access/services/nav.service';

import { Sidebar } from './sidebar';

import type { IMenu } from '@data-access/interfaces/menu.interface';

/**
 * Users and Roles round 3: a page of whole-company figures is listed only for someone who sees every location, and a
 * group is listed while one of its pages is.
 */

const ALL: IMenu = { id: 1, title: 'overview', path: '/insights/overview', every_location: true };
const ONE: IMenu = { id: 2, title: 'stock', path: '/stock' };
const pill = (over: object) => ({
	current: null,
	choices: [{ id: 'loc_a' }],
	elsewhere: [],
	maySeeAll: false,
	...over,
});

async function render(chip: object | null) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: LocationsGateway, useValue: { chip: () => (chip ? of(chip) : NEVER) } },
			{ provide: BrandGateway, useValue: { brand: vi.fn(() => NEVER), current: vi.fn(() => NEVER) } },
			{ provide: NavService, useValue: { collapseSidebar: false } },
			{ provide: Router, useValue: { events: NEVER } },
			{ provide: MenuStore, useValue: { menu: signal([]) } },
			{ provide: AuthStore, useValue: { permissions: signal([]) } },
		],
	});
	TestBed.overrideComponent(Sidebar, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(Sidebar);
	for (let i = 0; i < 3; i += 1) {
		fixture.detectChanges();
		await new Promise((done) => setTimeout(done, 0));
	}
	const { withinReach } = fixture.componentInstance;
	return (menu: IMenu) => withinReach.call(fixture.componentInstance, menu);
}

describe('the menu’s pages of whole-company figures', () => {
	it('are left out, with a group of nothing else, for someone with no access to a location', async () => {
		const listed = await render(pill({ elsewhere: [{ id: 'loc_b' }] }));
		expect([listed(ONE), listed(ALL)]).toEqual([true, false]);
		expect(listed({ id: 3, title: 'insights', children: [ALL] })).toBe(false);
		expect(listed({ id: 4, title: 'mixed', children: [ALL, ONE] })).toBe(true);
		// An empty list of children is a page of its own.
		expect(listed({ ...ALL, children: [] })).toBe(false);
	});

	it('are listed for someone who sees every location, and until the answer is known', async () => {
		for (const chip of [pill({}), pill({ elsewhere: [{ id: 'loc_b' }], maySeeAll: true }), null])
			expect((await render(chip))(ALL)).toBe(true);
	});
});
