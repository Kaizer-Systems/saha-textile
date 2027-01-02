import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { BrandSettings } from '@saha-textile/contracts';
import { firstValueFrom, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BrandGateway, injectBrandQuery, NO_BRAND } from './brand.gateway';

const captured = vi.hoisted(() => ({ options: undefined as unknown as () => { queryFn: () => Promise<unknown> } }));
vi.mock('@tanstack/angular-query-experimental', () => ({
	injectQuery: (options: () => { queryFn: () => Promise<unknown> }) => {
		captured.options = options;
		return {};
	},
}));
vi.mock('@core/config/runtime-config', () => ({ runtimeConfig: { apiUrl: 'https://api.test' } }));

const setup = () => {
	const http = { get: vi.fn(() => of('read')), put: vi.fn(() => of('saved')), post: vi.fn(() => of('posted')) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: HttpClient, useValue: http }] });
	return { gateway: TestBed.inject(BrandGateway), http };
};

describe('BrandGateway', () => {
	it('reads the public brand and the settings, and saves', async () => {
		const { gateway, http } = setup();
		await firstValueFrom(gateway.brand());
		expect(http.get).toHaveBeenLastCalledWith('https://api.test/storefront/brand');
		await firstValueFrom(gateway.settings());
		expect(http.get).toHaveBeenLastCalledWith('https://api.test/admin/settings/brand');
		await firstValueFrom(
			// Every Brand Kit field, from the contract's own defaults (tests may import values).
			gateway.save({ ...BrandSettings.parse({ shopName: 'S' }), expectedUpdatedAt: null }),
		);
		expect(http.put).toHaveBeenCalledOnce();
	});

	it('sends a loading animation file to be checked and kept on the CDN', async () => {
		const { gateway, http } = setup();
		expect(await firstValueFrom(gateway.uploadLoaderFile({ type: 'image/webp', data: 'AA==' }))).toBe('posted');
		expect(http.post).toHaveBeenCalledWith('https://api.test/admin/settings/brand/loader-files', {
			type: 'image/webp',
			data: 'AA==',
		});
	});

	it('answers with no brand when the API cannot be reached', async () => {
		const { http } = setup();
		TestBed.runInInjectionContext(() => injectBrandQuery());
		expect(await captured.options().queryFn()).toBe('read');
		http.get.mockReturnValue(throwError(() => new Error('down')) as never);
		expect(await captured.options().queryFn()).toEqual(NO_BRAND);
	});
});
