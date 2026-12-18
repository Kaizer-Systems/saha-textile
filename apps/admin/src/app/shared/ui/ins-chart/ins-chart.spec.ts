import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { ChartTokensStore } from '@core/insights/chart-tokens';

import { InsChart, type InsMenuOpen, type InsPick, LONG_PRESS_MS, toPick } from './ins-chart';

/**
 * The Insights chart frame (brief "Genuinely custom" 1, 2): draws through ECharts (stood in for here by
 * a recording chart), passes clicks, right-clicks, long presses, zooms and placed days on, resizes with
 * its box, redraws from scratch when the colours change, and adds the keyboard layer ECharts lacks.
 */

type Handler = (params?: unknown) => void;

interface ChartFake {
	element: HTMLElement;
	handlers: Record<string, Handler>;
	zr: Record<string, Handler>;
	on: Mock;
	setOption: Mock;
	getOption: Mock;
	dispatchAction: Mock;
	convertFromPixel: Mock;
	containPixel: Mock;
	getDataURL: Mock;
	resize: Mock;
	dispose: Mock;
	getZr: () => { on: (name: string, handler: Handler) => void };
}

const drawn = vi.hoisted(() => ({ charts: [] as unknown[], init: [] as unknown[][] }));

vi.mock('@core/insights/echarts-loader', () => ({
	loadEcharts: () =>
		Promise.resolve({
			init: (element: HTMLElement, ...rest: unknown[]) => {
				const chart = chartFake(element);
				drawn.charts.push(chart);
				drawn.init.push([element, ...rest]);
				return chart;
			},
		}),
}));

function chartFake(element: HTMLElement): ChartFake {
	const handlers: Record<string, Handler> = {};
	const zr: Record<string, Handler> = {};
	return {
		element,
		handlers,
		zr,
		on: vi.fn((name: string, handler: Handler) => {
			handlers[name] = handler;
		}),
		setOption: vi.fn(),
		getOption: vi.fn(() => ({})),
		dispatchAction: vi.fn(),
		convertFromPixel: vi.fn(() => 0),
		containPixel: vi.fn(() => true),
		getDataURL: vi.fn(() => 'data:image/png;base64,cGljdHVyZQ=='),
		resize: vi.fn(),
		dispose: vi.fn(),
		getZr: () => ({
			on: (name: string, handler: Handler) => {
				zr[name] = handler;
			},
		}),
	};
}

/** A ResizeObserver the spec can fire by hand (jsdom has none). */
class ResizeWatch {
	static last: ResizeWatch | null = null;
	readonly observed: Element[] = [];
	readonly disconnect = vi.fn();
	constructor(readonly callback: ResizeObserverCallback) {
		ResizeWatch.last = this;
	}
	observe(element: Element): void {
		this.observed.push(element);
	}
	unobserve(): void {
		// Not used by the frame.
	}
	fire(width: number, height: number): void {
		this.callback([{ contentRect: { width, height } } as ResizeObserverEntry], this as unknown as ResizeObserver);
	}
}

const ITEMS = [{ name: 'Silk', value: 5 }, { value: 3 }, 7, null];
const BARS = { series: [{ type: 'bar', data: ITEMS }] };

beforeEach(() => {
	drawn.charts.length = 0;
	drawn.init.length = 0;
	ResizeWatch.last = null;
	vi.stubGlobal('ResizeObserver', ResizeWatch);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	Reflect.deleteProperty(document, 'fonts');
});

