import { describe, expect, it, vi } from 'vitest';

import { GLOBE_CONTINENTS, globeFormat, globeLabels, globeSource, ordersScope, placeParams } from './globe-words';

import type { AtlasPlace } from '@shared/ui/order-atlas/order-atlas';

/** The order globe's words, formats, data source and Open all. */

const w = (key: string) =>
	key.startsWith('ins_month_')
		? (['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][
				Number(key.slice(10))
			] as string)
		: `«${key}»`;
const place = (key: string): AtlasPlace => ({ key, count: 1, level: 'country', name: key, at: [0, 0], order: 0 });

describe('globeLabels', () => {
	it('takes every word from the ins_globe_ keys and keeps the joins word-free', () => {
		const labels = globeLabels(w);
		expect(labels.world).toBe('«ins_globe_world»');
		expect(labels.continents['North America']).toBe('«ins_globe_continent_north_america»');
		expect(Object.keys(labels.continents)).toEqual([...GLOBE_CONTINENTS]);
		expect(labels.legend).toEqual([0, 1, 2, 3, 4, 5].map((level) => `«ins_globe_legend_${level}»`));
		expect(labels.columns.amount).toBe('«ins_globe_col_amount»');
		expect(labels.legendRange).toBe('{legend} · {range}');
		expect(labels.announce).toBe('{place}: {legend}');
	});
});

describe('globeFormat', () => {
	it('writes counts, rupees, days and India times with English digits', () => {
		const format = globeFormat(w);
		expect(format.count(123456)).toBe('1,23,456');
		expect(format.amount(7620.4)).toBe('₹7,620');
		expect(format.day('2026-12-02')).toBe('2 Dec 2026');
		expect(format.when('2026-12-01T20:05:00.000Z')).toBe('2 Dec, 1:35 am');
		expect(format.when('2026-12-02T16:55:00.000Z')).toBe('2 Dec, 10:25 pm');
		// An order keyed later: its day, and no time.
		expect(format.when('2026-12-02')).toBe('2 Dec');
	});
});

describe('placeParams', () => {
	it('names a place by each level above it', () => {
		expect(placeParams([])).toEqual({
			atContinent: undefined,
			atCountry: undefined,
			atState: undefined,
			atCity: undefined,
			atPostal: undefined,
		});
		expect(placeParams(['Asia', 'IN', 'IN-WB', 'Kolkata', '700026'].map(place))).toEqual({
			atContinent: 'Asia',
			atCountry: 'IN',
			atState: 'IN-WB',
			atCity: 'Kolkata',
			atPostal: '700026',
		});
	});
});

describe('globeSource', () => {
	it('reads a level with the query of the moment and tells what it saw', async () => {
		const api = {
			places: vi.fn(async () => ({
				range: { from: '2026-11-03', to: '2026-12-02' },
				places: [{ key: '700026', orders: 4, lat: 22.5, lon: 88.3, area: 'Kalighat', leaf: false }],
			})),
			orders: vi.fn(async () => ({
				range: { from: '2026-11-03', to: '2026-12-02' },
				total: 2,
				countries: ['IN'],
				orders: [
					{
						id: 'o1',
						orderNumber: 'ST-1',
						createdAt: '2026-12-01T10:00:00.000Z',
						buyerName: 'Rupa Sen',
						totalINR: 5000,
						status: 'delivered',
					},
					{
						id: 'o2',
						orderNumber: 'ST-2',
						createdAt: '2026-11-30T18:30:00.000Z',
						orderedOn: '2026-12-01',
						buyerName: '',
						totalINR: 900,
						status: 'placed',
					},
				],
			})),
		};
		const seen = vi.fn();
		const source = globeSource(
			api as never,
			() => ({ preset: 'this_quarter', channel: 'shop' }),
			{ status: (s) => `S:${s}`, walkIn: () => 'Walk-in' },
			seen,
		);
		const range = { key: 'k', from: '', to: '', label: 'L' };
		const path = ['Asia', 'IN', 'IN-WB', 'Kolkata'].map(place);
		expect(await source.counts('postal', path, range)).toEqual([
			{ key: '700026', count: 4, lat: 22.5, lon: 88.3, sub: 'Kalighat', leaf: false },
		]);
		expect(api.places).toHaveBeenCalledWith(
			expect.objectContaining({ preset: 'this_quarter', channel: 'shop', level: 'postal', atCity: 'Kolkata' }),
		);
		expect(seen).toHaveBeenLastCalledWith({ range: { from: '2026-11-03', to: '2026-12-02' } });
		const orders = await source.orders(path, range, 40);
		expect(api.orders).toHaveBeenCalledWith(expect.objectContaining({ limit: 40, atState: 'IN-WB' }));
		expect(orders).toEqual({
			total: 2,
			rows: [
				{
					id: 'o1',
					no: 'ST-1',
					when: '2026-12-01T10:00:00.000Z',
					who: 'Rupa Sen',
					amount: 5000,
					status: 'S:delivered',
				},
				{
					id: 'o2',
					no: 'ST-2',
					when: '2026-12-01',
					who: 'Walk-in',
					amount: 900,
					status: 'S:placed',
				},
			],
		});
		expect(seen).toHaveBeenLastCalledWith({
			range: { from: '2026-11-03', to: '2026-12-02' },
			path,
			countries: ['IN'],
		});
	});
});

describe('ordersScope', () => {
	const range = { from: '2026-04-01', to: '2026-12-02' };
	it('opens Orders on the countries, the postal code, the city or the State, as addresses hold them', () => {
		expect(ordersScope([place('Asia')], range, ['AE', 'IN'])).toEqual({ ...range, country: 'AE,IN' });
		expect(ordersScope([place('Asia')], range, [])).toEqual(range);
		expect(ordersScope(['Asia', 'IN', 'IN-WB'].map(place), range, [])).toEqual({
			...range,
			country: 'IN',
			state: 'WB',
		});
		expect(ordersScope(['Europe', 'GB', 'London'].map(place), range, [])).toEqual({ ...range, country: 'GB' });
		expect(ordersScope(['Asia', 'AE', 'AE-DU', 'Dubai'].map(place), range, [])).toEqual({
			...range,
			country: 'AE',
			city: 'Dubai',
		});
		expect(ordersScope(['Asia', 'IN', 'IN-WB', 'Kolkata', '700026'].map(place), range, [])).toEqual({
			...range,
			country: 'IN',
			postalCode: '700026',
		});
	});
});
