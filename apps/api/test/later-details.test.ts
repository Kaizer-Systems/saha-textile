import type { Location, LocationPlace } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { LATER_DETAILS_EVERY_MS, LATER_DETAILS_LEASE_MS, LaterDetailsJob } from '../src/locations/later-details.job';
import { LocationsService } from '../src/locations/locations.service';
import { TIMED_JOB_WORDS } from '../src/ops/timed-job-words';
import { clusterHarness } from './cluster-harness';

/** A name typed ahead holds by itself from its day; the ledgers of the location's cash boxes follow it then. */
const STEP = { step: 1 };
const named = (name: string, from: string | null = null) => ({ name, from }) as LocationPlace;
const place = (id: string, name: string, places?: LocationPlace[]) => ({ id, name, places }) as Location;
const box = (id: string, locationId: string) => ({
	...{ id, name: 'Till', ledgerId: `led_${id}`, active: true },
	locationId,
});
const ledger = (id: string, name: string) => ({ id: `led_${id}`, name, active: true, updatedAt: '2026-12-01' });

function setup(given: { wired?: boolean; gone?: boolean } = {}) {
	const moved = place('loc_1', 'Gariahat Market', [named('Gariahat'), named('Gariahat Market', '2027-01-15')]);
	const rows = [moved, place('loc_2', 'Barasat', [named('Barasat')]), place('loc_3', 'Howrah')];
	const ledgers = [ledger('a', 'Till · Gariahat'), ledger('b', 'Till · Barasat'), ledger('c', 'My own name')];
	const changeLedger = vi.fn(async (next: { id: string; name: string }, ..._rest: unknown[]) => {
		const at = ledgers.findIndex(({ id }) => id === next.id);
		ledgers[at] = { ...(ledgers[at] as (typeof ledgers)[number]), name: next.name };
	});
	const cash = {
		takeTurns: vi.fn(async () => undefined),
		boxes: async () => [box('a', 'loc_1'), box('b', 'loc_2'), box('c', 'loc_1')],
	};
	const books = {
		changeLedger,
		ledgersOf: async (ids: readonly string[]) => ledgers.filter(({ id }) => ids.includes(id)),
	};
	const steps = { withTransaction: vi.fn(async (work: (context: object) => Promise<unknown>) => work(STEP)) };
	const none = null as never;
	const service = new LocationsService(
		{
			list: async () => rows,
			get: async (id: string) => (given.gone ? null : rows.find((r) => r.id === id)),
		} as never,
		...([none, none, none, none, none, none] as const),
		cash as never,
		...([none, none, none, none, none, none] as const),
		undefined,
		given.wired === false ? null : (steps as never),
		books as never,
	);
	return { service, cash, changeLedger, steps };
}

describe('a location’s name on the day it begins', () => {
	it('reaches the ledger its box named, in one step, and no other', async () => {
		const { service, cash, changeLedger, steps } = setup();
		expect(await service.followNamesOnTheirDay()).toBe(
			'The cash boxes’ ledgers carry the new name of Gariahat Market',
		);
		// Only the location that was given another name is looked at.
		expect(steps.withTransaction).toHaveBeenCalledTimes(1);
		expect(cash.takeTurns).toHaveBeenCalledWith(['place-name:loc_1'], null, STEP);
		expect(changeLedger.mock.calls).toEqual([
			[
				expect.objectContaining({ id: 'led_a', name: 'Till · Gariahat Market', updatedBy: null }),
				'2026-12-01',
				STEP,
			],
		]);
		expect(await service.followNamesOnTheirDay()).toBeUndefined();
		expect([cash.takeTurns.mock.calls.length, changeLedger.mock.calls.length]).toEqual([1, 1]);
	});

	it('changes nothing for a location that is gone, or in a service made by hand without the books', async () => {
		for (const given of [{ gone: true }, { wired: false }]) {
			const { service, changeLedger } = setup(given);
			expect(await service.followNamesOnTheirDay()).toBeUndefined();
			expect(changeLedger).not.toHaveBeenCalled();
		}
	});

	it('goes on past one that can’t be followed, and its round counts as failed', async () => {
		const { service, steps, changeLedger } = setup();
		steps.withTransaction.mockRejectedValueOnce('no answer').mockRejectedValueOnce(new Error('the server stopped'));
		await expect(service.followNamesOnTheirDay()).rejects.toThrow(/^not followed: Gariahat Market \(no answer\)$/);
		await expect(service.followNamesOnTheirDay()).rejects.toThrow('Gariahat Market (the server stopped)');
		expect(changeLedger).not.toHaveBeenCalled();
		expect(await service.followNamesOnTheirDay()).toContain('Gariahat Market');
	});

	it('is a timed job with words of its own, in one copy at a time', async () => {
		const followNamesOnTheirDay = vi.fn(async () => 'followed');
		const { jobs } = clusterHarness();
		new LaterDetailsJob({ followNamesOnTheirDay }, jobs).onModuleInit();
		expect(await jobs.poll('details-on-their-day')).toBe('ran');
		expect(followNamesOnTheirDay).toHaveBeenCalledTimes(1);
		expect(LATER_DETAILS_LEASE_MS).toBeLessThan(LATER_DETAILS_EVERY_MS);
		expect(TIMED_JOB_WORDS['details-on-their-day']?.title).toBeTruthy();
		// Outside the API app there is no timed job to register.
		new LaterDetailsJob({ followNamesOnTheirDay }).onModuleInit();
	});
});
