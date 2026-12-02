import { Inject, Injectable } from '@nestjs/common';
import {
	INSIGHT_CUSTOMER_MAP_CITIES,
	type InsightCustomerMapPlace,
	InsightCustomerMapResponse,
	type InsightLabel,
	type InsightQuery,
} from '@saha-textile/contracts';
import { customerMapTally, type InsightPlaceTally, tidy } from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { InsightsContext, type InsightsContextApi } from './insights-context';

/** The most customers one map reads; a range is at most 800 days, so this is a guard, not a cut. */
export const CUSTOMER_MAP_LIMIT = 200_000;

/**
 * The customer map on the Customers tab of Insights: each customer on one tile, a State or Abroad, by
 * where most of their orders in the dates picked were delivered (core `customerMapTally`), with the
 * counts each tile's four splits, cities and sentence are drawn from. The filter bar applies.
 */
@Injectable()
export class InsightsCustomerMapService {
	constructor(@Inject(InsightsContext) private readonly ctx: InsightsContextApi) {}

	async map(principal: AuthenticatedPrincipal | undefined, query: InsightQuery): Promise<InsightCustomerMapResponse> {
		const viewer = await this.ctx.allow(principal, ['customers']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer.settings);
		const facts = await this.ctx.repo.customerMapFacts(this.ctx.slice(range, query), CUSTOMER_MAP_LIMIT);
		const tally = customerMapTally(facts, INSIGHT_CUSTOMER_MAP_CITIES);
		const labels = await this.ctx.repo.labels(
			'state',
			tally.states.map((place) => place.key),
		);
		const place = (tally: InsightPlaceTally, label: InsightLabel): InsightCustomerMapPlace => ({
			...tally,
			label,
			sales: tidy(tally.sales),
		});
		return InsightCustomerMapResponse.parse({
			range,
			compareRange,
			refreshedAt,
			states: tally.states.map((state) => place(state, labels[state.key] ?? state.key)),
			abroad: tally.abroad ? place(tally.abroad, tally.abroad.key) : null,
			countries: tally.countries,
		});
	}
}
