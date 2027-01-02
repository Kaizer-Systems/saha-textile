import { TestBed } from '@angular/core/testing';

import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { NEVER, type Observable, of, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LocationsGateway } from '@core/locations/locations.gateway';

import { injectLocationReach, orderLocations } from './location-reach';

/** Where the signed-in person works, and where they can only look (Users and Roles round 3). */

const place = (id: string) => ({ id, name: `${id} shop`, shortCode: id.slice(0, 3).toUpperCase() });
const chipOf = (patch: Record<string, unknown> = {}) => ({
	current: null,
	choices: [place('barasat')],
	lookOnly: [place('madhyamgram')],
	elsewhere: [place('salt-lake')],
	maySeeAll: false,
	...patch,
});

function reading(answer: () => Observable<unknown>) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 0 } } })),
			{ provide: LocationsGateway, useValue: { chip: answer } },
		],
	});
	return TestBed.runInInjectionContext(() => injectLocationReach());
}

async function reach(chip: Record<string, unknown> | null = chipOf()) {
	const signedIn = reading(() => (chip ? of(chip) : NEVER));
	if (chip) await vi.waitFor(() => expect(signedIn.ready()).toBe(true));
	return signedIn;
}

describe('an order’s own locations', () => {
	it('names where it ships from, then each line’s own, each once', () => {
		expect(orderLocations(null)).toEqual([]);
		expect(orderLocations(undefined)).toEqual([]);
		expect(orderLocations({ lines: [{}, { fromLocationId: null }] })).toEqual([]);
		expect(
			orderLocations({
				shipsFromLocationId: 'barasat',
				lines: [
					{ fromLocationId: 'barasat' },
					{ fromLocationId: 'madhyamgram' },
					{ fromLocationId: 'madhyamgram' },
				],
			}),
		).toEqual(['barasat', 'madhyamgram']);
	});
});

describe('where the signed-in person works', () => {
	it('greys nothing and names nobody’s shop before the server has answered', async () => {
		const r = await reach(null);
		expect([r.ready(), r.worksAt(), r.looksAt(), r.current(), r.startAt()]).toEqual([false, [], [], null, null]);
		expect([r.mustPick(), r.seesEvery(), r.everyOpen()]).toEqual([false, true, []]);
		expect(r.lookOnly('madhyamgram')).toBe(false);
	});

	it('says the answer couldn’t be read only once every try of it has failed', async () => {
		const waiting = await reach(null);
		expect([waiting.ready(), waiting.failed()]).toEqual([false, false]);
		const tries: Subject<unknown>[] = [];
		const r = reading(() => {
			tries.push(new Subject());
			return tries.at(-1)!;
		});
		await vi.waitFor(() => expect(tries).toHaveLength(1));
		tries[0]!.error(new Error('down'));
		await vi.waitFor(() => expect(tries).toHaveLength(2));
		expect([r.ready(), r.failed()]).toEqual([false, false]);
		tries[1]!.error(new Error('down'));
		await vi.waitFor(() => expect(r.failed()).toBe(true));
		expect(r.ready()).toBe(false);
		expect((await reach()).failed()).toBe(false);
	});

	it('refuses a record none of whose locations is one they work at', async () => {
		const r = await reach();
		expect([r.lookOnly('barasat'), r.lookOnly('madhyamgram')]).toEqual([false, true]);
		// A split order: working at one of its locations is enough, unless the change touches every part.
		expect(r.lookOnly(['madhyamgram', 'barasat'])).toBe(false);
		expect(r.lookOnly(['madhyamgram', 'barasat'], 'actEvery')).toBe(true);
		expect(r.lookOnly(['barasat', 'barasat'], 'actEvery')).toBe(false);
		// No location yet: anyone who works somewhere.
		for (const none of [null, undefined, [], [null]]) expect(r.lookOnly(none)).toBe(false);
	});

	it('refuses a record with no location to someone who works nowhere', async () => {
		const r = await reach(chipOf({ choices: [], lookOnly: undefined }));
		expect([r.lookOnly(null), r.looksAt(), r.startAt()]).toEqual([true, [], null]);
	});

	it('never stops an Administrator, on a switched-off location included', async () => {
		const r = await reach(chipOf({ choices: [], lookOnly: [], elsewhere: [], maySeeAll: true }));
		expect([r.lookOnly('closed-shop'), r.lookOnly(null), r.lookOnly(['a', 'b'], 'actEvery')]).toEqual([
			false,
			false,
			false,
		]);
		expect(r.seesEvery()).toBe(true);
	});

	it('starts a new record at the pill’s location, else at the only one they work at', async () => {
		const only = await reach();
		expect([only.startAt(), only.mustPick()]).toEqual(['barasat', false]);
		const two = { choices: [place('barasat'), place('salt-lake')] };
		const all = await reach(chipOf(two));
		expect([all.startAt(), all.mustPick()]).toEqual([null, true]);
		const picked = await reach(chipOf({ ...two, current: place('salt-lake') }));
		expect([picked.startAt(), picked.current()?.id]).toEqual(['salt-lake', 'salt-lake']);
		// The pill on a look-only location never starts a record there.
		expect((await reach(chipOf({ ...two, current: place('madhyamgram') }))).startAt()).toBeNull();
	});

	it('names a location of theirs, and knows whether they see every open one', async () => {
		const r = await reach();
		expect([r.nameOf('barasat'), r.nameOf('madhyamgram'), r.nameOf('salt-lake'), r.nameOf(null)]).toEqual([
			'barasat shop',
			'madhyamgram shop',
			'',
			'',
		]);
		expect([r.seesEvery(), r.everyOpen()]).toEqual([false, ['barasat', 'madhyamgram', 'salt-lake']]);
		const every = await reach(chipOf({ lookOnly: undefined, elsewhere: undefined }));
		expect([every.seesEvery(), every.everyOpen()]).toEqual([true, ['barasat']]);
	});
});
