import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { firstValueFrom } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { NO_PAGE_COVER } from '@core/interceptors/loader.interceptor';

import { type InsightParams, insightParams } from './insights.gateway';

import type { InsightGlobeOrdersResponse, InsightGlobePlacesResponse } from '@saha-textile/contracts';

/**
 * The order globe's two reads (Insights dashboard): counts for a level, and a place's orders.
 *
 * Neither covers the page with "Loading": the globe says it is loading in place (its status line, and the
 * order panel's own line). Covering the page took the pointer off a number, which closed its panel, which
 * uncovered the page under the pointer, which opened the panel again: the page flashed for as long as the
 * pointer rested on a number (owner, 5 Dec).
 */
@Injectable({ providedIn: 'root' })
export class InsightsGlobeGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin/insights/globe/${path}`;
	private readonly inPlace = () => new HttpContext().set(NO_PAGE_COVER, true);

	places(params: InsightParams): Promise<InsightGlobePlacesResponse> {
		return firstValueFrom(
			this.http.get<InsightGlobePlacesResponse>(this.api('places'), {
				params: insightParams(params),
				context: this.inPlace(),
			}),
		);
	}

	orders(params: InsightParams): Promise<InsightGlobeOrdersResponse> {
		return firstValueFrom(
			this.http.get<InsightGlobeOrdersResponse>(this.api('orders'), {
				params: insightParams(params),
				context: this.inPlace(),
			}),
		);
	}
}
