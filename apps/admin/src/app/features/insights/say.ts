import { count, inrShort, nameIn, type Words } from './charts/base';

import type {
	InsightCompare,
	InsightOverviewResponse,
	InsightRestockResponse,
	InsightRisingResponse,
} from '@saha-textile/contracts';

/** One line of the Overview's plain-words strip. */
export interface SayLine {
	tone: 'good' | 'watch' | 'do' | 'glance';
	text: string;
}

/** Sarees that will sell out within this many days count as "running out". */
export const RUNNING_OUT_DAYS = 10;

/**
 * The green strip on the Overview (brief "The strip in plain words"): one good thing, one thing to watch
 * and one thing to do today, written from the numbers with fixed sentences in the page's language. No AI
 * and no outside service; the same numbers always give the same words.
 */
export function sayLines(
	w: Words,
	lang: string,
	compare: InsightCompare,
	overview: InsightOverviewResponse | undefined,
	restock: InsightRestockResponse | undefined,
	rising: InsightRisingResponse | undefined,
): SayLine[] {
	if (!overview) return [];
	const lines: SayLine[] = [];
	const before = overview.compareTotals?.sales ?? 0;
	if (before > 0) {
		const change = (overview.totals.sales / before - 1) * 100;
		const than = w(compare === 'last_year' ? 'ins_say_than_last_year' : 'ins_say_than_before');
		lines.push({
			tone: change >= 0 ? 'good' : 'watch',
			text: w(change >= 0 ? 'ins_say_sales_up' : 'ins_say_sales_down', {
				share: Math.abs(Math.round(change)),
				than,
			}),
		});
	} else {
		lines.push({
			tone: 'glance',
			text: w('ins_say_glance_text', {
				sales: inrShort(overview.totals.sales),
				orders: count(overview.totals.orders),
			}),
		});
	}
	const rows = restock?.rows ?? [];
	const soon = rows.filter((row) => row.daysLeft !== null && row.daysLeft <= RUNNING_OUT_DAYS);
	const top = rows[0];
	if (top && soon.length)
		lines.push({
			tone: 'watch',
			text: w('ins_say_running_out', {
				count: soon.length,
				days: RUNNING_OUT_DAYS,
				name: nameIn(top.title, lang),
			}),
		});
	const climber = rising?.items.find((item) => item.growth > 25);
	if (top) {
		const name = nameIn(top.title, lang);
		const metres = top.soldBy === 'metre' ? '_metres' : '';
		lines.push({
			tone: 'do',
			text: top.supplier
				? w(`ins_say_reorder${metres}`, { name, qty: top.suggestQty, supplier: top.supplier.name })
				: w(`ins_say_reorder_any${metres}`, { name, qty: top.suggestQty }),
		});
	} else if (climber) {
		lines.push({
			tone: 'do',
			text: w('ins_say_rising', { name: nameIn(climber.title, lang), growth: Math.round(climber.growth) }),
		});
	}
	return lines;
}