async function settle(fixture: ComponentFixture<InsChart>): Promise<void> {
	for (let i = 0; i < 4; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
}

async function frame(options: { option?: Record<string, unknown> | null; replace?: boolean; placing?: boolean } = {}) {
	TestBed.configureTestingModule({ imports: [InsChart] });
	const fixture = TestBed.createComponent(InsChart);
	const chart = fixture.componentInstance;
	const events = {
		pick: [] as InsPick[],
		menu: [] as InsMenuOpen[],
		zoom: [] as Array<{ start: number; end: number }>,
		place: [] as number[],
		sized: [] as Array<{ width: number; height: number }>,
	};
	chart.pick.subscribe((pick) => events.pick.push(pick));
	chart.menu.subscribe((open) => events.menu.push(open));
	chart.zoom.subscribe((range) => events.zoom.push(range));
	chart.place.subscribe((value) => events.place.push(value));
	chart.sized.subscribe((size) => events.sized.push(size));
	if (options.option !== undefined) fixture.componentRef.setInput('option', options.option);
	if (options.replace !== undefined) fixture.componentRef.setInput('replace', options.replace);
	if (options.placing !== undefined) fixture.componentRef.setInput('placing', options.placing);
	fixture.componentRef.setInput('label', 'Sales over time');
	fixture.detectChanges();
	await settle(fixture);
	const host = (fixture.nativeElement as HTMLElement).querySelector('.ins-chart') as HTMLDivElement;
	const echart = () => drawn.charts.at(-1) as ChartFake;
	const key = (key: string, init: KeyboardEventInit = {}) => {
		const event = new KeyboardEvent('keydown', { key, cancelable: true, ...init });
		chart.key(event);
		return event;
	};
	return { fixture, chart, events, host, echart, key };
}

describe('toPick', () => {
	it('fills what a mark leaves out', () => {
		expect(toPick({})).toEqual({ name: '', value: undefined, dataIndex: -1, seriesIndex: 0, data: undefined });
	});

	it('keeps what a mark gives', () => {
		const data = { name: 'Silk', value: 9 };
		expect(toPick({ name: 'Silk', value: 9, dataIndex: 2, seriesIndex: 1, data })).toEqual({
			name: 'Silk',
			value: 9,
			dataIndex: 2,
			seriesIndex: 1,
			data,
		});
	});
});

describe('InsChart', () => {
	it('draws nothing, and has no picture, until there is an option', async () => {
		const { fixture, chart, host } = await frame();
		expect(drawn.charts).toHaveLength(0);
		expect(chart.instance()).toBeNull();
		expect(chart.picture('#ffffff')).toBeNull();
		expect(host.getAttribute('aria-label')).toBe('Sales over time');
		expect(host.style.height).toBe('260px');
		// Closing a frame that never drew is harmless.
		fixture.destroy();
	});

	it('draws once on a canvas, then moves to new values in the same chart', async () => {
		const { fixture, chart, host, echart } = await frame({ option: BARS });
		expect(drawn.init).toEqual([[host, null, { renderer: 'canvas' }]]);
		expect(chart.instance()).toBe(echart());
		expect(echart().setOption).toHaveBeenLastCalledWith(BARS, { notMerge: false });
		const next = { series: [{ type: 'bar', data: [1, 2] }] };
		fixture.componentRef.setInput('option', next);
		await settle(fixture);
		expect(drawn.charts).toHaveLength(1);
		expect(echart().setOption).toHaveBeenLastCalledWith(next, { notMerge: false });
	});

	it('replaces the whole picture when asked to (a change of chart type)', async () => {
		const { echart } = await frame({ option: BARS, replace: true });
		expect(echart().setOption).toHaveBeenLastCalledWith(BARS, { notMerge: true });
	});

	it('redraws from scratch in the new colours when dark mode or the patterns switch changes', async () => {
		const { fixture, echart } = await frame({ option: BARS });
		const store = TestBed.inject(ChartTokensStore);
		store.tokens.set({ ...store.tokens(), patterns: true });
		await settle(fixture);
		expect(echart().setOption).toHaveBeenCalledTimes(2);
		expect(echart().setOption).toHaveBeenLastCalledWith(BARS, { notMerge: true });
	});

	it('waits for the web fonts before measuring, when the page has them', async () => {
		let arrived!: () => void;
		Object.defineProperty(document, 'fonts', {
			configurable: true,
			value: { ready: new Promise<void>((resolve) => (arrived = resolve)) },
		});
		const { fixture, echart } = await frame({ option: BARS });
		expect(drawn.charts).toHaveLength(0);
		arrived();
		await settle(fixture);
		expect(echart().setOption).toHaveBeenCalledWith(BARS, { notMerge: false });
	});

	it('passes a click on a mark on as a pick', async () => {
		const { echart, events } = await frame({ option: BARS });
		echart().handlers['click']?.({ name: 'Silk', value: 5, dataIndex: 0, seriesIndex: 0, data: ITEMS[0] });
		expect(events.pick).toEqual([{ name: 'Silk', value: 5, dataIndex: 0, seriesIndex: 0, data: ITEMS[0] }]);
	});

	it('opens the menu where a right-click happened, and keeps the browser’s own menu shut', async () => {
		const { echart, events } = await frame({ option: BARS });
		const preventDefault = vi.fn();
		echart().handlers['contextmenu']?.({
			name: 'Silk',
			value: 5,
			dataIndex: 0,
			event: { event: { clientX: 40, clientY: 60, preventDefault } },
		});
		expect(preventDefault).toHaveBeenCalled();
		expect(events.menu[0]).toMatchObject({ name: 'Silk', value: 5, dataIndex: 0, x: 40, y: 60 });
		// The mark's tooltip steps aside so it never covers the menu.
		expect(echart().dispatchAction).toHaveBeenCalledWith({ type: 'hideTip' });
	});

	it('opens the menu at the corner when a right-click carries no pointer place', async () => {
		const { echart, events } = await frame({ option: BARS });
		echart().handlers['contextmenu']?.({ name: 'Cotton', event: { event: {} } });
		echart().handlers['contextmenu']?.({ name: 'Linen' });
		expect(events.menu.map(({ name, x, y }) => [name, x, y])).toEqual([
			['Cotton', 0, 0],
			['Linen', 0, 0],
		]);
	});

	it('opens the menu on a press held on a mark, for phones', async () => {
		const { echart, events, host } = await frame({ option: BARS });
		vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({
			left: 10,
			top: 20,
			width: 300,
			height: 200,
		} as DOMRect);
		vi.useFakeTimers();
		echart().handlers['mousedown']?.({ name: 'Silk', event: { offsetX: 5, offsetY: 6 } });
		vi.advanceTimersByTime(LONG_PRESS_MS - 1);
		expect(events.menu).toHaveLength(0);
		vi.advanceTimersByTime(1);
		expect(events.menu).toHaveLength(1);
		expect(events.menu[0]).toMatchObject({ name: 'Silk', x: 15, y: 26 });
		// A press without a place opens at the frame's corner.
		echart().handlers['mousedown']?.({ name: 'Cotton' });
		vi.advanceTimersByTime(LONG_PRESS_MS);
		expect(events.menu[1]).toMatchObject({ name: 'Cotton', x: 10, y: 20 });
	});

	it('forgets a press let go, moved off the chart, or pressed again, before it is long', async () => {
		const { echart, events } = await frame({ option: BARS });
		vi.useFakeTimers();
		echart().handlers['mousedown']?.({ name: 'Silk' });
		echart().handlers['mouseup']?.();
		echart().handlers['mousedown']?.({ name: 'Silk' });
		echart().handlers['globalout']?.();
		vi.advanceTimersByTime(LONG_PRESS_MS * 2);
		expect(events.menu).toHaveLength(0);
		echart().handlers['mousedown']?.({ name: 'First' });
		vi.advanceTimersByTime(LONG_PRESS_MS / 2);
		echart().handlers['mousedown']?.({ name: 'Second' });
		vi.advanceTimersByTime(LONG_PRESS_MS);
		expect(events.menu.map((open) => open.name)).toEqual(['Second']);
		// Letting go with nothing pressed is harmless.
		echart().handlers['mouseup']?.();
	});

	it('passes the zoomed range on, or nothing when the chart has no zoom', async () => {
		const { echart, events } = await frame({ option: BARS });
		echart().getOption.mockReturnValue({
			dataZoom: [{ startValue: 1_700_000_000_000, endValue: 1_700_500_000_000 }],
		});
		echart().handlers['datazoom']?.();
		echart().getOption.mockReturnValue({});
		echart().handlers['datazoom']?.();
		expect(events.zoom).toEqual([
			{ start: 1_700_000_000_000, end: 1_700_500_000_000 },
			{ start: 0, end: 0 },
		]);
	});

	it('turns a click on the plot into a place on the time axis only while placing', async () => {
		const { fixture, echart, events } = await frame({ option: BARS });
		echart().zr['click']?.({ offsetX: 12, offsetY: 34 });
		expect(echart().convertFromPixel).not.toHaveBeenCalled();
		fixture.componentRef.setInput('placing', true);
		fixture.detectChanges();
		echart().convertFromPixel.mockReturnValueOnce(1_700_000_000_000);
		echart().zr['click']?.({ offsetX: 12, offsetY: 34 });
		// The axis is given the x position alone, as ECharts' axis conversion takes it.
		expect(echart().containPixel).toHaveBeenCalledWith('grid', [12, 34]);
		expect(echart().convertFromPixel).toHaveBeenCalledWith({ xAxisIndex: 0 }, 12);
		echart().convertFromPixel.mockReturnValueOnce(1_700_100_000_000);
		echart().zr['click']?.({ offsetX: 13, offsetY: 34 });
		// Off the axis: nothing to place.
		echart().convertFromPixel.mockReturnValueOnce(Number.NaN);
		echart().zr['click']?.({ offsetX: 14, offsetY: 34 });
		echart().convertFromPixel.mockReturnValueOnce([1_700_200_000_000]);
		echart().zr['click']?.({ offsetX: 15, offsetY: 34 });
		// Outside the plot (the legend, the zoom bar): not a day.
		echart().containPixel.mockReturnValueOnce(false);
		echart().zr['click']?.({ offsetX: 0, offsetY: 0 });
		expect(echart().convertFromPixel).toHaveBeenCalledTimes(4);
		expect(events.place).toEqual([1_700_000_000_000, 1_700_100_000_000]);
		expect((fixture.nativeElement as HTMLElement).querySelector('.ins-chart-placing')).not.toBeNull();
	});

	it('resizes with its box and tells the card the new size', async () => {
		const { echart, events, host } = await frame({ option: BARS });
		expect(ResizeWatch.last?.observed).toEqual([host]);
		ResizeWatch.last?.fire(480, 260);
		expect(echart().resize).toHaveBeenCalled();
		expect(events.sized).toEqual([{ width: 480, height: 260 }]);
	});

	it('gives its picture as a PNG on the given background', async () => {
		const { chart, echart } = await frame({ option: BARS });
		expect(chart.picture('#101820')).toBe('data:image/png;base64,cGljdHVyZQ==');
		expect(echart().getDataURL).toHaveBeenCalledWith({ pixelRatio: 2, backgroundColor: '#101820' });
	});

	it('lets go of the chart, the size watch and any held press when closed', async () => {
		const { fixture, chart, echart, events } = await frame({ option: BARS });
		const watch = ResizeWatch.last as ResizeWatch;
		const shown = echart();
		vi.useFakeTimers();
		shown.handlers['mousedown']?.({ name: 'Silk' });
		fixture.destroy();
		vi.advanceTimersByTime(LONG_PRESS_MS);
		expect(events.menu).toHaveLength(0);
		expect(watch.disconnect).toHaveBeenCalled();
		expect(shown.dispose).toHaveBeenCalled();
		expect(chart.instance()).toBeNull();
	});

	describe('keyboard layer', () => {
		it('does nothing before a chart is drawn', async () => {
			const { key, events } = await frame();
			const right = key('ArrowRight');
			expect(right.defaultPrevented).toBe(false);
			expect(events.pick).toHaveLength(0);
		});

		it('does nothing when the first series has no items', async () => {
			const { fixture, key, echart } = await frame({ option: {} });
			key('ArrowRight');
			fixture.componentRef.setInput('option', { series: [{ type: 'bar' }] });
			await settle(fixture);
			const right = key('ArrowRight');
			expect(right.defaultPrevented).toBe(false);
			expect(echart().dispatchAction).not.toHaveBeenCalled();
		});

		it('ignores Enter and the menu key until an item has focus', async () => {
			const { key, events } = await frame({ option: BARS });
			key('Enter');
			key('ContextMenu');
			expect(events.pick).toHaveLength(0);
			expect(events.menu).toHaveLength(0);
		});

		it('moves between items with ← →, wrapping, and highlights the one in focus', async () => {
			const { key, echart } = await frame({ option: BARS });
			const right = key('ArrowRight');
			expect(right.defaultPrevented).toBe(true);
			expect(echart().dispatchAction.mock.calls).toEqual([
				[{ type: 'downplay', seriesIndex: 0 }],
				[{ type: 'highlight', seriesIndex: 0, dataIndex: 0 }],
				[{ type: 'showTip', seriesIndex: 0, dataIndex: 0 }],
			]);
			const focused = () => (echart().dispatchAction.mock.calls.at(-1)?.[0] as { dataIndex: number }).dataIndex;
			key('ArrowLeft');
			expect(focused()).toBe(3);
			key('ArrowRight');
			expect(focused()).toBe(0);
			key('ArrowRight');
			expect(focused()).toBe(1);
		});

		it('starts at the first item whichever arrow comes first', async () => {
			const { key, echart } = await frame({ option: BARS });
			key('ArrowLeft');
			expect(echart().dispatchAction).toHaveBeenLastCalledWith({ type: 'showTip', seriesIndex: 0, dataIndex: 0 });
		});

		it('picks the item in focus with Enter, whatever shape the item has', async () => {
			const { key, events, host } = await frame({ option: BARS });
			key('ArrowRight');
			host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
			key('ArrowRight');
			key('Enter');
			key('ArrowRight');
			key('Enter');
			key('ArrowRight');
			key('Enter');
			expect(events.pick).toEqual([
				{ name: 'Silk', value: 5, dataIndex: 0, seriesIndex: 0, data: ITEMS[0] },
				{ name: '', value: 3, dataIndex: 1, seriesIndex: 0, data: ITEMS[1] },
				{ name: '', value: 7, dataIndex: 2, seriesIndex: 0, data: 7 },
				{ name: '', value: null, dataIndex: 3, seriesIndex: 0, data: null },
			]);
		});

		it('opens the item menu in the middle of the frame with the menu key or Shift+F10', async () => {
			const { key, events, host, echart } = await frame({ option: BARS });
			vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({
				left: 10,
				top: 20,
				width: 200,
				height: 100,
			} as DOMRect);
			key('ArrowRight');
			const menuKey = key('ContextMenu');
			expect(menuKey.defaultPrevented).toBe(true);
			key('ArrowRight');
			key('F10', { shiftKey: true });
			expect(events.menu).toEqual([
				{ name: 'Silk', value: 5, dataIndex: 0, seriesIndex: 0, data: ITEMS[0], x: 110, y: 70 },
				{ name: '', value: 3, dataIndex: 1, seriesIndex: 0, data: ITEMS[1], x: 110, y: 70 },
			]);
			expect(echart().dispatchAction).toHaveBeenLastCalledWith({ type: 'hideTip' });
		});

		it('leaves F10 without Shift and other keys alone', async () => {
			const { key, events } = await frame({ option: BARS });
			key('ArrowRight');
			const f10 = key('F10');
			const letter = key('a');
			expect(f10.defaultPrevented).toBe(false);
			expect(letter.defaultPrevented).toBe(false);
			expect(events.pick).toHaveLength(0);
			expect(events.menu).toHaveLength(0);
		});
	});

	it('keeps the browser’s own menu shut on the frame', async () => {
		const { host } = await frame({ option: BARS });
		const right = new MouseEvent('contextmenu', { cancelable: true });
		host.dispatchEvent(right);
		expect(right.defaultPrevented).toBe(true);
	});
});
