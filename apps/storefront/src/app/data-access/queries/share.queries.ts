import { HttpClient } from '@angular/common/http';
import { inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { runtimeConfig, runtimeConfigReady } from '@core/config/runtime-config';
import { IShareSettings } from '@data-access/interfaces/share.interface';

/** Before admin has saved Sharing, or while the API is away: the button is there, with every app. */
export const SHARE_DEFAULTS: IShareSettings = {
	onProductPages: true,
	xHandle: '',
	hashtags: true,
	apps: ['whatsapp', 'instagram', 'facebook', 'telegram', 'email', 'x', 'linkedin', 'pinterest'],
};

/**
 * Storefront settings › Sharing (`GET /catalog/share-settings`), read with the product page: it says whether the page has
 * a Share button. The server's answer travels with the page, so the browser draws the same thing at once.
 */
export function injectShareSettingsQuery() {
	const http = inject(HttpClient);
	return injectQuery(() => ({
		queryKey: ['share-settings'],
		queryFn: async (): Promise<IShareSettings> => {
			await runtimeConfigReady;
			try {
				return await firstValueFrom(http.get<IShareSettings>(`${runtimeConfig.apiUrl}/catalog/share-settings`));
			} catch {
				return SHARE_DEFAULTS;
			}
		},
		staleTime: 10 * 60_000,
	}));
}
