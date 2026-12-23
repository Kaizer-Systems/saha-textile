import {
	Component,
	type ElementRef,
	effect,
	inject,
	input,
	NgZone,
	type OnDestroy,
	output,
	viewChild,
} from '@angular/core';

import { type ChartTokens, ChartTokensStore } from '@core/insights/chart-tokens';
import { type EChartsRuntime, loadEcharts } from '@core/insights/echarts-loader';

import type { EChartsCoreOption, EChartsType } from 'echarts/core';

/** A clicked or right-clicked mark: which series and item, and its name and value. */
export interface InsPick {
	name: string;
	value: unknown;
	dataIndex: number;
	seriesIndex: number;
	data: unknown;
}
/** A right-click (or the menu key, or a long press) on a mark, with where to open the menu. */
export interface InsMenuOpen extends InsPick {
	x: number;
	y: number;
}

interface EventParams {
	name?: string;
	value?: unknown;
	dataIndex?: number;
	seriesIndex?: number;
	data?: unknown;
	event?: {
		event?: { clientX?: number; clientY?: number; preventDefault?: () => void };
		offsetX?: number;
		offsetY?: number;
	};
}

export function toPick(params: EventParams): InsPick {
	return {
		name: params.name ?? '',
		value: params.value,
		dataIndex: params.dataIndex ?? -1,
		seriesIndex: params.seriesIndex ?? 0,
		data: params.data,
	};
}

/** The first series' items, for the keyboard layer. */
function firstSeriesData(option: EChartsCoreOption | null): unknown[] {
	const series = (option as { series?: Array<{ data?: unknown[] }> } | null)?.series;
	return series?.[0]?.data ?? [];
}

/** How long a press must last to open the menu on a phone. */
export const LONG_PRESS_MS = 550;

/**
 * The chart frame of Business Insights (brief "Genuinely custom" 1, 2): draws an ECharts picture,
 * resizes with its box, redraws in the other colours when dark mode or the patterns switch changes,
 * keeps the old picture dimmed while new figures load, and adds the keyboard layer ECharts lacks
 * (← → move between items, Enter picks one, the menu key or Shift+F10 opens the item menu). A press
 * held on a mark opens the menu too, for phones.
 */
@Component({
	selector: 'app-ins-chart',
	template: `
		<div
			#host
			class="ins-chart"
			[class.ins-chart-loading]="loading()"
			[class.ins-chart-placing]="placing()"
			[style.height.px]="height()"
			tabindex="0"
			role="img"
			[attr.aria-label]="label()"
			(keydown)="key($event)"
			(contextmenu)="$event.preventDefault()"
		></div>
	`,
})
export class InsChart implements OnDestroy {
	readonly option = input<EChartsCoreOption | null>(null);
	readonly height = input(260);
	readonly label = input('');
	readonly loading = input(false);
	/** Replace the whole picture (a change of chart type) rather than move to new values. */
	readonly replace = input(false);
	/** A click on the plot picks a place on the time axis (adding a timeline note, X10). */
	readonly placing = input(false);
	readonly pick = output<InsPick>();
	readonly menu = output<InsMenuOpen>();
	readonly zoom = output<{ start: number; end: number }>();
	/** The clicked place's value on the first x axis, while `placing`. */
	readonly place = output<number>();
	/** The frame's size, whenever it changes. */
	readonly sized = output<{ width: number; height: number }>();

	private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('host');
	private readonly zone = inject(NgZone);
	private readonly colours = inject(ChartTokensStore);
	private chart: EChartsType | null = null;
	private observer: ResizeObserver | null = null;
	private lastTokens: ChartTokens | null = null;
	private focused = -1;
	private press: ReturnType<typeof setTimeout> | null = null;

	constructor() {
		effect(() => {
			const option = this.option();
			const tokens = this.colours.tokens();
			void this.draw(option, tokens);
		});
	}

	/** The live chart, for tests and for the download button. */
	instance(): EChartsType | null {
		return this.chart;
	}

	private menuAt(chart: EChartsType, params: EventParams, x: number, y: number): void {
		this.openMenu(chart, { ...toPick(params), x, y });
	}

	/** Opens the item menu; the mark's tooltip steps aside so it never covers the menu. */
	private openMenu(chart: EChartsType, open: InsMenuOpen): void {
		chart.dispatchAction({ type: 'hideTip' });
		this.zone.run(() => this.menu.emit(open));
	}

