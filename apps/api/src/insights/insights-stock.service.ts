import { Inject, Injectable } from '@nestjs/common';
import {
	type InsightAbcResponse,
	type InsightAgeingResponse,
	type InsightKindValueResponse,
	type InsightLabel,
	type InsightMatrixResponse,
	type InsightPortfolioResponse,
	type InsightQuery,
	type InsightRange,
	type InsightReorderResponse,
	type InsightRestockResponse,
	type InsightRestockRow,
	type InsightRisingResponse,
	type InsightSellThroughResponse,
	type InsightSeason,
	type InsightStockOutsResponse,
	type InsightSupplierResponse,
} from '@saha-textile/contracts';
import {
	abcClasses,
	addDays,
	eachDay,
	gmroi,
	growthRate,
	type InsightStockItem,
	lastYear,
	measureValue,
	mean,
	restockAdvice,
	sellThrough,
	stockOutRuns,
	tidy,
	weekStart,
	weeksOfCover,
	xyzClass,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { InsightsContext, type InsightsContextApi } from './insights-context';
import { titleOf } from './insights-sales.service';

/** Lead time assumed for a saree no purchase order has delivered yet. */
export const DEFAULT_LEAD_DAYS = 14;
const DAY_MS = 86_400_000;
const daysFrom = (from: string, to: string) =>
	Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** The kind a variant belongs to at the settings' level. */
export function kindOf(item: Pick<InsightStockItem, 'categoryPath'>, level: number): string | null {
	if (!item.categoryPath.length) return null;
	return item.categoryPath[Math.min(level, item.categoryPath.length) - 1] as string;
}

/** A season's name without its year, so "Puja 2026" and "Puja 2025" match. */
export const seasonFamily = (season: InsightSeason) =>
	season.name.en
		.replace(/\d+/g, '')
		.replace(/[\s–-]+$/g, '')
		.trim()
		.toLowerCase();

/** The latest season that has begun, and the latest earlier one of the same name. */
export function seasonPair(
	seasons: readonly InsightSeason[],
	today: string,
): { current: InsightSeason | null; previous: InsightSeason | null } {
	const begun = seasons.filter((season) => season.from <= today).sort((a, b) => b.from.localeCompare(a.from));
	const current = begun[0] ?? null;
	const previous = current
		? (begun.find((season) => season.id !== current.id && seasonFamily(season) === seasonFamily(current)) ?? null)
		: null;
	return { current, previous };
}

/** Figures for the Products & stock tab and the Deep dive groups B and C. */
@Injectable()
export class InsightsStockService {
	constructor(@Inject(InsightsContext) private readonly ctx: InsightsContextApi) {}

	private get repo() {
		return this.ctx.repo;
	}

	/** What each variant sold per day over a range, zeros filled: pieces, or metres of fabric, as its stock is counted. */
	private async dailySold(range: InsightRange): Promise<Map<string, number[]>> {
		const days = eachDay(range);
		const index = new Map(days.map((day, position) => [day, position]));
		const out = new Map<string, number[]>();
		for (const row of await this.repo.variantDaily(range)) {
			const list = out.get(row.variantId) ?? new Array<number>(days.length).fill(0);
			const at = index.get(row.day) as number;
			list[at] = (list[at] as number) + row.measured;
			out.set(row.variantId, list);
		}
		return out;
	}

	/** The stock on sale in the shop: what can run out, sell out or be ordered again. */
	private async onSale(): Promise<InsightStockItem[]> {
		return (await this.repo.stock()).filter((item) => item.onSale);
	}

	private async kindLabels(ids: readonly string[]): Promise<Record<string, InsightLabel>> {
		return this.repo.labels('kind', ids);
	}

	/* --------------------------------------------------- E6 restock ---- */

	private async restockRows(): Promise<InsightRestockRow[]> {
		const today = this.ctx.today();
		const [stock, daily] = await Promise.all([
			this.onSale(),
			this.dailySold({ from: addDays(today, -27), to: today }),
		]);
		return stock
			.flatMap((item) => {
				const sold = daily.get(item.variantId);
				if (!sold) return [];
				const leadDays = Math.round(item.leadDays ?? DEFAULT_LEAD_DAYS);
				const advice = restockAdvice({
					inStock: item.inStock,
					onOrder: item.onOrder,
					dailyPieces: sold,
					leadDays,
				});
				return [
					{
						productId: item.productId,
						variantId: item.variantId,
						title: item.title,
						sku: item.sku,
						soldBy: item.soldBy,
						inStock: item.inStock,
						perWeek: tidy(advice.perWeek),
						daysLeft: advice.daysLeft === null ? null : tidy(advice.daysLeft),
						leadDays,
						reorderPoint: advice.reorderPoint,
						suggestQty: advice.suggestQty,
						supplier: item.supplier,
						status: advice.status,
					},
				];
			})
			.sort(
				(a, b) =>
					(a.daysLeft ?? Number.POSITIVE_INFINITY) - (b.daysLeft ?? Number.POSITIVE_INFINITY) ||
					a.sku.localeCompare(b.sku),
			);
	}

	async restock(principal: AuthenticatedPrincipal | undefined): Promise<InsightRestockResponse> {
		await this.ctx.allow(principal, ['overview', 'products']);
		const refreshedAt = await this.ctx.fresh();
		return { rows: (await this.restockRows()).slice(0, 30), refreshedAt };
	}

	/* ------------------------------------------------- E7 stock-outs ---- */

	async stockOuts(principal: AuthenticatedPrincipal | undefined): Promise<InsightStockOutsResponse> {
		await this.ctx.allow(principal, ['products', 'deep']);
		await this.ctx.fresh();
		const to = this.ctx.today();
		const range = { from: addDays(to, -89), to };
		const [rows, stock] = await Promise.all([this.repo.variantDaily(range), this.onSale()]);
		const sales = new Map<string, number>();
		for (const row of rows) sales.set(row.variantId, (sales.get(row.variantId) ?? 0) + row.sales);
		const top = stock
			.filter((item) => sales.has(item.variantId))
			.sort((a, b) => (sales.get(b.variantId) as number) - (sales.get(a.variantId) as number))
			.slice(0, 40);
		const balances = await this.repo.balances(
			top.map((item) => item.variantId),
			range,
		);
		const days = eachDay(range);
		const items = top
			.map((item) => {
				const line = balances.get(item.variantId) as number[];
				const runs = stockOutRuns(days, line);
				const inStockDays = line.filter((balance) => balance > 0).length;
				const outDays = days.length - inStockDays;
				const perDay = inStockDays ? (sales.get(item.variantId) as number) / inStockDays : 0;
				return {
					productId: item.productId,
					variantId: item.variantId,
					title: item.title,
					runs,
					missedSales: tidy(outDays * perDay),
				};
			})
			.filter((item) => item.runs.length >= 2)
			.sort((a, b) => b.missedSales - a.missedSales)
			.slice(0, 10);
		return { ...range, items };
	}

	/* -------------------------------------------------- E8 not selling ---- */

	async ageing(principal: AuthenticatedPrincipal | undefined): Promise<InsightAgeingResponse> {
		const viewer = await this.ctx.allow(principal, ['products', 'overview']);
		await this.ctx.fresh();
		const today = this.ctx.today();
		const cost = viewer.permissions.has('stock.cost');
		const stock = await this.repo.stock();
		const rows = new Map<string, number[]>();
		for (const item of stock) {
			if (item.inStock <= 0) continue;
			const kind = kindOf(item, viewer.settings.kindLevel) ?? 'none';
			// Stock that has never sold has waited since it came in, so a saree received last week is not old stock.
			const since = item.lastSoldDay ?? item.onShelfSince;
			const age = since ? daysFrom(since, today) : Number.POSITIVE_INFINITY;
			const bucket = age <= 30 ? 0 : age <= 90 ? 1 : age <= 180 ? 2 : 3;
			const values = rows.get(kind) ?? [0, 0, 0, 0];
			values[bucket] = (values[bucket] as number) + (cost ? item.valueAtCost : item.inStock);
			rows.set(kind, values);
		}
		const labels = await this.kindLabels([...rows.keys()]);
		return {
			basis: cost ? 'cost' : 'pieces',
			metres: !cost && stock.some((item) => item.inStock > 0 && item.soldBy === 'metre'),
			rows: [...rows.entries()]
				.map(([kindId, values]) => ({ kindId, label: labels[kindId] ?? kindId, values: values.map(tidy) }))
				.sort((a, b) => b.values.reduce((x, y) => x + y, 0) - a.values.reduce((x, y) => x + y, 0)),
		};
	}

	/* ------------------------------------------- D17 weeks of stock ---- */

	async cover(principal: AuthenticatedPrincipal | undefined): Promise<InsightKindValueResponse> {
		const viewer = await this.ctx.allow(principal, ['deep', 'products']);
		const refreshedAt = await this.ctx.fresh();
		const today = this.ctx.today();
		const range = { from: addDays(today, -55), to: today };
		const [stock, daily] = await Promise.all([this.onSale(), this.dailySold(range)]);
		const kinds = new Map<string, { stock: number; sold: number }>();
		for (const item of stock) {
			const kind = kindOf(item, viewer.settings.kindLevel);
			if (!kind) continue;
			const entry = kinds.get(kind) ?? { stock: 0, sold: 0 };
			entry.stock += Math.max(0, item.inStock);
			entry.sold += (daily.get(item.variantId) ?? []).reduce((total, sold) => total + sold, 0);
			kinds.set(kind, entry);
		}
		const labels = await this.kindLabels([...kinds.keys()]);
		return {
			range,
			compareRange: null,
			refreshedAt,
			rows: [...kinds.entries()].map(([kindId, entry]) => {
				const weeks = weeksOfCover(entry.stock, entry.sold / 8);
				return { kindId, label: labels[kindId] ?? kindId, value: weeks === null ? null : tidy(weeks) };
			}),
		};
	}

	/* ------------------------------------------------ D10 sell-through ---- */

	private async sellThroughByKind(
		range: InsightRange,
		level: number,
		stock: InsightStockItem[],
	): Promise<Map<string, number | null>> {
		const [opening, received, daily] = await Promise.all([
			this.repo.openingStock(range.from),
			this.repo.received(range),
			this.dailySold(range),
		]);
		const kinds = new Map<string, { sold: number; opening: number; received: number }>();
		for (const item of stock) {
			const kind = kindOf(item, level);
			if (!kind) continue;
			const entry = kinds.get(kind) ?? { sold: 0, opening: 0, received: 0 };
			entry.sold += (daily.get(item.variantId) ?? []).reduce((total, sold) => total + sold, 0);
			entry.opening += opening.get(item.variantId) ?? 0;
			entry.received += received.get(item.variantId) ?? 0;
			kinds.set(kind, entry);
		}
		return new Map(
			[...kinds.entries()].map(([kind, entry]) => {
				const value = sellThrough(entry.sold, entry.opening, entry.received);
				return [kind, value === null ? null : tidy(value * 100)];
			}),
		);
	}

	async sellThrough(principal: AuthenticatedPrincipal | undefined): Promise<InsightSellThroughResponse> {
		const viewer = await this.ctx.allow(principal, ['deep', 'products']);
		await this.ctx.fresh();
		const today = this.ctx.today();
		const { current, previous } = seasonPair(viewer.settings.seasons, today);
		if (!current) return { previous: null, current: null, rows: [] };
		const stock = await this.repo.stock();
		const clip = (season: InsightSeason) => ({ from: season.from, to: season.to < today ? season.to : today });
		const [now, then] = await Promise.all([
			this.sellThroughByKind(clip(current), viewer.settings.kindLevel, stock),
			previous
				? this.sellThroughByKind(clip(previous), viewer.settings.kindLevel, stock)
				: new Map<string, number | null>(),
		]);
		const kinds = [...new Set([...now.keys(), ...then.keys()])];
		const labels = await this.kindLabels(kinds);
		return {
			current,
			previous,
			rows: kinds.map((kindId) => ({
				kindId,
				label: labels[kindId] ?? kindId,
				previous: then.get(kindId) ?? null,
				current: now.get(kindId) ?? null,
			})),
		};
	}

	/* --------------------------------------------- D12 fabric × colour ---- */

	async fabricColour(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightQuery,
	): Promise<InsightMatrixResponse> {
		const viewer = await this.ctx.allow(principal, ['deep', 'products']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const { fabric, colour } = viewer.settings.attributeRoles;
		if (!fabric || !colour)
			return {
				range,
				compareRange,
				refreshedAt,
				needsSetting: true,
				rows: [],
				columns: [],
				labels: {},
				cells: [],
			};
		const [stock, opening, received, daily] = await Promise.all([
			this.repo.stock(),
			this.repo.openingStock(range.from),
			this.repo.received(range),
			this.dailySold(range),
		]);
		const cells = new Map<string, { row: string; column: string; sold: number; base: number }>();
		for (const item of stock) {
			const row = item.terms[fabric];
			const column = item.terms[colour];
			if (!row || !column) continue;
			const key = `${row}\u0000${column}`;
			const cell = cells.get(key) ?? { row, column, sold: 0, base: 0 };
			cell.sold += (daily.get(item.variantId) ?? []).reduce((total, sold) => total + sold, 0);
			cell.base += (opening.get(item.variantId) ?? 0) + (received.get(item.variantId) ?? 0);
			cells.set(key, cell);
		}
		const list = [...cells.values()].filter((cell) => cell.base > 0 || cell.sold > 0);
		const rows = [...new Set(list.map((cell) => cell.row))].sort();
		const columns = [...new Set(list.map((cell) => cell.column))].sort();
		const [rowLabels, columnLabels] = await Promise.all([
			this.repo.labels('fabric', rows),
			this.repo.labels('colour', columns),
		]);
		return {
			range,
			compareRange,
			refreshedAt,
			needsSetting: false,
			rows,
			columns,
			labels: { ...rowLabels, ...columnLabels },
			cells: list.map((cell) => ({
				row: cell.row,
				column: cell.column,
				value: tidy((sellThrough(cell.sold, cell.base, 0) ?? 1) * 100),
				pieces: tidy(cell.sold),
			})),
		};
	}

	/* ------------------------------------------------------ D11 GMROI ---- */

	async gmroi(principal: AuthenticatedPrincipal | undefined, query: InsightQuery): Promise<InsightKindValueResponse> {
		const viewer = await this.ctx.allow(principal, ['deep']);
		this.ctx.need(viewer, 'stock.cost');
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const [groups, stock] = await Promise.all([
			this.repo.grouped(this.ctx.slice(range, query), 'kind', null),
			this.repo.stock(),
		]);
		const value = new Map<string, number>();
		for (const item of stock) {
			const kind = kindOf(item, viewer.settings.kindLevel);
			if (kind) value.set(kind, (value.get(kind) ?? 0) + item.valueAtCost);
		}
		const rows = groups.filter((row) => row.key !== null);
		const labels = await this.kindLabels(rows.map((row) => String(row.key)));
		return {
			range,
			compareRange,
			refreshedAt,
			rows: rows.map((row) => {
				const kindId = String(row.key);
				const ratio = gmroi(measureValue('margin', row.sums), value.get(kindId) ?? 0);
				return { kindId, label: labels[kindId] ?? kindId, value: ratio === null ? null : tidy(ratio) };
			}),
		};
	}

	/* ------------------------------------------- D19 missed sales ---- */

	async missed(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightQuery,
	): Promise<InsightKindValueResponse> {
		const viewer = await this.ctx.allow(principal, ['deep']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const [rows, stock] = await Promise.all([this.repo.variantDaily(range), this.onSale()]);
		const sales = new Map<string, number>();
		for (const row of rows) sales.set(row.variantId, (sales.get(row.variantId) ?? 0) + row.sales);
		const top = stock.filter((item) => sales.has(item.variantId)).slice(0, 300);
		const balances = await this.repo.balances(
			top.map((item) => item.variantId),
			range,
		);
		const kinds = new Map<string, number>();
		for (const item of top) {
			const kind = kindOf(item, viewer.settings.kindLevel);
			if (!kind) continue;
			const line = balances.get(item.variantId) as number[];
			const inStock = line.filter((balance) => balance > 0).length;
			const missed = inStock ? ((line.length - inStock) * (sales.get(item.variantId) as number)) / inStock : 0;
			kinds.set(kind, (kinds.get(kind) ?? 0) + missed);
		}
		const labels = await this.kindLabels([...kinds.keys()]);
		return {
			range,
			compareRange,
			refreshedAt,
			rows: [...kinds.entries()].map(([kindId, missed]) => ({
				kindId,
				label: labels[kindId] ?? kindId,
				value: tidy(missed),
			})),
		};
	}

	/* ------------------------------------------- D16 when to order ---- */

	async reorder(
		principal: AuthenticatedPrincipal | undefined,
		variantId: string | undefined,
	): Promise<InsightReorderResponse> {
		await this.ctx.allow(principal, ['deep', 'products']);
		await this.ctx.fresh();
		const today = this.ctx.today();
		const range = { from: addDays(today, -119), to: today };
		const rows = await this.restockRows();
		const stock = await this.onSale();
		const chosen =
			stock.find((item) => item.variantId === variantId) ??
			stock.find((item) => item.variantId === [...rows].sort((a, b) => b.perWeek - a.perWeek)[0]?.variantId);
		if (!chosen)
			return {
				variant: null,
				days: [],
				stock: [],
				reorderPoint: 0,
				safetyStock: 0,
				leadDays: DEFAULT_LEAD_DAYS,
				orders: [],
				arrivals: [],
			};
		const leadDays = Math.round(chosen.leadDays ?? DEFAULT_LEAD_DAYS);
		const [balances, daily, history] = await Promise.all([
			this.repo.balances([chosen.variantId], range),
			this.dailySold({ from: addDays(today, -27), to: today }),
			this.repo.reorderHistory(chosen.variantId, range),
		]);
		const advice = restockAdvice({
			inStock: chosen.inStock,
			onOrder: chosen.onOrder,
			dailyPieces: daily.get(chosen.variantId) ?? [0],
			leadDays,
		});
		return {
			variant: {
				productId: chosen.productId,
				variantId: chosen.variantId,
				title: chosen.title,
				sku: chosen.sku,
				soldBy: chosen.soldBy,
			},
			days: eachDay(range),
			stock: balances.get(chosen.variantId) as number[],
			reorderPoint: advice.reorderPoint,
			safetyStock: tidy(advice.safetyStock),
			leadDays,
			orders: history.orders,
			arrivals: history.arrivals,
		};
	}

	/* ------------------------------------------------ D18 suppliers ---- */

	async suppliers(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightQuery,
	): Promise<InsightSupplierResponse> {
		const viewer = await this.ctx.allow(principal, ['deep', 'products']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const cost = viewer.permissions.has('stock.cost');
		const [facts, opening, received, daily] = await Promise.all([
			this.repo.suppliers(range),
			this.repo.openingStock(range.from),
			this.repo.received(range),
			this.dailySold(range),
		]);
		return {
			range,
			compareRange,
			refreshedAt,
			rows: facts.map((fact) => {
				const sold = fact.variantIds.reduce(
					(total, id) => total + (daily.get(id) ?? []).reduce((a, b) => a + b, 0),
					0,
				);
				const base = fact.variantIds.reduce(
					(total, id) => total + (opening.get(id) ?? 0) + (received.get(id) ?? 0),
					0,
				);
				const through = sellThrough(sold, base, 0);
				return {
					supplierId: fact.supplierId,
					name: fact.name,
					leadDays: fact.leadDays.length ? tidy(mean(fact.leadDays)) : null,
					sellThrough: through === null ? null : tidy(through * 100),
					spent: cost ? tidy(fact.spent) : null,
					fillRate: fact.orderedPieces ? tidy((fact.receivedPieces / fact.orderedPieces) * 100) : null,
					returnedPieces: tidy(fact.returnedPieces),
				};
			}),
		};
	}

	/* ---------------------------------------------------- D7, D8 ABC ---- */

	async abc(principal: AuthenticatedPrincipal | undefined, query: InsightQuery): Promise<InsightAbcResponse> {
		const viewer = await this.ctx.allow(principal, ['deep', 'products']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const slice = this.ctx.slice(range, query);
		const [byWeek, byProduct] = await Promise.all([
			this.repo.grouped(slice, 'product', 'week'),
			this.repo.grouped(slice, 'product', null),
		]);
		const weeks = [...new Set(eachDay(range).map(weekStart))];
		// Steadiness is of how much sells: a cut of 20 m is not the same week as a cut of 1 m.
		const soldByWeek = new Map<string, Map<string, number>>();
		for (const row of byWeek) {
			const map = soldByWeek.get(String(row.key)) ?? new Map<string, number>();
			map.set(String(row.split), row.sums.measured);
			soldByWeek.set(String(row.key), map);
		}
		const classed = abcClasses(
			byProduct
				.filter((row) => row.key !== null)
				.map((row) => ({ productId: String(row.key), sales: row.sums.sales })),
		);
		const items = classed.map((item) => {
			const map = soldByWeek.get(item.productId) ?? new Map<string, number>();
			return { ...item, xyz: xyzClass(weeks.map((week) => map.get(week) ?? 0)) };
		});
		const titles = await this.repo.labels(
			'product',
			items.slice(0, 200).map((item) => item.productId),
		);
		const matrix = (['A', 'B', 'C'] as const).flatMap((abc) =>
			(['X', 'Y', 'Z'] as const).map((xyz) => ({
				abc,
				xyz,
				count: items.filter((item) => item.abc === abc && item.xyz === xyz).length,
			})),
		);
		return {
			range,
			compareRange,
			refreshedAt,
			items: items.slice(0, 200).map((item) => ({
				productId: item.productId,
				title: titleOf(titles[item.productId], item.productId),
				sales: tidy(item.sales),
				share: tidy(item.share * 100),
				cumulative: tidy(item.cumulative * 100),
				abc: item.abc,
				xyz: item.xyz,
			})),
			matrix,
		};
	}

	/* --------------------------------------------------- E4 rising ---- */

	async rising(principal: AuthenticatedPrincipal | undefined): Promise<InsightRisingResponse> {
		await this.ctx.allow(principal, ['overview', 'products']);
		await this.ctx.fresh();
		const today = this.ctx.today();
		const current = { from: addDays(today, -13), to: today };
		const previous = { from: addDays(today, -27), to: addDays(today, -14) };
		const [now, then] = await Promise.all([
			this.repo.grouped({ range: current, filters: {} }, 'product', 'kind'),
			this.repo.grouped({ range: previous, filters: {} }, 'product', null),
		]);
		const before = new Map(then.map((row) => [String(row.key), row.sums.pieces]));
		const ranked = now
			.filter((row) => row.key !== null && row.sums.pieces >= 2)
			.map((row) => {
				const was = before.get(String(row.key)) ?? 0;
				return {
					productId: String(row.key),
					kindId: row.split,
					previous: was,
					current: row.sums.pieces,
					growth: tidy(growthRate(row.sums.pieces, was) * 100),
				};
			})
			.sort((a, b) => b.growth - a.growth || b.current - a.current);
		const picked = [...ranked.slice(0, 5), ...ranked.slice(5).slice(-2)];
		const titles = await this.repo.labels(
			'product',
			picked.map((item) => item.productId),
		);
		return {
			previous,
			current,
			items: picked.map((item) => ({ ...item, title: titleOf(titles[item.productId], item.productId) })),
		};
	}

	/* ------------------------------------------------ D9 portfolio ---- */

	async portfolio(
		principal: AuthenticatedPrincipal | undefined,
		query: InsightQuery,
	): Promise<InsightPortfolioResponse> {
		const viewer = await this.ctx.allow(principal, ['deep']);
		const refreshedAt = await this.ctx.fresh();
		const { range, compareRange } = this.ctx.resolve(query, viewer);
		const before = compareRange ?? lastYear(range);
		const slice = this.ctx.slice(range, query);
		const cost = viewer.permissions.has('stock.cost');
		const [now, then] = await Promise.all([
			this.repo.grouped(slice, 'kind', null),
			this.repo.grouped({ ...slice, range: before }, 'kind', null),
		]);
		const was = new Map(then.map((row) => [String(row.key), row.sums.sales]));
		const rows = now.filter((row) => row.key !== null);
		const labels = await this.kindLabels(rows.map((row) => String(row.key)));
		return {
			range,
			compareRange: before,
			refreshedAt,
			rows: rows.map((row) => {
				const kindId = String(row.key);
				const prior = was.get(kindId) ?? 0;
				return {
					kindId,
					label: labels[kindId] ?? kindId,
					growth: prior > 0 ? tidy((row.sums.sales / prior - 1) * 100) : null,
					marginPct: cost ? tidy(measureValue('marginPct', row.sums)) : null,
					sales: tidy(row.sums.sales),
				};
			}),
		};
	}
}
