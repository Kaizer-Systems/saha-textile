import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { firstValueFrom } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';

import { type InsightParams, insightParams } from './insights.gateway';

import type { InsightGlobeOrdersResponse, InsightGlobePlacesResponse } from '@saha-textile/contracts';

/** The order globe's two reads (Insights dashboard): counts for a level, and a place's orders. */
@Injectable({ providedIn: 'root' })
export class InsightsGlobeGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin/insights/globe/${path}`;

	places(params: InsightParams): Promise<InsightGlobePlacesResponse> {
		return firstValueFrom(
			this.http.get<InsightGlobePlacesResponse>(this.api('places'), { params: insightParams(params) }),
		);
	}

	orders(params: InsightParams): Promise<InsightGlobeOrdersResponse> {
		return firstValueFrom(
			this.http.get<InsightGlobeOrdersResponse>(this.api('orders'), { params: insightParams(params) }),
		);
	}
}
