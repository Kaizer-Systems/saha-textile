import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { InsightDimension, InsightLabel, InsightRange } from '@saha-textile/contracts';
import {
	INSIGHT_REPORT_AREAS,
	type InsightReportDataset,
	type InsightSummaryLine,
	REPORT_COST_FIELDS,
	type ReportRow,
	type ReportValue,
	tidy,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { InsightsContext, type InsightsContextApi } from './insights-context';
import { kindOf } from './insights-stock.service';

/** The most summary lines one report reads; a longer period is refused, to be narrowed. */
export const REPORT_LINE_LIMIT = 50_000;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const paise = (inr: number) => Math.round(inr * 100);

/** A label as report text: its English name, else the key. */
export function labelText(label: InsightLabel | undefined, key: string): string {
	if (typeof label === 'string') return label;
	return label?.en || key;
}

type Row = Record<string, ReportValue>;
type Names = (dim: InsightDimension, key: string | null) => string | null;

/** What a sale or a return line is described by, the same for every sales source. */
function describe(line: InsightSummaryLine, name: Names, order: string, customer: string | null): Row {
	const d = line.dims;
	return {
		date: line.date,
		month: line.date.slice(0, 7),
		weekday: WEEKDAYS[d.weekday] as string,
		hour: d.hour === null ? null : String(d.hour).padStart(2, '0'),
		order,
		customer,
		customerType: d.customerType,
		product: name('product', d.productId),
		kind: name('kind', d.kindId),
		category: name('category', d.categoryId),
		fabric: name('fabric', d.fabric),
		colour: name('colour', d.colour),
		occasion: name('occasion', d.occasion),
		state: d.stateName ?? d.state,
		city: d.city,
		country: d.country,
		market: d.market,
		channel: d.channel,
		payment: d.payment,
		currency: d.currency,
		priceBand: d.priceBand,
		saleEvent: name('saleEvent', d.saleEventId),
		coupon: d.coupons.join(', ') || null,
		supplier: name('supplier', d.supplierId),
		// A counter bill's salesman, by the name the bill keeps; none on other orders.
		salesman: d.salesman ?? null,
	};
}

/** A sale line's money in paise; cost and margin only for those who may see what goods cost. */
function money(line: InsightSummaryLine): Row {
	const m = line.metrics;
	const n = (key: string) => m[key] ?? 0;
	return {
		pieces: n('pieces'),
		sales: paise(n('sales')),
		taxable: paise(n('taxable')),
		gst: paise(n('gst')),
		discount: paise(n('coupon') + n('saleDiscount')),
		cost: paise(n('cost')),
		margin: paise(n('taxable') - n('cost')),
	};
}

const SUMMED = ['pieces', 'sales', 'taxable', 'gst', 'discount', 'cost', 'margin'];

/** Lines folded by a key: the first line describes the group, the money is added up. */
function fold(rows: readonly Row[], keyOf: (row: Row) => string | null): Map<string, { row: Row; lines: Row[] }> {
	const groups = new Map<string, { row: Row; lines: Row[] }>();
	for (const row of rows) {
		const key = keyOf(row);
		if (key === null) continue;
		const group = groups.get(key);
		if (!group) {
			groups.set(key, { row: { ...row }, lines: [row] });
			continue;
		}
		for (const field of SUMMED) group.row[field] = Number(group.row[field]) + Number(row[field]);
		group.lines.push(row);
	}
	return groups;
}

/**
 * Business Insights B3: the report builder's new sources. Order lines, orders, customers and returns are read
 * from the sales summaries (brought up to date first); stock, purchases and shipments from what Insights
 * already reads. Open to those who hold `insights.index`, see the Insights Reports tab and may see the source's own
 * area (orders, customers, stock or purchases: `INSIGHT_REPORT_AREAS`); cost, margin, stock
 * value and spend stay empty without `stock.cost`, and customers are named only for those who may see Customers.
 */
@Injectable()
export class InsightsReportSources {
	constructor(@Inject(InsightsContext) private readonly ctx: InsightsContextApi) {}

	private get repo() {
		return this.ctx.repo;
	}

	async rows(
		dataset: InsightReportDataset,
		from: string,
		to: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<ReportRow[]> {
		const viewer = await this.ctx.viewer(principal);
		if (!viewer.permissions.has('insights.index') || !viewer.tabs.includes('reports'))
			throw new ForbiddenException(accountsRefusal('report_source_not_allowed'));
		// The rows are the area's own records: a saved report shared with someone outside it says so, never shows them.
		if (!viewer.permissions.has(INSIGHT_REPORT_AREAS[dataset]))
			throw new ForbiddenException(accountsRefusal('report_area_not_allowed'));
		const range = { from, to };
		const rows = await this.read(
			dataset,
			range,
			viewer.permissions.has('customer.index'),
			viewer.settings.kindLevel,
		);
		if (viewer.permissions.has('stock.cost')) return rows;
		return rows.map((row) => ({
			...row,
			...Object.fromEntries(REPORT_COST_FIELDS.filter((key) => key in row).map((key) => [key, null])),
		}));
	}

	private read(dataset: InsightReportDataset, range: InsightRange, named: boolean, level: number): Promise<Row[]> {
		if (dataset === 'stock') return this.stock(level);
		if (dataset === 'purchases') return this.purchases(range);
		if (dataset === 'shipments') return this.shipments(range);
		return this.sales(dataset, range, named);
	}

	/** Labels for every key the lines name, and the order numbers and customer names. */
	private async names(lines: readonly InsightSummaryLine[], named: boolean) {
		const dims: Array<[InsightDimension, (line: InsightSummaryLine) => string | null]> = [
			['product', (line) => line.dims.productId],
			['kind', (line) => line.dims.kindId],
			['category', (line) => line.dims.categoryId],
			['fabric', (line) => line.dims.fabric],
			['colour', (line) => line.dims.colour],
			['occasion', (line) => line.dims.occasion],
			['saleEvent', (line) => line.dims.saleEventId],
			['supplier', (line) => line.dims.supplierId],
		];
		const keysOf = (pick: (line: InsightSummaryLine) => string | null) =>
			[...new Set(lines.map(pick))].filter((key): key is string => !!key);
		const [labels, people] = await Promise.all([
			Promise.all(dims.map(([dim, pick]) => this.repo.labels(dim, keysOf(pick)))),
			this.repo.reportNames(
				keysOf((line) => line.dims.orderId),
				named ? keysOf((line) => line.dims.customerId) : [],
			),
		]);
		const byDim = new Map(dims.map(([dim], at) => [dim, labels[at] as Record<string, InsightLabel>]));
		const name: Names = (dim, key) =>
			key ? labelText((byDim.get(dim) as Record<string, InsightLabel>)[key], key) : null;
		return {
			name,
			order: (id: string) => people.orders[id] ?? id,
			customer: (id: string | null) => (id ? (people.customers[id] ?? id) : null),
		};
	}

	private async sales(
		dataset: 'orderLines' | 'orders' | 'customers' | 'returns',
		range: InsightRange,
		named: boolean,
	): Promise<Row[]> {
		await this.ctx.fresh();
		const lines = await this.repo.summaryLines(
			dataset === 'returns' ? 'returns' : 'sales',
			range,
			REPORT_LINE_LIMIT + 1,
		);
		if (lines.length > REPORT_LINE_LIMIT) throw new BadRequestException(accountsRefusal('report_too_large'));
		const { name, order, customer } = await this.names(lines, named);
		const described = (line: InsightSummaryLine) =>
			describe(line, name, order(line.dims.orderId), customer(line.dims.customerId));
		if (dataset === 'returns')
			return lines.map((line) => ({
				...described(line),
				returnedPieces: tidy(line.metrics['returnedPieces'] ?? 0),
				returned: paise(line.metrics['returns'] ?? 0),
			}));
		const rows = lines.map((line) => ({
			...described(line),
			...money(line),
			customerKey: line.dims.customerId,
			orderKey: line.dims.orderId,
		}));
		if (dataset === 'orderLines') return rows;
		if (dataset === 'orders')
			return [...fold(rows, (row) => row['orderKey'] as string).values()].map(({ row, lines: of }) => ({
				...row,
				lines: of.length,
			}));
		return [...fold(rows, (row) => row['customerKey'] as string | null).values()].map(({ row, lines: of }) => {
			const days = of.map((line) => line['date'] as string).sort();
			const last = of.find((line) => line['date'] === days[days.length - 1]) as Row;
			return {
				customer: row['customer'] as string,
				customerType: of.some((line) => line['customerType'] === 'new') ? 'new' : 'returning',
				firstOrder: days[0] as string,
				lastOrder: days[days.length - 1] as string,
				state: last['state'] as string | null,
				city: last['city'] as string | null,
				country: last['country'] as string,
				market: last['market'] as string,
				orders: new Set(of.map((line) => line['orderKey'])).size,
				...Object.fromEntries(SUMMED.map((field) => [field, row[field] as number])),
			};
		});
	}

	private async stock(level: number): Promise<Row[]> {
		// What is on sale, and what is not on sale but still on the shelf or on order.
		const items = (await this.repo.stock()).filter(
			(item) => item.onSale || item.inStock !== 0 || item.onOrder > 0 || item.valueAtCost > 0,
		);
		const kinds = [...new Set(items.map((item) => kindOf(item, level)))].filter((key): key is string => !!key);
		const leaves = [...new Set(items.map((item) => item.categoryPath[item.categoryPath.length - 1]))].filter(
			(key): key is string => !!key,
		);
		const [kindNames, leafNames] = await Promise.all([
			this.repo.labels('kind', kinds),
			this.repo.labels('category', leaves),
		]);
		return items.map((item) => {
			const kind = kindOf(item, level);
			const leaf = item.categoryPath[item.categoryPath.length - 1];
			return {
				product: labelText(item.title, item.productId),
				sku: item.sku,
				kind: kind ? labelText(kindNames[kind], kind) : null,
				category: leaf ? labelText(leafNames[leaf], leaf) : null,
				supplier: item.supplier?.name ?? null,
				inStock: item.inStock,
				onOrder: item.onOrder,
				leadDays: item.leadDays,
				valueAtCost: paise(item.valueAtCost),
				lastSold: item.lastSoldDay,
			};
		});
	}

	private async purchases(range: InsightRange): Promise<Row[]> {
		return (await this.repo.suppliers(range)).map((fact) => ({
			supplier: fact.name,
			orderedPieces: tidy(fact.orderedPieces),
			receivedPieces: tidy(fact.receivedPieces),
			returnedPieces: tidy(fact.returnedPieces),
			leadDays: fact.leadDays.length
				? Math.round((fact.leadDays.reduce((total, days) => total + days, 0) / fact.leadDays.length) * 10) / 10
				: null,
			variants: fact.variantIds.length,
			spent: paise(fact.spent),
		}));
	}

	private async shipments(range: InsightRange): Promise<Row[]> {
		const deliveries = await this.repo.deliveries(range);
		const { orders } = await this.repo.reportNames([...new Set(deliveries.map((item) => item.orderId))], []);
		return deliveries.map((item) => ({
			date: item.deliveredOn,
			month: item.deliveredOn.slice(0, 7),
			shippedOn: item.shippedOn,
			order: orders[item.orderId] ?? item.orderId,
			country: item.country,
			state: item.state,
			city: item.city,
			postalCode: item.postalCode,
			days: item.days,
			shipments: 1,
		}));
	}
}
