import { InsightFilters, InsightPreset } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
	DEFAULT_DATES_KEY,
	FILTER_KEYS,
	type InsightDates,
	InsightsState,
	saveDates,
	savedDates,
	START_DATES,
} from './insights-state';

/** The filter bar (brief "The filter bar"): dates, compare, filters and what is left out, all in the address. */

/** A page address as a reader. */
const address = (query: Record<string, string>) => (key: string) => query[key] ?? null;

/** A storage holding one value under the default-dates key. */
function storageWith(raw: string | null): Storage {
	return { getItem: (key: string) => (key === DEFAULT_DATES_KEY ? raw : null) } as unknown as Storage;
}

describe('InsightsState', () => {
	it('narrows only the filter bar fields the contracts accept, less what is left out', () => {
		expect([...FILTER_KEYS].sort()).toEqual(
			Object.keys(InsightFilters.shape)
				.filter((key) => key !== 'exclude')
				.sort(),
		);
	});

	it('starts on the last 30 days against last year, with nothing narrowed', () => {
		const state = new InsightsState();
		expect(state.params()).toEqual({
			preset: 'last_30_days',
			from: null,
			to: null,
			season: null,
			compare: 'last_year',
			exclude: [],
		});
		expect(state.chips()).toEqual([]);
	});

	it('sends the custom dates only for a custom range, and the season only for a season', () => {
		const state = new InsightsState();
		state.setDates({ from: '2026-11-01', to: '2026-11-15', season: 's1' });
		expect(state.params()).toMatchObject({ preset: 'last_30_days', from: null, to: null, season: null });
		state.setDates({ preset: 'custom' });
		expect(state.params()).toMatchObject({ preset: 'custom', from: '2026-11-01', to: '2026-11-15', season: null });
		state.setDates({ preset: 'season', compare: 'previous' });
		expect(state.params()).toMatchObject({
			preset: 'season',
			from: null,
			to: null,
			season: 's1',
			compare: 'previous',
		});
	});

	it('narrows to a value, and the same value again takes the filter off', () => {
		const state = new InsightsState();
		state.filter('kind', 'k1', 'Banarasi');
		state.filter('state', 'WB', 'West Bengal');
		expect(state.params()).toMatchObject({ kind: 'k1', state: 'WB' });
		expect(state.chips()).toEqual([
			{ key: 'kind', value: 'k1', name: 'Banarasi' },
			{ key: 'state', value: 'WB', name: 'West Bengal' },
		]);
		state.filter('kind', 'k2', 'Jamdani');
		expect(state.filters()).toEqual({ kind: 'k2', state: 'WB' });
		state.filter('kind', 'k2', 'Jamdani');
		expect(state.filters()).toEqual({ state: 'WB' });
		state.unfilter('state');
		expect(state.filters()).toEqual({});
	});

	it('shows the value itself on a chip it has no name for', () => {
		const state = new InsightsState();
		state.filters.set({ city: 'Kolkata' });
		state.exclude.set(['kind:k9']);
		expect(state.chips()).toEqual([
			{ key: 'city', value: 'Kolkata', name: 'Kolkata' },
			{ key: 'exclude', value: 'kind:k9', name: 'kind:k9' },
		]);
	});

	it('leaves things out once each, at most ten, and puts them back', () => {
		const state = new InsightsState();
		state.leaveOut('kind', 'k1', 'Banarasi');
		state.leaveOut('kind', 'k1', 'Banarasi');
		expect(state.exclude()).toEqual(['kind:k1']);
		expect(state.chips()).toEqual([{ key: 'exclude', value: 'kind:k1', name: 'Banarasi' }]);
		for (let index = 2; index <= 12; index += 1) state.leaveOut('product', `p${index}`, `Saree ${index}`);
		expect(state.exclude()).toHaveLength(10);
		expect(state.exclude()).not.toContain('product:p11');
		state.putBack('kind:k1');
		expect(state.exclude()).not.toContain('kind:k1');
		expect(state.params()['exclude']).toHaveLength(9);
	});

	it('takes off a chip of either sort, and clears all of them', () => {
		const state = new InsightsState();
		state.filter('market', 'abroad', 'Abroad');
		state.leaveOut('state', 'WB', 'West Bengal');
		state.removeChip({ key: 'exclude', value: 'state:WB', name: 'West Bengal' });
		expect(state.exclude()).toEqual([]);
		state.removeChip({ key: 'market', value: 'abroad', name: 'Abroad' });
		expect(state.filters()).toEqual({});
		state.filter('channel', 'web', 'Website');
		state.leaveOut('kind', 'k1', 'Banarasi');
		state.clear();
		expect(state.filters()).toEqual({});
		expect(state.exclude()).toEqual([]);
	});

	describe('toQuery', () => {
		it('puts only what is set on the address, with no names when there are no chips', () => {
			const query = new InsightsState().toQuery();
			expect(query).toMatchObject({
				preset: 'last_30_days',
				from: null,
				to: null,
				season: null,
				compare: 'last_year',
				exclude: null,
				names: null,
			});
			for (const key of FILTER_KEYS) expect(query[key]).toBeNull();
		});

		it('carries custom dates, filters, what is left out and the names of the chips still shown', () => {
			const state = new InsightsState();
			state.setDates({ preset: 'custom', from: '2026-10-01', to: '2026-10-31', season: 's1' });
			state.filter('kind', 'k1', 'Banarasi');
			state.filter('kind', 'k1', 'Banarasi');
			state.filter('state', 'WB', 'West Bengal');
			state.leaveOut('product', 'p1', 'Red silk');
			state.leaveOut('product', 'p2', 'Blue cotton');
			const query = state.toQuery();
			expect(query).toMatchObject({
				preset: 'custom',
				from: '2026-10-01',
				to: '2026-10-31',
				season: null,
				state: 'WB',
				kind: null,
				exclude: 'product:p1,product:p2',
			});
			expect(JSON.parse(query['names'] as string)).toEqual({
				'state:WB': 'West Bengal',
				'exclude:product:p1': 'Red silk',
				'exclude:product:p2': 'Blue cotton',
			});
		});

		it('carries the season of a season', () => {
			const state = new InsightsState();
			state.setDates({ preset: 'season', season: 'puja', from: '2026-10-01', to: '2026-10-31' });
			expect(state.toQuery()).toMatchObject({ preset: 'season', season: 'puja', from: null, to: null });
		});
	});

	describe('fromQuery', () => {
		it('reads a whole address back into the same view', () => {
			const source = new InsightsState();
			source.setDates({ preset: 'custom', from: '2026-10-01', to: '2026-10-31', compare: 'previous' });
			source.filter('state', 'WB', 'West Bengal');
			source.leaveOut('kind', 'k1', 'Banarasi');
			const query = source.toQuery();
			const state = new InsightsState();
			state.fromQuery((key) => query[key] ?? null);
			expect(state.dates()).toEqual({
				preset: 'custom',
				from: '2026-10-01',
				to: '2026-10-31',
				season: null,
				compare: 'previous',
			});
			expect(state.filters()).toEqual({ state: 'WB' });
			expect(state.exclude()).toEqual(['kind:k1']);
			expect(state.chips()).toEqual([
				{ key: 'state', value: 'WB', name: 'West Bengal' },
				{ key: 'exclude', value: 'kind:k1', name: 'Banarasi' },
			]);
		});

		it('takes every preset the contracts accept', () => {
			for (const preset of InsightPreset.options.filter((item) => item !== 'custom' && item !== 'season')) {
				const state = new InsightsState();
				state.fromQuery(address({ preset }));
				expect(state.dates().preset).toBe(preset);
			}
		});

		it('falls back to the start, or the default dates given, without a good preset', () => {
			const fallback: InsightDates = { preset: 'this_fy', from: null, to: null, season: null, compare: 'none' };
			const state = new InsightsState();
			state.fromQuery(address({}));
			expect(state.dates()).toEqual(START_DATES);
			state.fromQuery(address({ preset: 'forever' }), fallback);
			expect(state.dates()).toEqual(fallback);
			expect(state.dates()).not.toBe(fallback);
			state.fromQuery(address({}), fallback);
			expect(state.dates()).toEqual(fallback);
		});

		it('drops a custom range that lacks a day, has a malformed day or runs backwards', () => {
			const cases: Array<Record<string, string>> = [
				{ preset: 'custom' },
				{ preset: 'custom', from: '2026-10-01' },
				{ preset: 'custom', to: '2026-10-01' },
				{ preset: 'custom', from: '1 Oct 2026', to: '2026-10-31' },
				{ preset: 'custom', from: '2026-10-01', to: '31/10/2026' },
				{ preset: 'custom', from: '2026-10-31', to: '2026-10-01' },
			];
			for (const query of cases) {
				const state = new InsightsState();
				state.fromQuery(address(query));
				expect(state.dates()).toEqual(START_DATES);
			}
		});

		it('keeps a one-day custom range', () => {
			const state = new InsightsState();
			state.fromQuery(address({ preset: 'custom', from: '2026-10-01', to: '2026-10-01' }));
			expect(state.dates()).toMatchObject({ preset: 'custom', from: '2026-10-01', to: '2026-10-01' });
		});

		it('keeps a season with its id and drops one without', () => {
			const state = new InsightsState();
			state.fromQuery(address({ preset: 'season', season: 'puja' }));
			expect(state.dates()).toMatchObject({ preset: 'season', season: 'puja' });
			state.fromQuery(address({ preset: 'season' }));
			expect(state.dates()).toMatchObject({ preset: 'last_30_days', season: null });
		});

		it('takes a known compare choice and ignores any other', () => {
			const state = new InsightsState();
			state.fromQuery(address({ compare: 'none' }));
			expect(state.dates().compare).toBe('none');
			state.fromQuery(address({ compare: 'last_week' }));
			expect(state.dates().compare).toBe('last_year');
		});

		it('reads the filters that are set and at most ten well-formed exclusions', () => {
			const state = new InsightsState();
			const many = Array.from({ length: 12 }, (_, index) => `product:p${index}`).join(',');
			state.fromQuery(address({ kind: 'k1', city: '', exclude: `bad,:x,kind:,9:x,state:WB,${many}` }));
			expect(state.filters()).toEqual({ kind: 'k1' });
			expect(state.exclude()).toHaveLength(10);
			expect(state.exclude()[0]).toBe('state:WB');
			state.fromQuery(address({}));
			expect(state.exclude()).toEqual([]);
		});

		it('reads the chip names, ignoring malformed ones', () => {
			const state = new InsightsState();
			state.fromQuery(address({ names: '{"kind:k1":"Banarasi","kind:k2":7,"kind:k3":null}' }));
			expect(state.names()).toEqual({ 'kind:k1': 'Banarasi' });
			for (const names of ['{not json', '["kind:k1"]', 'null', '7', '"text"']) {
				state.fromQuery(address({ names }));
				expect(state.names()).toEqual({});
			}
		});
	});
});

