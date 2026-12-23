import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InsightGlobeOrdersQuery, InsightGlobeQuery } from '@saha-textile/contracts';
import type { PostalPlace } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { InsightsGlobeController } from '../src/insights/insights-globe.controller';
import { globePathOf, InsightsGlobeService } from '../src/insights/insights-globe.service';
import { InsightsModule } from '../src/insights/insights.module';
import { gzipLines, loadPostalPlaces, placeFromLine } from '../src/insights/postal-places-load';
import { context, fakeRepo, NOW, principal } from './insights-fixtures';

/** The order globe (Insights dashboard): orders counted where they ship to, level by level. */

const globeRepo = () => ({
	globePlaces: vi.fn(async () => [
		{ key: '700026', orders: 4, at: [88.35, 22.55] as [number, number], leaf: false },
		{ key: '700099', orders: 1, at: null, leaf: false },
	]),
	globeOrders: vi.fn(async () => ({ total: 7, orders: [], countries: ['IN'] })),
});

describe('globePathOf', () => {
	it('takes the keys above a level, and all of them for a place', () => {
		const query = {
			atContinent: 'Asia',
			atCountry: 'IN',
			atState: 'IN-WB',
			atCity: 'Kolkata',
			atPostal: '700026',
			atOther: 'x',
		};
		expect(globePathOf(query, 'continent')).toEqual({});
		expect(globePathOf(query, 'state')).toEqual({ continent: 'Asia', country: 'IN' });
		expect(globePathOf(query, null)).toEqual({
			continent: 'Asia',
			country: 'IN',
			state: 'IN-WB',
			city: 'Kolkata',
			postal: '700026',
		});
		expect(globePathOf({ atCountry: 3 }, null)).toEqual({});
	});
});

describe('InsightsGlobeService', () => {
	it("lists a city's postal codes with their positions and areas, the filter bar applied", async () => {
		const globe = globeRepo();
		const areas = vi.fn(async () => ({ '700026': 'Kalighat' }));
		const service = new InsightsGlobeService(context(fakeRepo()), globe, { areas });
		const query = InsightGlobeQuery.parse({
			preset: 'this_month',
			level: 'postal',
			atContinent: 'Asia',
			atCountry: 'in',
			atState: 'IN-WB',
			atCity: 'Kolkata',
			state: 'WB',
			channel: 'shop',
		});
		const answer = await service.places(principal(), query);
		expect(globe.globePlaces).toHaveBeenCalledWith(
			{ range: { from: '2026-11-01', to: '2026-11-29' }, filters: { state: 'WB', channel: 'shop' } },
			'postal',
			{ continent: 'Asia', country: 'IN', state: 'IN-WB', city: 'Kolkata' },
		);
		expect(areas).toHaveBeenCalledWith('IN', ['700026', '700099']);
		expect(answer).toMatchObject({
			level: 'postal',
			refreshedAt: NOW.toISOString(),
			range: { from: '2026-11-01' },
		});
		expect(answer.places).toEqual([
			{ key: '700026', orders: 4, lat: 22.55, lon: 88.35, area: 'Kalighat', leaf: false },
			{ key: '700099', orders: 1, lat: null, lon: null, area: null, leaf: false },
		]);
	});

	it('asks no postal areas above the postal level, or with nothing to name', async () => {
		const areas = vi.fn(async () => ({}));
		const empty = { ...globeRepo(), globePlaces: vi.fn(async () => []) };
		const service = new InsightsGlobeService(context(fakeRepo()), empty, { areas });
		await service.places(principal(), InsightGlobeQuery.parse({ level: 'postal', atCountry: 'IN' }));
		await service.places(principal(), InsightGlobeQuery.parse({ level: 'postal' }));
		await new InsightsGlobeService(context(fakeRepo()), globeRepo(), { areas }).places(
			principal(),
			InsightGlobeQuery.parse({ level: 'continent' }),
		);
		expect(areas).not.toHaveBeenCalled();
	});

	it("answers a place's orders with the whole path", async () => {
		const globe = globeRepo();
		const service = new InsightsGlobeService(context(fakeRepo()), globe, { areas: vi.fn() });
		const answer = await service.orders(
			principal(),
			InsightGlobeOrdersQuery.parse({ atCountry: 'IN', atPostal: '700026', limit: '100' }),
		);
		expect(globe.globeOrders).toHaveBeenCalledWith(
			{ range: { from: '2026-10-31', to: '2026-11-29' }, filters: {} },
			{ country: 'IN', postal: '700026' },
			100,
		);
		expect(answer).toMatchObject({ total: 7, orders: [], countries: ['IN'], refreshedAt: NOW.toISOString() });
	});

	it('is refused to a role without the Overview tab', async () => {
		const service = new InsightsGlobeService(context(fakeRepo()), globeRepo(), { areas: vi.fn() });
		await expect(
			service.places(principal(['insights.index'], 'u-none'), InsightGlobeQuery.parse({ level: 'continent' })),
		).rejects.toBeInstanceOf(ForbiddenException);
	});
});