	private create(element: HTMLDivElement, echarts: EChartsRuntime): EChartsType {
		const chart = echarts.init(element, null, { renderer: 'canvas' });
		chart.on('click', (params) => this.zone.run(() => this.pick.emit(toPick(params as EventParams))));
		chart.on('contextmenu', (params) => {
			const event = (params as EventParams).event?.event;
			event?.preventDefault?.();
			this.menuAt(chart, params as EventParams, event?.clientX ?? 0, event?.clientY ?? 0);
		});
		chart.on('mousedown', (params) => {
			this.release();
			const at = (params as EventParams).event;
			const box = element.getBoundingClientRect();
			this.press = setTimeout(
				() =>
					this.menuAt(
						chart,
						params as EventParams,
						box.left + (at?.offsetX ?? 0),
						box.top + (at?.offsetY ?? 0),
					),
				LONG_PRESS_MS,
			);
		});
		chart.on('mouseup', () => this.release());
		chart.on('globalout', () => this.release());
		chart.on('datazoom', () => {
			const zoom = (chart.getOption() as { dataZoom?: Array<{ startValue?: number; endValue?: number }> })
				.dataZoom?.[0];
			this.zone.run(() => this.zoom.emit({ start: zoom?.startValue ?? 0, end: zoom?.endValue ?? 0 }));
		});
		chart.getZr().on('click', (event: { offsetX: number; offsetY: number }) => {
			if (!this.placing() || !chart.containPixel('grid', [event.offsetX, event.offsetY])) return;
			// An axis converts one pixel position, not a point: given [x, y] it answered NaN, so no day could ever be
			// picked for a note (brief "Dropdowns, alerts and screen polish", ins-note, 19 Dec 2026).
			const x = chart.convertFromPixel({ xAxisIndex: 0 }, event.offsetX) as unknown;
			if (typeof x === 'number' && Number.isFinite(x)) this.zone.run(() => this.place.emit(x));
		});
		this.observer = new ResizeObserver((entries) => {
			chart.resize();
			const box = (entries[0] as ResizeObserverEntry).contentRect;
			this.zone.run(() => this.sized.emit({ width: box.width, height: box.height }));
		});
		this.observer.observe(element);
		return chart;
	}

	private release(): void {
		if (this.press) clearTimeout(this.press);
		this.press = null;
	}

	private async draw(option: EChartsCoreOption | null, tokens: ChartTokens): Promise<void> {
		if (!option) return;
		const echarts = await loadEcharts();
		const element = this.host().nativeElement;
		// Text is measured once; measured before the web font arrives, labels and legends overlap.
		await element.ownerDocument.fonts?.ready;
		this.zone.runOutsideAngular(() => {
			this.chart ??= this.create(element, echarts);
			// New colours (dark mode or patterns switched) replace the picture rather than blend old and new.
			const recoloured = this.lastTokens !== null && this.lastTokens !== tokens;
			this.lastTokens = tokens;
			this.chart.setOption(option, { notMerge: this.replace() || recoloured });
		});
	}

	/** The keyboard layer. */
	key(event: KeyboardEvent): void {
		const chart = this.chart;
		const items = firstSeriesData(this.option());
		if (!chart || !items.length) return;
		if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
			event.preventDefault();
			chart.dispatchAction({ type: 'downplay', seriesIndex: 0 });
			const step = event.key === 'ArrowRight' ? 1 : -1;
			this.focused = this.focused < 0 ? 0 : (this.focused + step + items.length) % items.length;
			chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: this.focused });
			chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: this.focused });
			return;
		}
		if (this.focused < 0) return;
		const item = items[this.focused] as { name?: string; value?: unknown } | number | null;
		const pick: InsPick = {
			name: typeof item === 'object' && item !== null ? (item.name ?? '') : '',
			value: typeof item === 'object' && item !== null ? item.value : item,
			dataIndex: this.focused,
			seriesIndex: 0,
			data: item,
		};
		if (event.key === 'Enter') this.pick.emit(pick);
		if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
			event.preventDefault();
			const box = this.host().nativeElement.getBoundingClientRect();
			this.openMenu(chart, { ...pick, x: box.left + box.width / 2, y: box.top + box.height / 2 });
		}
	}

	/** The picture as a PNG data address, on the page's background. */
	picture(background: string): string | null {
		return this.chart ? this.chart.getDataURL({ pixelRatio: 2, backgroundColor: background }) : null;
	}

	ngOnDestroy(): void {
		this.release();
		this.observer?.disconnect();
		this.chart?.dispose();
		this.chart = null;
	}
}
