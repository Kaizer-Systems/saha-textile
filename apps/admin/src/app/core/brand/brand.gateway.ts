import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';

import type {
	BrandAppLinkResult,
	BrandAppStore,
	BrandKitView,
	BrandLoaderFile,
	BrandLoaderUpload,
	BrandSettings,
	ResolvedBrandLogos,
	StorefrontBrand,
} from '@saha-textile/contracts';

const NO_LOGOS: ResolvedBrandLogos = {
	logo: null,
	logoDark: null,
	seal: null,
	sealDark: null,
	icons: {},
	iconsDark: {},
};
export const NO_BRAND: StorefrontBrand = {
	shopName: '',
	...NO_LOGOS,
	admin: NO_LOGOS,
	shareImage: null,
	socials: {},
	apps: { android: '', ios: '' },
	modeSwitch: true,
	themeColor: '#417394',
	adminThemeColor: '#0da487',
	loaders: [],
	paymentLogos: { rupees: [], otherCurrencies: [] },
};

@Injectable({ providedIn: 'root' })
export class BrandGateway {
	private readonly http = inject(HttpClient);

	/** The public Brand Kit, as every screen reads it. */
	brand(): Observable<StorefrontBrand> {
		return this.http.get<StorefrontBrand>(`${runtimeConfig.apiUrl}/storefront/brand`);
	}

	/** The kit with each loader file's CDN address, for the previews. */
	settings(): Observable<BrandKitView> {
		return this.http.get<BrandKitView>(`${runtimeConfig.apiUrl}/admin/settings/brand`);
	}

	/** A loading animation file, checked and kept on the CDN as it is (loader brief version 3). */
	uploadLoaderFile(body: BrandLoaderUpload): Observable<BrandLoaderFile> {
		return this.http.post<BrandLoaderFile>(`${runtimeConfig.apiUrl}/admin/settings/brand/loader-files`, body);
	}

	save(value: BrandSettings): Observable<BrandSettings> {
		return this.http.put<BrandSettings>(`${runtimeConfig.apiUrl}/admin/settings/brand`, value);
	}

	/** Asks Google Play or Apple whether the address is a real app's store page. */
	checkAppLink(store: BrandAppStore, url: string): Observable<BrandAppLinkResult> {
		return this.http.post<BrandAppLinkResult>(`${runtimeConfig.apiUrl}/admin/settings/brand/app-link`, {
			store,
			url,
		});
	}
}

/** An unreachable API answers "no brand", so screens fall back to plain text. */
export function injectBrandQuery() {
	const gateway = inject(BrandGateway);
	return injectQuery(() => ({
		queryKey: ['brand'],
		queryFn: () => firstValueFrom(gateway.brand()).catch(() => NO_BRAND),
		staleTime: 5 * 60_000,
	}));
}
