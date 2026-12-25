import { describe, expect, it } from 'vitest';

import { RUNNING_OUT_DAYS, sayLines } from './say';

import type { Words } from './charts/base';
import type {
	InsightOverviewResponse,
	InsightRestockResponse,
	InsightRisingResponse,
	InsightTotals,
} from '@saha-textile/contracts';

/** The Overview's strip in plain words: one good thing, one to watch, one to do today. */

const w: Words = (key, params) => (params ? `${key} ${JSON.stringify(params)}` : key);

const totals = (sales: number, orders = 12): InsightTotals => ({
	sales,
	orders,
	aov: 0,
	pieces: 0,
	customers: 0,
	newCustomers: 0,
	discounts: 0,
	returns: 0,
	margin: null,
});

function overview(sales: number, before: number | null): InsightOverviewResponse {
	return {
		range: { from: '2026-11-01', to: '2026-11-30' },
		compareRange: before === null ? null : { from: '2025-11-01', to: '2025-11-30' },
		refreshedAt: null,
		totals: totals(sales),
		compareTotals: before === null ? null : totals(before),
		granularity: 'day',
		spark: [],
	};
}

type RestockRow = InsightRestockResponse['rows'][number];
function restockRow(daysLeft: number | null, supplier: RestockRow['supplier'], title = 'Red Banarasi'): RestockRow {
	return {
		productId: 'p1',
		variantId: 'v1',
		title: { en: title, bn: `${title} (bn)` },
		sku: 'SKU-1',
		soldBy: 'piece',
		inStock: 3,
		perWeek: 4,
		daysLeft,
		leadDays: 7,
		reorderPoint: 5,
		suggestQty: 20,
		supplier,
		status: 'critical',
	};
}
const restock = (rows: RestockRow[]): InsightRestockResponse => ({ rows, refreshedAt: null });

function rising(growths: number[]): InsightRisingResponse {
	return {
		previous: { from: '2026-11-03', to: '2026-11-16' },
		current: { from: '2026-11-17', to: '2026-11-30' },
		items: growths.map((growth, index) => ({
			productId: `p${index}`,
			title: { en: `Saree ${index}` },
			kindId: null,
			previous: 10,
			current: 10 + growth / 10,
			growth,
		})),
	};
}

describe('sayLines', () => {
	it('says nothing before the overview has loaded', () => {
		expect(sayLines(w, 'en', 'last_year', undefined, restock([]), rising([]))).toEqual([]);
	});

	it('says sales went up against last year', () => {
		expect(sayLines(w, 'en', 'last_year', overview(150, 100), undefined, undefined)).toEqual([
			{ tone: 'good', text: 'ins_say_sales_up {"share":50,"than":"ins_say_than_last_year"}' },
		]);
	});

	it('counts the same sales as up, and says the period before when that is the compare', () => {
		expect(sayLines(w, 'en', 'previous', overview(100, 100), undefined, undefined)).toEqual([
			{ tone: 'good', text: 'ins_say_sales_up {"share":0,"than":"ins_say_than_before"}' },
		]);
	});

	it('marks sales that went down as something to watch', () => {
		expect(sayLines(w, 'en', 'none', overview(60, 100), undefined, undefined)).toEqual([
			{ tone: 'watch', text: 'ins_say_sales_down {"share":40,"than":"ins_say_than_before"}' },
		]);
	});

	it('gives the totals at a glance with nothing to compare against', () => {
		const glance = { tone: 'glance', text: 'ins_say_glance_text {"sales":"₹4.6 L","orders":"12"}' };
		expect(sayLines(w, 'en', 'last_year', overview(460_000, null), undefined, undefined)).toEqual([glance]);
		expect(sayLines(w, 'en', 'last_year', overview(460_000, 0), undefined, undefined)).toEqual([glance]);
	});

	it('warns about sarees running out and says what to reorder from whom', () => {
		const rows = [
			restockRow(4, { id: 's1', name: 'Kolkata Looms' }),
			restockRow(RUNNING_OUT_DAYS, null, 'Blue Jamdani'),
			restockRow(30, null),
			restockRow(null, null),
		];
		const lines = sayLines(w, 'bn', 'last_year', overview(150, 100), restock(rows), rising([40]));
		expect(lines).toEqual([
			{ tone: 'good', text: 'ins_say_sales_up {"share":50,"than":"ins_say_than_last_year"}' },
			{ tone: 'watch', text: 'ins_say_running_out {"count":2,"days":10,"name":"Red Banarasi (bn)"}' },
			{ tone: 'do', text: 'ins_say_reorder {"name":"Red Banarasi (bn)","qty":20,"supplier":"Kolkata Looms"}' },
		]);
	});

	it('says to reorder from any supplier when the top saree has none and nothing runs out soon', () => {
		const lines = sayLines(
			w,
			'en',
			'last_year',
			overview(150, 100),
			restock([restockRow(25, null), restockRow(null, null)]),
			undefined,
		);
		expect(lines).toEqual([
			{ tone: 'good', text: 'ins_say_sales_up {"share":50,"than":"ins_say_than_last_year"}' },
			{ tone: 'do', text: 'ins_say_reorder_any {"name":"Red Banarasi","qty":20}' },
		]);
	});

	it('counts a fabric sold by the metre in metres', () => {
		const said = (supplier: RestockRow['supplier']) => {
			const fabric = { ...restockRow(25, supplier, 'Tussar fabric'), soldBy: 'metre' as const };
			return sayLines(w, 'en', 'last_year', overview(150, 100), restock([fabric]), undefined)[1];
		};
		expect(said({ id: 's1', name: 'Kolkata Looms' })).toEqual({
			tone: 'do',
			text: 'ins_say_reorder_metres {"name":"Tussar fabric","qty":20,"supplier":"Kolkata Looms"}',
		});
		expect(said(null)).toEqual({
			tone: 'do',
			text: 'ins_say_reorder_any_metres {"name":"Tussar fabric","qty":20}',
		});
	});

	it('points at a saree rising fast when nothing needs reordering', () => {
		const lines = sayLines(w, 'en', 'last_year', overview(150, 100), restock([]), rising([10, 25, 37.6]));
		expect(lines[1]).toEqual({ tone: 'do', text: 'ins_say_rising {"name":"Saree 2","growth":38}' });
	});

	it('says nothing to do when no saree rises more than a quarter', () => {
		const lines = sayLines(w, 'en', 'last_year', overview(150, 100), restock([]), rising([10, 25]));
		expect(lines).toHaveLength(1);
	});
});
