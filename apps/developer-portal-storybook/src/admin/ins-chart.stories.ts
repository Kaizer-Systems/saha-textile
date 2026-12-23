import type { Meta, StoryObj } from '@storybook/angular';

import type { InsightBreakdownRow } from '@saha-textile/contracts';

import { readChartTokens } from '../../../admin/src/app/core/insights/chart-tokens';
import type { Words } from '../../../admin/src/app/features/insights/charts/base';
import { bestSellers, busyHours, payments } from '../../../admin/src/app/features/insights/charts/everyday';
import { InsChart } from '../../../admin/src/app/shared/ui/ins-chart/ins-chart';
import adminWords from '../../../admin/public/assets/i18n/en.json';

/**
 * The chart frame every Business Insights chart is drawn in (`app-ins-chart`). It loads ECharts on
 * first use, resizes with its box, redraws in the other colours when dark mode or the patterns switch
 * changes, and keeps the old picture dimmed while new figures load.
 *
 * Click the chart, or Tab to it, and use ← → to move between items; Enter picks one, and the menu key
 * or Shift+F10 opens the item menu. A press held on a mark opens the menu on a phone. The stories draw
 * with the admin's own chart builders, its English words and made-up figures.
 */
const words = adminWords as Record<string, string>;
const w: Words = (key, params) =>
	(words[key] ?? key).replace(/{{\s*(\w+)\s*}}/g, (_, name: string) => String(params?.[name] ?? ''));

function row(key: string, value: number, split: string | null = null): InsightBreakdownRow {
	return { key, label: key, splitKey: split, splitLabel: split, value, compareValue: null };
}

const sarees: InsightBreakdownRow[] = [
	row('Red Banarasi Katan silk', 184_500, 'Banarasi'),
	row('Off-white Tant with red border', 96_200, 'Tant'),
	row('Mustard Baluchari silk', 152_000, 'Baluchari'),
	row('Teal Organza Banarasi', 121_300, 'Banarasi'),
	row('Blue Dhakai Jamdani', 138_900, 'Jamdani'),
	row('Pink Kantha stitch silk', 87_400, 'Kantha'),
	row('Green Tant with temple border', 64_800, 'Tant'),
	row('Maroon Baluchari with gold', 110_600, 'Baluchari'),
];

const paidWith: InsightBreakdownRow[] = [
	row('ccavenue', 612_000),
	row('paypal', 214_000),
	row('upi', 98_500),
	row('cash', 41_200),
	row('onAccount', 36_000),
];

/** Orders per hour (split) and weekday (key), Monday = 0, with a Saturday-evening rush. */
const hours: InsightBreakdownRow[] = Array.from({ length: 7 * 24 }, (_, index) => {
	const day = Math.floor(index / 24);
	const hour = index % 24;
	const daytime = hour >= 10 && hour <= 22 ? 4 + ((hour * 7 + day * 3) % 9) : (hour + day) % 2;
	const rush = day === 5 && hour >= 18 && hour <= 21 ? 14 : 0;
	return row(String(day), daytime + rush, String(hour));
});

const meta = {
	title: 'Admin/Insights/Chart Frame',
	component: InsChart,
	tags: ['autodocs'],
	parameters: {
		application: 'admin',
	},
	args: {
		height: 300,
		label: 'Best sellers, last 30 days. Use the left and right arrow keys to move between sarees.',
		loading: false,
		replace: false,
		placing: false,
	},
	render: (args) => ({
		props: { ...args, option: bestSellers(readChartTokens(document), w, sarees, false, 'en', false) },
	}),
} satisfies Meta<InsChart>;

export default meta;
type Story = StoryObj<InsChart>;

/** Best sellers: bars coloured by kind of saree, the same colour for a kind on every chart. */
export const BestSellers: Story = {};

/** New figures on their way: the old picture stays, dimmed, and moves to the new values when they arrive. */
export const Loading: Story = {
	args: { loading: true },
};

/** How people paid, as a ring: a set-off is never a payment, so it never shows here. */
export const HowTheyPaid: Story = {
	args: { label: 'How people paid, last 30 days.', height: 260 },
	render: (args) => ({
		props: { ...args, option: payments(readChartTokens(document), w, paidWith) },
	}),
};

/** Busy days and hours, as a heat grid: darker squares are busier hours. */
export const BusyHours: Story = {
	args: { label: 'Orders by weekday and hour, last 90 days.', height: 280 },
	render: (args) => ({
		props: { ...args, option: busyHours(readChartTokens(document), w, hours) },
	}),
};

/** Stripes and dots on every mark, for the patterns switch, so nothing depends on colour alone. */
export const WithPatterns: Story = {
	render: (args) => ({
		props: {
			...args,
			option: bestSellers(readChartTokens(document, true), w, sarees, false, 'en', false),
		},
	}),
};
