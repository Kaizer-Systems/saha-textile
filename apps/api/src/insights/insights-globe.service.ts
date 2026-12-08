import { Inject, Injectable } from '@nestjs/common';
import {
	INSIGHT_GLOBE_LEVELS,
	INSIGHT_GLOBE_PATH_PARAMS,
	type InsightGlobeLevel,
	type InsightGlobeOrdersQuery,
	type InsightGlobeOrdersResponse,
	type InsightGlobePath,
	type InsightGlobePlacesResponse,
	type InsightGlobeQuery,
} from '@saha-textile/contracts';
import type { InsightsGlobeReader, PostalPlaceRepository } from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { INSIGHTS_GLOBE_REPOSITORY, POSTAL_PLACE_REPOSITORY } from '../infra/tokens';
import { InsightsContext, type InsightsContextApi } from './insights-context';

/** The path of a query: each level's key above `below` (all of them when `below` is null). */
export function globePathOf(
	query: Partial<Record<string, unknown>>,
	below: InsightGlobeLevel | null,
): InsightGlobePath {
	const path: Record<string, string> = {};
	for (const level of INSIGHT_GLOBE_LEVELS) {
		if (level === below) break;
		const value = query[INSIGHT_GLOBE_PATH_PARAMS[level]];
		if (typeof value === 'string') path[level] = value;
	}
	return path;
}

/** The query without the globe's own fields, so only the filter bar's reach the slice. */
function withoutGlobe(query: Record<string, unknown>): Record<string, unknown> {
	const rest = { ...query };
	for (const field of [...Object.values(INSIGHT_GLOBE_PATH_PARAMS), 'level', 'limit']) delete rest[field];
	return rest;
}

/**
 * The order globe on the Insights dashboard (Overview tab): orders counted where they ship to, level by level,
 * and a place's orders. Needs the Overview tab; the orders also need what Admin › Orders needs (`order.index`,
 * on the route). The filter bar applies at every level.
 */
@Injectable()
export class InsightsGlobeService {
	constructor(
		@Inject(InsightsContext) private readonly ctx: InsightsContextApi,
		@Inject(INSIGHTS_GLOBE_REPOSITORY) private readonly globe: InsightsGlobeReader,
		@Inject(POSTAL_PLACE_REPOSITORY) private readonly postal: Pick<PostalPlaceRepository, 'areas'>,
	) {}

	private async frame(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightGlobeQuery | InsightGlobeOrdersQuery,
	) {
		const viewer = await this.ctx.allow(principal, ['overview']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer.settings);
		return { range, compareRange, refreshedAt, slice: this.ctx.slice(range, withoutGlobe(query)) };
	}

	async places(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightGlobeQuery,
	): Promise<InsightGlobePlacesResponse> {
		const { slice, ...frame } = await this.frame(principal, query);
		const path = globePathOf(query, query.level);
		const rows = await this.globe.globePlaces(slice, query.level, path);
		const areas =
			query.level === 'postal' && path.country && rows.length
				? await this.postal.areas(
						path.country,
						rows.map((row) => row.key),
					)
				: {};
		return {
			...frame,
			level: query.level,
			places: rows.map((row) => ({
				key: row.key,
				orders: row.orders,
				lat: row.at ? row.at[1] : null,
				lon: row.at ? row.at[0] : null,
				area: areas[row.key] ?? null,
				leaf: row.leaf,
			})),
		};
	}

	async orders(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightGlobeOrdersQuery,
	): Promise<InsightGlobeOrdersResponse> {
		const { slice, ...frame } = await this.frame(principal, query);
		return { ...frame, ...(await this.globe.globeOrders(slice, globePathOf(query, null), query.limit)) };
	}
}
