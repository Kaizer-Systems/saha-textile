import type { EChartsType } from 'echarts/core';

/** What the chart frame needs from ECharts: `init` on an element. */
export interface EChartsRuntime {
	init(element: HTMLElement, theme?: string | null, options?: { renderer?: 'canvas' | 'svg' }): EChartsType;
}

let loading: Promise<EChartsRuntime> | null = null;

/**
 * ECharts for Business Insights (owner, 2026-11-29, Q1), loaded on first use so no other admin page
 * carries it, and only with the chart types and parts the Insights pictures draw.
 */
export function loadEcharts(): Promise<EChartsRuntime> {
	loading ??= Promise.all([
		import('echarts/core'),
		import('echarts/charts'),
		import('echarts/components'),
		import('echarts/renderers'),
		import('echarts/features'),
	]).then(([core, charts, components, renderers, features]) => {
		core.use([
			charts.BarChart,
			charts.LineChart,
			charts.PieChart,
			charts.ScatterChart,
			charts.HeatmapChart,
			charts.TreemapChart,
			charts.SunburstChart,
			charts.SankeyChart,
			charts.BoxplotChart,
			charts.FunnelChart,
			charts.CustomChart,
			charts.ChordChart,
			components.GridComponent,
			components.PolarComponent,
			components.CalendarComponent,
			components.TooltipComponent,
			components.LegendComponent,
			components.VisualMapComponent,
			components.DataZoomComponent,
			components.MarkAreaComponent,
			components.MarkLineComponent,
			components.MarkPointComponent,
			components.GraphicComponent,
			components.AriaComponent,
			renderers.CanvasRenderer,
			features.UniversalTransition,
			features.LabelLayout,
			// ECharts 6 keeps the 5.x `grid.containLabel` sizing as an opt-in; the full build (the brief's
			// pictures) has it, so axis names never run off the edge.
			features.LegacyGridContainLabel,
		]);
		return core as EChartsRuntime;
	});
	return loading;
}

/** For tests: forget the loaded library. */
export function resetEchartsLoader(): void {
	loading = null;
}