describe('InsightsGlobeController', () => {
	it('hands each call to the service; the orders need order.index too', () => {
		const places = vi.fn(() => 'places');
		const orders = vi.fn(() => 'orders');
		const controller = new InsightsGlobeController({ places, orders } as never);
		const query = InsightGlobeQuery.parse({ level: 'country', atContinent: 'Asia' });
		const ordersQuery = InsightGlobeOrdersQuery.parse({});
		expect(controller.places(principal(), query)).toBe('places');
		expect(controller.orders(principal(), ordersQuery)).toBe('orders');
		expect(places).toHaveBeenCalledWith(principal(), query);
		expect(orders).toHaveBeenCalledWith(principal(), ordersQuery);
		const reflector = new Reflector();
		expect(reflector.get(PERMISSIONS_KEY, InsightsGlobeController.prototype.places)).toEqual(['insights.index']);
		expect(reflector.get(PERMISSIONS_KEY, InsightsGlobeController.prototype.orders)).toEqual([
			'insights.index',
			'order.index',
		]);
	});

	it('is part of the Insights module', () => {
		const reflect = (key: string) => Reflect.getMetadata(key, InsightsModule) as unknown[];
		expect(reflect('controllers')).toContain(InsightsGlobeController);
		expect(reflect('providers')).toContain(InsightsGlobeService);
	});
});

describe('the postal-places load', () => {
	const line = (value: object) => JSON.stringify(value);

	it('reads postal codes and cities, and skips what it cannot use', () => {
		expect(
			placeFromLine(
				line({
					k: 'p',
					c: 'gb',
					z: 'SW1A 1AA',
					s: 'London',
					t: 'London',
					x: -0.14,
					y: 51.5,
					a: 'Westminster',
					cx: -0.13,
					cy: 51.51,
				}),
			),
		).toEqual({
			kind: 'postal',
			country: 'GB',
			postalCode: 'SW1A',
			cityKey: 'london',
			city: 'London',
			state: 'London',
			lat: 51.5,
			lon: -0.14,
			area: 'Westminster',
			population: null,
			cityLat: 51.51,
			cityLon: -0.13,
		});
		expect(placeFromLine(line({ k: 'p', c: 'IN', z: '700026', x: 88.3, y: 22.5 }))).toMatchObject({
			city: null,
			state: null,
			cityKey: null,
			area: null,
			cityLat: null,
			cityLon: null,
		});
		expect(
			placeFromLine(line({ k: 'c', c: 'AE', t: 'Dubai', s: 'AE-DU', x: 55.3, y: 25.2, p: 3_000_000 })),
		).toEqual({
			kind: 'city',
			country: 'AE',
			postalCode: null,
			cityKey: 'dubai',
			city: 'Dubai',
			state: 'AE-DU',
			lat: 25.2,
			lon: 55.3,
			area: null,
			population: 3_000_000,
			cityLat: 25.2,
			cityLon: 55.3,
		});
		expect(placeFromLine(line({ k: 'c', c: 'AE', t: 'Ajman', x: 55.4, y: 25.4 }))?.population).toBeNull();
		for (const bad of [
			'{broken',
			'null',
			line({ k: 'p', c: 'IN', z: '', x: 1, y: 1 }),
			line({ k: 'p', c: 'IN', z: '1', x: 'east', y: 1 }),
			line({ k: 'p', c: 'IN', z: '1', x: 1 }),
			line({ k: 'p', c: 3, z: '1', x: 1, y: 1 }),
			line({ k: 'c', c: 'IN', t: '', x: 1, y: 1 }),
			line({ k: 'q', c: 'IN', t: 'Kolkata', x: 1, y: 1 }),
		])
			expect(placeFromLine(bad)).toBeNull();
	});

	it("replaces each country's places as the file lists them, only the countries asked for", async () => {
		const stored: Array<[string, PostalPlace[]]> = [];
		const repo = {
			replaceCountry: vi.fn(async (country: string, places: readonly PostalPlace[]) => {
				stored.push([country, [...places]]);
				return places.length;
			}),
		};
		const text = [
			line({ k: 'c', c: 'AE', t: 'Dubai', x: 55.3, y: 25.2 }),
			'',
			'{broken',
			line({ k: 'p', c: 'IN', z: '700026', x: 88.3, y: 22.5 }),
			line({ k: 'p', c: 'IN', z: '700019', x: 88.3, y: 22.5 }),
			line({ k: 'p', c: 'GB', z: 'SW1A', x: -0.1, y: 51.5 }),
		];
		const said: string[] = [];
		const lines = async function* () {
			yield* text;
		};
		expect(await loadPostalPlaces(lines(), repo, { say: (value) => said.push(value) })).toEqual({
			countries: 3,
			places: 4,
			skipped: 1,
		});
		expect(stored.map(([country, places]) => [country, places.length])).toEqual([
			['AE', 1],
			['IN', 2],
			['GB', 1],
		]);
		expect(said).toEqual(['AE: 1 places', 'IN: 2 places', 'GB: 1 places']);
		stored.length = 0;
		expect(await loadPostalPlaces(lines(), repo, { only: new Set(['IN']) })).toEqual({
			countries: 1,
			places: 2,
			skipped: 1,
		});
		expect(await loadPostalPlaces((async function* () {})(), repo)).toEqual({
			countries: 0,
			places: 0,
			skipped: 0,
		});
	});

	it('reads a gzip file line by line', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'postal-places-'));
		const file = join(dir, 'places.ndjson.gz');
		writeFileSync(file, gzipSync('a\nb\n'));
		const seen: string[] = [];
		for await (const text of gzipLines(file)) seen.push(text);
		expect(seen).toEqual(['a', 'b']);
	});
});
