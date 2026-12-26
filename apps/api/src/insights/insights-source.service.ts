import { Inject, Injectable } from '@nestjs/common';
import {
	INSIGHT_CONDITION_FIELDS,
	INSIGHT_SOURCE_COST_MEASURES,
	INSIGHT_SOURCE_FILTERS,
	INSIGHT_SOURCE_TIME_DIMENSIONS,
	InsightBreakdownResponse,
	type InsightBreakdownRow,
	type InsightBuilderDimension,
	type InsightFactSource,
	type InsightLabel,
	type InsightSettings,
	type InsightSourceBreakdownQuery,
} from '@saha-textile/contracts';
import { type InsightFact, type InsightFactGroup, foldFacts, tidy } from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { InsightsContext, type InsightsContextApi } from './insights-context';
import { COURIER_HEADS } from './insights-sales.service';

/** Running costs leave out what the Money tab names on its own: goods sold, courier, gateway and bank charges. */
const NAMED_COSTS = ['cost_of_goods_sold', ...COURIER_HEADS, 'gateway_charges', 'bank_charges'];

/**
 * The chart builder's returns, stock, purchases and running costs. Returns are read from the sales summaries;
 * stock, purchases and the books are read as facts and added up in core. The same tab, cost and books rules apply
 * as everywhere in Insights: stock value and purchase spend need `stock.cost`, running costs need `accounts.index`.
 * The filter bar narrows each source by the fields it is described by (`INSIGHT_SOURCE_FILTERS`); the rest are left out.
 */
@Injectable()
export class InsightsSourceService {
	constructor(@Inject(InsightsContext) private readonly ctx: InsightsContextApi) {}

	private get repo() {
		return this.ctx.repo;
	}

	async breakdown(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightSourceBreakdownQuery,
	): Promise<InsightBreakdownResponse> {
		const viewer = await this.ctx.allow(principal, [
			'overview',
			'sales',
			'products',
			'customers',
			'money',
			'deep',
			'boards',
		]);
		if (INSIGHT_SOURCE_COST_MEASURES.includes(query.measure)) this.ctx.need(viewer, 'stock.cost');
		if (query.source === 'costs') this.ctx.need(viewer, 'accounts.index');
		if (query.conditions) this.ctx.checkConditions(query.source, query.conditions);
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const split = query.split ?? null;
		const refreshedAt = query.source === 'returns' ? await this.ctx.fresh() : this.ctx.now().toISOString();
		const groups =
			query.source === 'returns'
				? await this.returns(query, range, split)
				: this.fold(
						await this.facts(query.source, range, viewer.settings),
						query,
						split,
						viewer.settings.kindLevel,
					);
		const time = INSIGHT_SOURCE_TIME_DIMENSIONS.includes(query.dim);
		const byKey = new Map<string, number>();
		for (const group of groups) byKey.set(String(group.key), (byKey.get(String(group.key)) ?? 0) + group.value);
		// Time groups run in time order; the rest by size, the largest first, cut to the top.
		const ranked = [...byKey.entries()].sort(([a, x], [b, y]) =>
			time ? a.localeCompare(b) : y - x || a.localeCompare(b),
		);
		const kept = new Map((time ? ranked : ranked.slice(0, query.top)).map(([key], index) => [key, index]));
		const rows = groups
			.filter((group) => kept.has(String(group.key)))
			.sort(
				(a, b) =>
					(kept.get(String(a.key)) as number) - (kept.get(String(b.key)) as number) ||
					String(a.split).localeCompare(String(b.split)),
			);
		const keys = [...new Set(rows.flatMap((row) => (row.key === null ? [] : [row.key])))];
		const splitKeys = [...new Set(rows.flatMap((row) => (row.split === null ? [] : [row.split])))];
		const [labels, splitLabels, swatches] = await Promise.all([
			this.repo.labels(query.dim, keys),
			split ? this.repo.labels(split, splitKeys) : Promise.resolve<Record<string, InsightLabel>>({}),
			query.dim === 'colour' ? this.repo.swatches(keys) : Promise.resolve<Record<string, string>>({}),
		]);
		const out: InsightBreakdownRow[] = rows.map((row) => ({
			key: String(row.key),
			label: (row.key !== null && labels[row.key]) || String(row.key),
			splitKey: row.split,
			splitLabel: row.split === null ? null : (splitLabels[row.split] ?? row.split),
			value: tidy(row.value),
			compareValue: null,
			...(row.key !== null && swatches[row.key] ? { swatch: swatches[row.key] } : {}),
		}));
		return InsightBreakdownResponse.parse({
			range,
			compareRange,
			refreshedAt,
			measure: query.measure,
			dim: query.dim,
			split,
			rows: out,
			total: tidy(groups.reduce((total, group) => total + group.value, 0)),
		});
	}

	private async returns(
		query: InsightSourceBreakdownQuery,
		range: { from: string; to: string },
		split: InsightBuilderDimension | null,
	): Promise<InsightFactGroup[]> {
		const cube = await this.repo.returnsCube(this.ctx.slice(range, query), query.dim, split);
		return cube.map((row) => ({
			key: row.key,
			split: row.split,
			value: query.measure === 'returnedPieces' ? row.pieces : row.amount,
		}));
	}

	private facts(
		source: Exclude<InsightFactSource, 'returns'>,
		range: { from: string; to: string },
		settings: InsightSettings,
	): Promise<InsightFact[]> {
		if (source === 'stock') return this.repo.stockFacts(settings.attributeRoles);
		if (source === 'purchases') return this.repo.purchaseFacts(range, settings.attributeRoles);
		return this.repo
			.costFacts(range)
			.then((facts) => facts.filter((fact) => !NAMED_COSTS.includes(String(fact.attrs['systemKey']))));
	}

	private fold(
		facts: readonly InsightFact[],
		query: InsightSourceBreakdownQuery,
		split: InsightBuilderDimension | null,
		kindLevel: number,
	): InsightFactGroup[] {
		const fields: readonly string[] = INSIGHT_SOURCE_FILTERS[query.source];
		return foldFacts(facts, {
			measure: query.measure,
			dim: query.dim,
			split,
			today: this.ctx.today(),
			kindLevel,
			conditions: query.conditions ?? null,
			filters: Object.fromEntries(
				fields.flatMap((field) => {
					const value = query[field as keyof InsightSourceBreakdownQuery];
					return typeof value === 'string' ? [[field, value]] : [];
				}),
			),
			exclude: (query.exclude ?? []).filter((item) => fields.includes(item.slice(0, item.indexOf(':')))),
			numeric: new Set(
				INSIGHT_CONDITION_FIELDS[query.source].filter((field) => field.numeric).map((field) => field.key),
			),
		});
	}
}
