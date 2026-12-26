import { HttpClient, type HttpContext } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import { COUNTRY_LIST_KEY, injectCountryList } from './geo.gateway';

const held = vi.hoisted(() => ({
	options: null as unknown as () => { queryKey: unknown; queryFn: () => Promise<unknown>; staleTime: number },
	data: null as unknown as () => unknown,
}));
vi.mock('@tanstack/angular-query-experimental', () => ({
	injectQuery: (options: typeof held.options) => {
		held.options = options;
		return { data: held.data };
	},
}));

const http = { get: vi.fn((url: string, _options: { context: HttpContext }) => of({ url })) };

beforeEach(() => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: HttpClient, useValue: http }] });
});

describe('injectCountryList (Settings › Countries we don’t offer)', () => {
	it('reads the one list quietly, and again after a minute; empty until the answer comes', async () => {
		const answer = signal<unknown>(undefined);
		held.data = answer;
		const lists = TestBed.runInInjectionContext(() => injectCountryList());
		expect(lists()).toEqual({ version: '', countries: [], notOffered: [] });
		expect(held.options()).toMatchObject({ queryKey: COUNTRY_LIST_KEY, staleTime: 60_000 });
		await expect(held.options().queryFn()).resolves.toEqual({ url: `${runtimeConfig.apiUrl}/geo/countries` });
		expect(http.get.mock.lastCall?.[1].context.get(QUIET_ERRORS)).toBe(true);
		answer.set({ version: 'v1', countries: ['IN'], notOffered: ['SM'] });
		expect(lists()).toEqual({ version: 'v1', countries: ['IN'], notOffered: ['SM'] });
	});
});
