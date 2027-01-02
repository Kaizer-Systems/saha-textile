import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';

import { PersonPlaces, type PlacesDraft } from './person-places';

import type { SignedInGiver } from '@core/admin-users/giver';

/** A person's locations (Users and Roles round 3): Works here, Can only look, or no access, and what a giver may give. */

const LOCATIONS = [
	{ id: 'bar', name: 'Test shop', active: true },
	{ id: 'mad', name: 'Second shop', active: true },
	{ id: 'god', name: 'Third shop', active: true },
	{ id: 'old', name: 'Closed shop', active: false },
];
const saved = (over: object = {}) => ({
	worksAt: ['bar'],
	looksAt: ['mad'],
	homeLocationId: null,
	everyPlace: 'none',
	updatedAt: '2026-12-30T06:00:00.000Z',
	...over,
});
const giver = (over: Partial<SignedInGiver> = {}): SignedInGiver => ({
	userId: 'me',
	administrator: true,
	level: 'admin',
	permissions: [],
	reach: null,
	ready: true,
	...over,
});
/** A giver who works at `act` and sees `see` as well. */
const reaching = (act: string[], see: string[] = act): SignedInGiver =>
	giver({
		administrator: false,
		level: 'staff',
		reach: { act: { every: false, ids: act }, see: { every: false, ids: see } },
	});

