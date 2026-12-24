import { HttpClient, type HttpContext } from '@angular/common/http';
import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { BACKGROUND_REQUEST } from '@core/interceptors/background-request';

import { COUNTRY_LIST_KEY, GeoGateway, injectCountryList, injectGeoCountryQuery } from './geo.gateway';

interface Options {
	queryKey: unknown[];
	queryFn: () => Promise<unknown>;
	enabled: boolean;
	staleTime: number;
}
const held = vi.hoisted(() => ({
	options: null as null | (() => Options),
	data: null as unknown as () => unknown,
}));

vi.mock('@tanstack/angular-query-experimental', () => ({
	injectQuery: (options: () => Options) => {
		held.options = options;
		return { data: held.data };
	},
}));

const http = { get: vi.fn((url: string, _options?: { context: HttpContext }) => of({ url })) };

beforeEach(() => {
	http.get.mockClear();
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: HttpClient, useValue: http }] });
});

describe('GeoGateway', () => {
	it('reads the country list, one country in capitals and one PIN, each from the configured API', async () => {
		const geo = TestBed.inject(GeoGateway);
		const api = `${runtimeConfig.apiUrl}/geo`;

		await firstValueFrom(geo.countries());
		await firstValueFrom(geo.country('gb'));
		await firstValueFrom(geo.pin('700 001'));

		expect(http.get.mock.calls.map(([url]) => url)).toEqual([
			`${api}/countries`,
			`${api}/countries/GB`,
			`${api}/pin/700%20001`,
		]);
	});
});

describe('injectCountryList (Settings, Countries we don’t offer)', () => {
	const list = (platform = 'browser') => {
		const answer = signal<unknown>(undefined);
		held.data = answer;
		TestBed.overrideProvider(PLATFORM_ID, { useValue: platform });
		return { answer, lists: TestBed.runInInjectionContext(() => injectCountryList()) };
	};

	it('reads the one list in the browser, quietly, and again after a minute', async () => {
		list();
		const options = held.options?.() as Options;
		expect(options).toMatchObject({ queryKey: COUNTRY_LIST_KEY, enabled: true, staleTime: 60_000 });
		await expect(options.queryFn()).resolves.toEqual({ url: `${runtimeConfig.apiUrl}/geo/countries` });
		expect(http.get.mock.lastCall?.[1]?.context.get(BACKGROUND_REQUEST)).toBe(true);
	});

	it('is empty until the answer comes, and asks nothing on the server', () => {
		const { answer, lists } = list('server');
		expect(held.options?.().enabled).toBe(false);
		expect(lists()).toEqual({ version: '', countries: [], notOffered: [] });
		answer.set({ version: 'v1', countries: ['IN'], notOffered: ['SM'] });
		expect(lists()).toEqual({ version: 'v1', countries: ['IN'], notOffered: ['SM'] });
	});
});

describe('injectGeoCountryQuery', () => {
	it('keys the query by the code, fetches that country and keeps it a day', async () => {
		let code: string | null = 'in';
		TestBed.runInInjectionContext(() => injectGeoCountryQuery(() => code));
		const options = held.options?.() as Options;

		expect(options.queryKey).toEqual(['geo', 'country', 'in']);
		expect(options.enabled).toBe(true);
		expect(options.staleTime).toBe(24 * 60 * 60 * 1000);
		await expect(options.queryFn()).resolves.toEqual({ url: `${runtimeConfig.apiUrl}/geo/countries/IN` });

		code = null;
		expect(held.options?.().enabled).toBe(false);
	});
});
