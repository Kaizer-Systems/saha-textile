import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { onceFor } from '@core/interceptors/once-saves';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';
import { PAGE_EXPLAINS_ERRORS } from '@core/shipping/shipping.gateway';

import type {
	CreateInsightNoteRequest,
	InsightAbcResponse,
	InsightAbroadResponse,
	InsightAccessResponse,
	InsightAgeingResponse,
	InsightBasketResponse,
	InsightBoard,
	InsightBoardsResponse,
	InsightBreakdownResponse,
	InsightBridgeResponse,
	InsightCalendarResponse,
	InsightChartsResponse,
	InsightCohortsResponse,
	InsightCostTreeResponse,
	InsightCountRowsResponse,
	InsightCustomerMapResponse,
	InsightDeliveryResponse,
	InsightDemandResponse,
	InsightEventsResponse,
	InsightFestivalLiftResponse,
	InsightFlowResponse,
	InsightForecastResponse,
	InsightKindValueResponse,
	InsightMatrixResponse,
	InsightNote,
	InsightNotesResponse,
	InsightOrderValuesResponse,
	InsightOverviewResponse,
	InsightPortfolioResponse,
	InsightProfitResponse,
	InsightRebuildResponse,
	InsightRepeatGapResponse,
	InsightReorderResponse,
	InsightRestockResponse,
	InsightReturnsByStateResponse,
	InsightRfmResponse,
	InsightRisingResponse,
	InsightSavedChart,
	InsightSearchMissesResponse,
	InsightSeasonWheelResponse,
	InsightSellThroughResponse,
	InsightSeriesResponse,
	InsightSettings,
	InsightStockOutsResponse,
	InsightSupplierResponse,
	InsightUnitEconomicsResponse,
	SaveInsightBoardRequest,
	SaveInsightChartRequest,
	SaveInsightSettingsRequest,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** A save the page names by what it is about, its refusal said in place. */
const saidByPage = (name: string) => ({ context: onceFor(name).set(QUIET_ERRORS, true) });

/** What every Insights read sends: the filter bar plus the chart's own choices. Empty values are left out. */
export type InsightParams = Record<string, string | number | boolean | readonly string[] | null | undefined>;

export const INSIGHT_KEYS = {
	all: ['insights'] as const,
	access: ['insights', 'access'] as const,
	read: (path: string, params: InsightParams = {}) => ['insights', 'read', path, params] as const,
	notes: (params: InsightParams) => ['insights', 'notes', params] as const,
	charts: ['insights', 'charts'] as const,
	boards: ['insights', 'boards'] as const,
};

/** Every figure read this way: the path under `/admin/insights/` and what it answers. */
export interface InsightReads {
	overview: InsightOverviewResponse;
	series: InsightSeriesResponse;
	breakdown: InsightBreakdownResponse;
	'source-breakdown': InsightBreakdownResponse;
	'stock/restock': InsightRestockResponse;
	'stock/stock-outs': InsightStockOutsResponse;
	'stock/ageing': InsightAgeingResponse;
	'stock/cover': InsightKindValueResponse;
	'stock/sell-through': InsightSellThroughResponse;
	'stock/fabric-colour': InsightMatrixResponse;
	'stock/gmroi': InsightKindValueResponse;
	'stock/missed': InsightKindValueResponse;
	'stock/reorder': InsightReorderResponse;
	'stock/suppliers': InsightSupplierResponse;
	'products/abc': InsightAbcResponse;
	'products/rising': InsightRisingResponse;
	'products/portfolio': InsightPortfolioResponse;
	'products/basket': InsightBasketResponse;
	'products/order-values': InsightOrderValuesResponse;
	'products/return-reasons': InsightCountRowsResponse;
	'sales/bridge': InsightBridgeResponse;
	'sales/calendar': InsightCalendarResponse;
	'sales/season-wheel': InsightSeasonWheelResponse;
	'sales/festival-lift': InsightFestivalLiftResponse;
	'sales/forecast': InsightForecastResponse;
	'sales/events': InsightEventsResponse;
	'customers/rfm': InsightRfmResponse;
	'customers/cohorts': InsightCohortsResponse;
	'customers/repeat-gap': InsightRepeatGapResponse;
	'customers/abroad': InsightAbroadResponse;
	'customers/map': InsightCustomerMapResponse;
	'money/unit-economics': InsightUnitEconomicsResponse;
	'money/profit': InsightProfitResponse;
	'money/costs': InsightCostTreeResponse;
	'orders/flow': InsightFlowResponse;
	'orders/delivery': InsightDeliveryResponse;
	'orders/returns-by-state': InsightReturnsByStateResponse;
	'demand/board': InsightDemandResponse;
	'demand/search-misses': InsightSearchMissesResponse;
}
export type InsightReadPath = keyof InsightReads;

/** Query parameters without the empty ones; lists go comma-separated. */
export function insightParams(params: InsightParams): HttpParams {
	let out = new HttpParams();
	for (const [key, value] of Object.entries(params)) {
		if (value === undefined || value === null || value === '') continue;
		if (Array.isArray(value)) {
			if (value.length) out = out.set(key, value.join(','));
			continue;
		}
		out = out.set(key, String(value));
	}
	return out;
}

@Injectable({ providedIn: 'root' })
export class InsightsGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin/insights/${path}`;

	read<P extends InsightReadPath>(path: P, params: InsightParams = {}): Observable<InsightReads[P]> {
		return this.http.get<InsightReads[P]>(this.api(path), { params: insightParams(params) });
	}

	access(): Observable<InsightAccessResponse> {
		return this.http.get<InsightAccessResponse>(this.api('access'));
	}

	saveSettings(input: SaveInsightSettingsRequest): Observable<InsightSettings> {
		return this.http.put<InsightSettings>(this.api('settings'), input, PAGE_EXPLAINS_ERRORS);
	}

	rebuild(): Observable<InsightRebuildResponse> {
		return this.http.post<InsightRebuildResponse>(this.api('rebuild'), {}, PAGE_EXPLAINS_ERRORS);
	}

	notes(params: InsightParams): Observable<InsightNotesResponse> {
		return this.http.get<InsightNotesResponse>(this.api('notes'), { params: insightParams(params) });
	}

	addNote(input: CreateInsightNoteRequest): Observable<InsightNote> {
		// A page has a chart on every card, and a note belongs to the day it is typed on.
		return this.http.post<InsightNote>(this.api('notes'), input, saidByPage(input.day));
	}

	deleteNote(id: string): Observable<void> {
		return this.http.delete<void>(this.api(`notes/${encodeURIComponent(id)}`), PAGE_EXPLAINS_ERRORS);
	}

	charts(): Observable<InsightChartsResponse> {
		return this.http.get<InsightChartsResponse>(this.api('charts'));
	}

	saveChart(id: string | null, input: SaveInsightChartRequest): Observable<InsightSavedChart> {
		return id
			? this.http.put<InsightSavedChart>(
					this.api(`charts/${encodeURIComponent(id)}`),
					input,
					PAGE_EXPLAINS_ERRORS,
				)
			: this.http.post<InsightSavedChart>(this.api('charts'), input, PAGE_EXPLAINS_ERRORS);
	}

	deleteChart(id: string): Observable<void> {
		return this.http.delete<void>(this.api(`charts/${encodeURIComponent(id)}`), PAGE_EXPLAINS_ERRORS);
	}

	boards(): Observable<InsightBoardsResponse> {
		return this.http.get<InsightBoardsResponse>(this.api('boards'));
	}

	saveBoard(id: string | null, input: SaveInsightBoardRequest): Observable<InsightBoard> {
		if (id)
			return this.http.put<InsightBoard>(
				this.api(`boards/${encodeURIComponent(id)}`),
				input,
				PAGE_EXPLAINS_ERRORS,
			);
		// A new board is named by the charts put on it. Their ids there are the pages' own, made at each press: a board
		// sent again would look changed, so on a new one they are counted.
		const cards = input.cards.map((card, index) => ({ ...card, id: `card-${index + 1}` }));
		const shows = cards.map((card) => card.widget ?? card.chartId).join(' ');
		return this.http.post<InsightBoard>(this.api('boards'), { ...input, cards }, saidByPage(shows));
	}

	deleteBoard(id: string): Observable<void> {
		return this.http.delete<void>(this.api(`boards/${encodeURIComponent(id)}`), PAGE_EXPLAINS_ERRORS);
	}
}