async function open(
	options: {
		userId?: string;
		saved?: object;
		giver?: SignedInGiver;
		permissions?: string[];
	} = {},
) {
	const gateway = {
		list: vi.fn(() => of(LOCATIONS)),
		adminUserLocations: vi.fn((_id: string) => of(options.saved ?? saved())),
	};
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const refreshed = vi.spyOn(client, 'invalidateQueries');
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(client),
			{ provide: LocationsGateway, useValue: gateway },
			{
				provide: AuthStore,
				useValue: { permissions: () => options.permissions ?? ['setting.index', 'location.edit'] },
			},
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, string>) =>
						params ? `${key}(${Object.values(params).join('|')})` : key,
				},
			},
		],
	});
	TestBed.overrideComponent(PersonPlaces, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(PersonPlaces);
	const told: PlacesDraft[] = [];
	fixture.componentInstance.changed.subscribe((draft) => told.push(draft));
	fixture.componentRef.setInput('giver', options.giver ?? giver());
	if (options.userId !== undefined) fixture.componentRef.setInput('userId', options.userId);
	const settle = async () => {
		for (let i = 0; i < 5; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
	};
	await settle();
	return { c: fixture.componentInstance, gateway, refreshed, told, settle };
}

describe('the locations of someone already here', () => {
	it('shows what the server holds, the open locations only, and home on the first they work at', async () => {
		const { c, gateway, told } = await open({ userId: 'u1' });
		expect(gateway.adminUserLocations).toHaveBeenCalledWith('u1');
		expect(c.active().map((l) => l.id)).toEqual(['bar', 'mad', 'god']);
		expect(['bar', 'mad', 'god'].map((id) => c.markOf(id))).toEqual(['work', 'look', 'none']);
		expect(c.homeLocationId()).toBe('bar');
		// Home shown on the first worked-at location is what the server means by none: nothing to save.
		expect(c.dirty()).toBe(false);
		expect(told.at(-1)).toEqual({ worksAt: ['bar'], looksAt: ['mad'], homeLocationId: 'bar', everyPlace: 'none' });
	});

	it('reads a row from before round 3: no look-only list, and "may see all" as works at every location', async () => {
		const { c } = await open({
			userId: 'u1',
			saved: { worksAt: ['mad', 'bar'], homeLocationId: 'bar', maySeeAll: true },
		});
		expect(c.everyPlace()).toBe('work');
		expect(c.looksAt()).toEqual([]);
		expect(c.homeLocationId()).toBe('bar');
		expect(c.dirty()).toBe(false);
	});

	it('counts any change as one to save: a mark, a look, home, or how far they reach; order alone is none', async () => {
		const { c } = await open({ userId: 'u1', saved: saved({ worksAt: ['bar', 'god'], homeLocationId: 'bar' }) });
		c.worksAt.set(['god', 'bar']);
		expect(c.dirty()).toBe(false);
		c.home('god');
		expect([c.homeLocationId(), c.dirty()]).toEqual(['god', true]);
		c.home('bar');
		c.answer('look');
		expect(c.dirty()).toBe(true);
		c.answer('none');
		expect(c.dirty()).toBe(false);
		c.mark('mad', 'none');
		expect(c.dirty()).toBe(true);
		c.mark('mad', 'work');
		expect(c.dirty()).toBe(true);
	});

	it('has nothing to save for someone who only looks, or has no location at all', async () => {
		const looker = await open({ userId: 'u1', saved: saved({ worksAt: [] }) });
		expect([looker.c.homeLocationId(), looker.c.dirty()]).toEqual([null, false]);
		const nowhere = await open({ userId: 'u1', saved: saved({ worksAt: [], looksAt: [] }) });
		expect([nowhere.c.dirty(), nowhere.c.toSave()]).toEqual([false, null]);
	});

	it('moves home to the first they still work at, and to none when there is no other', async () => {
		const { c } = await open({ userId: 'u1', saved: saved({ worksAt: ['bar', 'god'], homeLocationId: 'god' }) });
		c.mark('god', 'look');
		expect([c.markOf('god'), c.homeLocationId()]).toEqual(['look', 'bar']);
		// Home is only ever a Works here location.
		c.home('god');
		expect(c.homeLocationId()).toBe('bar');
		c.mark('bar', 'none');
		expect(c.homeLocationId()).toBeNull();
	});

	it('hands the page the marks alone with the copy they came from, and nothing when nothing was changed', async () => {
		const { c, refreshed } = await open({ userId: 'u1' });
		expect(c.toSave()).toBeNull();
		c.mark('god', 'work');
		const sending = c.toSave();
		expect(sending?.change).toEqual({
			worksAt: ['bar', 'god'],
			looksAt: ['mad'],
			homeLocationId: 'bar',
			everyPlace: 'none',
			expectedUpdatedAt: '2026-12-30T06:00:00.000Z',
		});
		// Read again only once the page says they were saved: a refused save asks for nothing.
		expect(refreshed).not.toHaveBeenCalled();
		await sending?.saved('2026-12-30T07:00:01.000Z');
		expect(refreshed).toHaveBeenCalledExactlyOnceWith({ queryKey: ['locations'] });
	});

	it('names the copy its marks came from: the page’s save goes on from the answer, somebody else’s change is not hidden', async () => {
		const later = (at: number) => `2026-12-30T07:00:0${at}.000Z`;
		const { c, gateway, settle } = await open({ userId: 'u1' });
		const named = () => c.toSave()?.change.expectedUpdatedAt;
		c.mark('god', 'work');
		gateway.adminUserLocations.mockReturnValue(of(saved({ worksAt: ['bar', 'god'], updatedAt: later(1) })));
		await c.toSave()?.saved(later(1));
		await settle();
		expect(c.toSave()).toBeNull();
		c.mark('mad', 'none');
		expect(named()).toBe(later(1));

		// Somebody else took a location away while a mark here waits to be saved: the mark stays, the old copy is named.
		c.mark('mad', 'work');
		gateway.adminUserLocations.mockReturnValue(of(saved({ worksAt: [], looksAt: [], updatedAt: later(2) })));
		await c.saved.refetch();
		await settle();
		expect([c.markOf('mad'), named()]).toEqual(['work', later(1)]);
	});

	it('goes on from its own save with a look-only mark that "looks at every location" covers', async () => {
		const { c, gateway, settle } = await open({ userId: 'u1' });
		c.answer('look');
		const sending = c.toSave();
		expect(sending?.change).toMatchObject({ looksAt: [], everyPlace: 'look' });
		const at = '2026-12-30T07:00:01.000Z';
		gateway.adminUserLocations.mockReturnValue(of(saved({ looksAt: [], everyPlace: 'look', updatedAt: at })));
		await sending?.saved(at);
		await settle();
		c.mark('god', 'work');
		expect(c.toSave()?.change.expectedUpdatedAt).toBe(at);
	});

	it('follows the locations as they are read again while nothing is marked', async () => {
		const { c, gateway, settle } = await open({ userId: 'u1' });
		gateway.adminUserLocations.mockReturnValue(
			of(saved({ worksAt: ['god'], updatedAt: '2026-12-30T08:00:00.000Z' })),
		);
		await c.saved.refetch();
		await settle();
		expect([c.markOf('bar'), c.markOf('god'), c.dirty()]).toEqual(['none', 'work', false]);
	});

	it('changes nothing for a reader who may not set locations, and reads none without See Settings', async () => {
		const reader = await open({ userId: 'u1', permissions: ['setting.index'] });
		reader.c.mark('god', 'work');
		reader.c.answer('look');
		reader.c.home('bar');
		reader.c.worksAt.set(['god']);
		expect(reader.c.everyPlace()).toBe('none');
		expect(reader.c.markOf('mad')).toBe('look');
		expect(reader.c.toSave()).toBeNull();
		const outside = await open({ userId: 'u1', permissions: ['location.edit'] });
		expect(outside.c.canEdit()).toBe(false);
		expect(outside.gateway.list).not.toHaveBeenCalled();
		expect(outside.c.active()).toEqual([]);
	});
});

describe('the locations of an invitation', () => {
	it('starts with none, asks for nobody’s, and keeps the draft for the page', async () => {
		const { c, gateway, told, settle } = await open();
		expect(gateway.adminUserLocations).not.toHaveBeenCalled();
		c.mark('mad', 'work');
		c.mark('bar', 'look');
		await settle();
		expect(c.write()).toEqual({ worksAt: ['mad'], looksAt: ['bar'], homeLocationId: 'mad', everyPlace: 'none' });
		expect(told.at(-1)).toEqual(c.draft());
		// Nobody to save it on yet: it travels with the invitation.
		expect(c.toSave()).toBeNull();
	});

	it('keeps no look-only marks beside "looks at every location"', async () => {
		const { c } = await open();
		c.mark('bar', 'look');
		c.answer('look');
		expect(c.write()).toMatchObject({ looksAt: [], everyPlace: 'look' });
		expect([c.looksOnly('bar'), c.looksOnly('god')]).toEqual([true, true]);
		c.mark('god', 'work');
		expect(c.looksOnly('god')).toBe(false);
		c.answer('none');
		expect([c.looksOnly('bar'), c.looksOnly('mad')]).toEqual([true, false]);
	});
});

describe('what a giver may give', () => {
	it('an Administrator gives every mark and every answer', async () => {
		const { c } = await open();
		expect([c.mayMark('god', 'work'), c.mayMark('god', 'look')]).toEqual([true, true]);
		expect([c.mayAnswer('work'), c.mayAnswer('look'), c.mayAnswer('none')]).toEqual([true, true, true]);
	});

	it('anyone else gives Works here where they work, and Can only look where they look', async () => {
		const { c } = await open({ giver: reaching(['bar'], ['bar', 'mad']) });
		expect(['bar', 'mad', 'god'].map((id) => c.mayMark(id, 'work'))).toEqual([true, false, false]);
		expect(['bar', 'mad', 'god'].map((id) => c.mayMark(id, 'look'))).toEqual([true, true, false]);
		c.mark('god', 'work');
		expect(c.markOf('god')).toBe('none');
		c.mark('mad', 'look');
		expect(c.markOf('mad')).toBe('look');
		// Taking access away is never held back.
		expect(c.mayMark('mad', 'none')).toBe(true);
		c.answer('work');
		c.answer('look');
		expect(c.everyPlace()).toBe('none');
	});

	it('nothing new before the giver’s own locations are read', async () => {
		const { c } = await open({ giver: giver({ administrator: false, reach: null }) });
		expect([c.mayMark('bar', 'work'), c.mayMark('bar', 'look')]).toEqual([false, false]);
		expect([c.mayAnswer('work'), c.mayAnswer('look')]).toEqual([false, false]);
	});

	it('what the person already has may stay or come back, beyond the giver’s own reach', async () => {
		const { c } = await open({ userId: 'u1', giver: reaching([]) });
		expect([c.mayMark('bar', 'work'), c.mayMark('mad', 'look')]).toEqual([true, true]);
		c.mark('bar', 'none');
		c.mark('mad', 'none');
		expect([c.mayMark('bar', 'work'), c.mayMark('bar', 'look')]).toEqual([true, true]);
		expect([c.mayMark('mad', 'work'), c.mayMark('mad', 'look')]).toEqual([false, true]);
	});

	it('"looks at every location" is given by someone who sees every one, or put back where it was', async () => {
		const seesAll = giver({
			administrator: false,
			reach: { see: { every: true }, act: { every: false, ids: ['bar'] } },
		});
		const invited = await open({ giver: seesAll });
		expect([invited.c.mayAnswer('look'), invited.c.mayAnswer('work')]).toEqual([true, false]);
		const looked = await open({ userId: 'u1', saved: saved({ everyPlace: 'look' }), giver: reaching(['bar']) });
		looked.c.answer('none');
		expect([looked.c.mayAnswer('look'), looked.c.mayAnswer('work')]).toEqual([true, false]);
		const worked = await open({ userId: 'u1', saved: saved({ everyPlace: 'work' }), giver: reaching(['bar']) });
		worked.c.answer('none');
		expect([worked.c.mayAnswer('look'), worked.c.mayAnswer('work')]).toEqual([true, true]);
	});
});

describe('what the person will see, in words', () => {
	it('names where they work and look, or says every location', async () => {
		const { c } = await open();
		expect(c.sees()).toBe('ur_loc_sees_none');
		c.mark('bar', 'work');
		c.mark('mad', 'work');
		expect(c.sees()).toBe('ur_loc_sees_works(Test shop, Second shop)');
		c.mark('god', 'look');
		expect(c.sees()).toBe('ur_loc_sees_works_and_looks(Test shop, Second shop|Third shop)');
		c.answer('look');
		expect(c.sees()).toBe('ur_loc_sees_look_every_works(Test shop, Second shop)');
		c.mark('bar', 'none');
		c.mark('mad', 'none');
		expect(c.sees()).toBe('ur_loc_sees_look_every');
		c.answer('work');
		expect(c.sees()).toBe('ur_loc_sees_work_every');
		c.answer('none');
		expect(c.sees()).toBe('ur_loc_sees_looks(Third shop)');
	});

	it('leaves out a location that is closed or that the reader cannot see', async () => {
		const { c } = await open({ userId: 'u1', saved: saved({ worksAt: ['old', 'gone'], looksAt: ['old'] }) });
		expect(c.sees()).toBe('ur_loc_sees_none');
		// It is kept all the same, and sent back untouched.
		expect(c.write()).toMatchObject({ worksAt: ['old', 'gone'], looksAt: ['old'] });
	});
});
