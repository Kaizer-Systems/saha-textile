import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { NO_PAGE_COVER } from '@core/interceptors/loader.interceptor';
import { QUIET, queryParams } from '@core/purchasing/purchasing.gateway';

import type { KeyedLateList, KeyedLateQuery, KeyedLateSeen, KeyedLateWaiting } from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** The list as the page asks for it: what is left out keeps the API's own start. */
export type KeyedLateAsk = Pick<KeyedLateQuery, 'from' | 'to'> & Partial<KeyedLateQuery>;

export const KEYED_LATE_KEYS = {
	all: ['keyed-late'] as const,
	list: (query: KeyedLateAsk) => ['keyed-late', 'list', query] as const,
	waiting: ['keyed-late', 'waiting'] as const,
};

/** Accounts › Keyed late: entries keyed more days after they happened than Settings › Date rules allows for. */
@Injectable({ providedIn: 'root' })
export class KeyedLateGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path = '') => `${runtimeConfig.apiUrl}/admin/accounts/keyed-late${path}`;

	list(query: KeyedLateAsk): Observable<KeyedLateList> {
		return this.http.get<KeyedLateList>(this.api(), { params: queryParams(query) });
	}

	/** Read every minute for the menu: never covers the page with "Loading". */
	waiting(): Observable<KeyedLateWaiting> {
		return this.http.get<KeyedLateWaiting>(this.api('/waiting'), {
			context: new HttpContext().set(NO_PAGE_COVER, true),
		});
	}

	seen(ids: readonly string[]): Observable<KeyedLateSeen> {
		return this.http.post<KeyedLateSeen>(this.api('/seen'), { ids }, QUIET);
	}
}

/** How many entries are still to look at, for the menu; read about once a minute, like the stock alerts. */
export function injectKeyedLateWaitingQuery(enabled: () => boolean) {
	const gateway = inject(KeyedLateGateway);
	return injectQuery(() => ({
		queryKey: KEYED_LATE_KEYS.waiting,
		queryFn: () => firstValueFrom(gateway.waiting()),
		enabled: enabled(),
		refetchInterval: 60_000,
	}));
}