describe('savedDates', () => {
	it('is the start without storage or anything saved', () => {
		expect(savedDates(null)).toBe(START_DATES);
		expect(savedDates(storageWith(null))).toBe(START_DATES);
		expect(savedDates(storageWith(''))).toBe(START_DATES);
	});

	it('is the start when what is saved cannot be read', () => {
		expect(savedDates(storageWith('{broken'))).toBe(START_DATES);
		expect(savedDates(storageWith('{"compare":"none"}'))).toBe(START_DATES);
		expect(savedDates(storageWith('{"preset":"forever"}'))).toBe(START_DATES);
	});

	it('never keeps a custom range or a season as a default', () => {
		expect(savedDates(storageWith('{"preset":"custom","compare":"none"}'))).toBe(START_DATES);
		expect(savedDates(storageWith('{"preset":"season","compare":"none"}'))).toBe(START_DATES);
	});

	it('reads a saved preset with its compare choice, or last year when that is missing or unknown', () => {
		expect(savedDates(storageWith('{"preset":"this_fy","compare":"previous"}'))).toEqual({
			...START_DATES,
			preset: 'this_fy',
			compare: 'previous',
		});
		expect(savedDates(storageWith('{"preset":"this_fy","compare":"forever"}'))).toEqual({
			...START_DATES,
			preset: 'this_fy',
			compare: 'last_year',
		});
		expect(savedDates(storageWith('{"preset":"last_7_days"}'))).toEqual({
			...START_DATES,
			preset: 'last_7_days',
			compare: 'last_year',
		});
	});

	it('is the start when storage is refused', () => {
		const refused = {
			getItem: () => {
				throw new Error('SecurityError');
			},
		} as unknown as Storage;
		expect(savedDates(refused)).toBe(START_DATES);
	});
});

describe('saveDates', () => {
	const dates: InsightDates = {
		preset: 'this_month',
		from: '2026-11-01',
		to: '2026-11-30',
		season: 's1',
		compare: 'previous',
	};

	it('keeps only the preset and the compare choice', () => {
		const setItem = vi.fn();
		saveDates({ setItem } as unknown as Storage, dates);
		expect(setItem).toHaveBeenCalledWith(DEFAULT_DATES_KEY, '{"preset":"this_month","compare":"previous"}');
	});

	it('does nothing without storage, and quietly when storage is refused', () => {
		expect(() => saveDates(null, dates)).not.toThrow();
		const refused = {
			setItem: () => {
				throw new Error('QuotaExceededError');
			},
		} as unknown as Storage;
		expect(() => saveDates(refused, dates)).not.toThrow();
	});
});
