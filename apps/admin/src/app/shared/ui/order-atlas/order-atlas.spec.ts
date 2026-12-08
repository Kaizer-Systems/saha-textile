import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	type AtlasLabels,
	type AtlasLevel,
	type AtlasOptions,
	type AtlasPlace,
	type AtlasPlaceInput,
	type AtlasRange,
	ease,
	hexRgb,
	mapFiles,
	OrderAtlas,
	positions,
} from './order-atlas';

import type { AtlasOrders } from './order-list-panel';

/** The order globe (Insights): its levels, numbers, panel, dates, pointer and keyboard, drawn on fake maps. */

/**
 * Test helpers for the order globe: small TopoJSON maps drawn by hand (each ring clockwise, as d3 reads a
 * shape, unless a test wants it the other way), a data source, words, and a canvas that records calls.
 */

type Ring = Array<[number, number]>;
/** A clockwise box from (x0, y0) to (x1, y1). */
const box = (x0: number, y0: number, x1: number, y1: number): Ring => [
	[x0, y0],
	[x0, y1],
	[x1, y1],
	[x1, y0],
	[x0, y0],
];

interface Shape {
	rings: Ring[][];
	properties: Record<string, unknown>;
}

/** A TopoJSON file of polygons (one ring list each) or multipolygons, every ring its own arc. */
function topology(shapes: readonly Shape[]) {
	const arcs: Ring[] = [];
	const geometries = shapes.map((shape) => {
		const polygons = shape.rings.map((polygon) =>
			polygon.map((ring) => {
				arcs.push(ring);
				return [arcs.length - 1];
			}),
		);
		return polygons.length === 1
			? { type: 'Polygon', arcs: polygons[0], properties: shape.properties }
			: { type: 'MultiPolygon', arcs: polygons, properties: shape.properties };
	});
	return { type: 'Topology', objects: { shapes: { type: 'GeometryCollection', geometries } }, arcs } as never;
}

const MAPS: Record<string, unknown> = {
	continents: topology([
		{ rings: [[box(60, 0, 140, 50)]], properties: { continent: 'Asia' } },
		{ rings: [[box(-10, 35, 40, 65)]], properties: { continent: 'Europe' } },
		{ rings: [[box(-130, 20, -70, 60)]], properties: { continent: 'North America' } },
		{ rings: [[box(110, -45, 175, -10)]], properties: { continent: 'Oceania' } },
		{ rings: [[box(-60, -85, 60, -70)]], properties: { continent: 'Antarctica' } },
	]),
	countries: topology([
		{
			// India: the mainland, a near island (kept in its view) and a far one (left out of it).
			rings: [[box(92, 10, 93, 11)], [box(68, 8, 90, 32)], [box(120, -5, 121, -4)]],
			properties: { id: 'IND', iso2: 'IN', name: 'India', continent: 'Asia', lx: 78, ly: 22 },
		},
		{
			rings: [[box(51, 22, 56, 26)]],
			properties: { id: 'ARE', iso2: 'AE', name: 'United Arab Emirates', continent: 'Asia' },
		},
		{
			rings: [[box(-5, 42, 8, 51)]],
			properties: { id: 'FRA', iso2: 'FR', name: 'France', continent: 'Europe', lx: 2, ly: 46 },
		},
		// A far territory under France's code; the larger shape is France.
		{
			rings: [[box(-109, 10, -108, 11)]],
			properties: { id: 'CLP', iso2: 'FR', name: 'Clipperton', continent: '' },
		},
		// No code of its own, and drawn the other way round.
		{
			rings: [[box(20, 42, 21, 43).reverse()]],
			properties: { id: 'KOS', iso2: '', name: 'Kosovo', continent: 'Europe' },
		},
		{
			// Across the date line, with a near island on each side of it and a far one.
			rings: [
				[
					[
						[177, -19],
						[177, -16],
						[-178, -16],
						[-178, -19],
						[177, -19],
					],
				],
				[box(176.5, -17.5, 176.8, -17.2)],
				[box(-177.5, -17.5, -177.2, -17.2)],
				[box(-175, -18, -174.5, -17.5)],
			],
			properties: { id: 'FJI', iso2: 'FJ', name: 'Fiji', continent: 'Oceania' },
		},
	]),
	'admin1/IND': topology([
		{ rings: [[box(85, 20, 90, 27)]], properties: { code: 'IN-WB', name: 'West Bengal', lx: 88, ly: 23 } },
		{ rings: [[box(72, 15, 80, 21)]], properties: { code: 'IN-MH', name: 'Maharashtra' } },
		{ rings: [[box(74, 12, 78, 15)]], properties: { code: 'IN-KA', name: 'Karnataka' } },
	]),
	'admin1/ARE': topology([
		{ rings: [[box(54.9, 24.8, 55.6, 25.4)]], properties: { code: 'AE-DU', name: 'Dubai', lx: 55.3, ly: 25.1 } },
	]),
};

/** Two countries sharing a border: drawn as one line between them, in either continent's view. */
{
	const file = MAPS['countries'] as {
		arcs: Array<Array<[number, number]>>;
		objects: { shapes: { geometries: unknown[] } };
	};
	const at = file.arcs.length;
	file.arcs.push(
		[
			[40, 40],
			[30, 40],
			[30, 50],
			[40, 50],
		],
		[
			[40, 50],
			[40, 40],
		],
		[
			[40, 50],
			[50, 50],
			[50, 40],
			[40, 40],
		],
	);
	file.objects.shapes.geometries.push(
		{ type: 'Polygon', arcs: [[at, at + 1]], properties: { id: 'XAA', iso2: 'XA', name: 'Xa', continent: 'Asia' } },
		{
			type: 'Polygon',
			arcs: [[~(at + 1), at + 2]],
			properties: { id: 'XBB', iso2: 'XB', name: 'Xb', continent: 'Europe' },
		},
		{ type: null, properties: { id: 'NUL', iso2: 'NL', name: 'No outline', continent: 'Europe' } },
	);
}

/** The map files by name; a name not drawn above fails like a missing file. */
const maps = vi.fn(async (name: string) => {
	if (!(name in MAPS)) throw new Error(`no ${name}`);
	return MAPS[name] as never;
});

const COUNTS: Record<string, AtlasPlaceInput[]> = {
	'continent:': [
		{ key: 'Asia', count: 10 },
		{ key: 'Europe', count: 2 },
		{ key: 'Oceania', count: 1 },
		{ key: 'Antarctica', count: 1 },
		// Behind the globe at first.
		{ key: 'North America', count: 1 },
		// Neither on the map nor placed: left out. No orders: left out.
		{ key: 'Atlantis', count: 1 },
		{ key: 'Africa', count: 0 },
	],
	'country:Asia': [
		{ key: 'IN', count: 8 },
		{ key: 'AE', count: 2 },
		{ key: 'ZZ', count: 1, lat: 10, lon: 100 },
	],
	'country:Oceania': [{ key: 'FJ', count: 1 }],
	'country:Europe': [
		{ key: 'FR', count: 2 },
		{ key: 'KOS', count: 1 },
	],
	'state:Asia/IN': [
		{ key: 'IN-WB', count: 6 },
		{ key: 'IN-MH', count: 2 },
	],
	'state:Asia/AE': [{ key: 'AE-DU', count: 2 }],
	'city:Asia/IN/IN-WB': [
		{ key: 'Kolkata', count: 5, lat: 22.57, lon: 88.36 },
		{ key: 'Howrah', count: 5, lat: 22.59, lon: 88.31 },
	],
	'city:Asia/IN/IN-MH': [
		{ key: 'Mumbai', count: 2, lat: 19.07, lon: 72.87 },
		// A name too long to fit beside its number anywhere.
		{ key: 'L'.repeat(150), count: 1, lat: 18.5, lon: 73.8 },
	],
	'city:Asia/AE/AE-DU': [{ key: 'Dubai', count: 2, lat: 25.2, lon: 55.3, leaf: true }],
	'postal:Asia/IN/IN-WB/Kolkata': [
		{ key: '700026', count: 3, lat: 22.52, lon: 88.34, sub: 'Kalighat' },
		{ key: '700019', count: 2, lat: 22.53, lon: 88.37 },
	],
};

const ORDERS: AtlasOrders = {
	total: 3,
	rows: [
		{ id: 'o1', no: 'ST-1', when: '2026-12-01T10:00:00Z', who: 'Rupa Sen', amount: 5000, status: 'Delivered' },
		{ id: 'o2', no: 'ST-2', when: '2026-11-30T10:00:00Z', who: 'Mou Ghosh', amount: 3000, status: 'Shipped' },
	],
};

/** Counts by level and path; doubled under the range key `double` (new dates); orders the same everywhere. */
function source() {
	return {
		counts: vi.fn(async (level: AtlasLevel, parents: readonly AtlasPlace[], range: AtlasRange) => {
			const list = COUNTS[`${level}:${parents.map((p) => p.key).join('/')}`] ?? [];
			if (range.key === 'double') return list.map((p) => ({ ...p, count: p.count * 2 }));
			if (range.key === 'fewer') return list.slice(1);
			if (range.key === 'empty') return [];
			if (range.key === 'more' && level === 'country') return [...list, { key: 'XA', count: 3 }];
			return list;
		}),
		orders: vi.fn(async (_path: readonly AtlasPlace[], range: AtlasRange) =>
			range.key === 'none' ? { total: 0, rows: [] } : range.key === 'all' ? { ...ORDERS, total: 2 } : ORDERS,
		),
	};
}

const LABELS: AtlasLabels = {
	globeAria: 'Globe of orders',
	levels: 'Map levels',
	world: 'World',
	back: '‹ Back',
	continents: { Asia: 'Asia', Europe: 'Europe' },
	legend: ['By continent', 'By country', 'By State', 'By city', 'By postal code', 'Each dot'],
	legendPin: 'By PIN code',
	legendRange: '{legend} · {range}',
	placeWithArea: '{code} · {area}',
	credit: 'Map data',
	numAria: '{name}: {count} orders',
	numAriaLast: '{name}: {count} orders, each',
	ordersIn: 'Orders in {name}',
	panelSub: '{count} · {range}',
	latestOf: 'Latest {shown} of {total}',
	allShown: 'All {total}',
	openAll: 'Open all {total}',
	loading: 'Loading',
	empty: 'None',
	rowAria: '{no} {who} {amount} {when} {status}',
	tableTitle: '{name} · {count} · {range}',
	tableAria: 'Orders in {name}',
	columns: { no: 'Order', when: 'Date', who: 'Customer', amount: 'Amount', status: 'Status' },
	dotAria: '{no} · {who} · {amount} · {when}',
	wheelHint: 'Hold Ctrl',
	mapLoading: 'Loading the map',
	mapFailed: 'The map could not load',
	noOrders: 'No orders',
	announce: '{place}: {legend}',
};

const FORMAT = {
	count: (n: number) => String(n),
	amount: (v: number) => `₹${v}`,
	when: (iso: string) => iso.slice(0, 10),
	day: (d: string) => d,
};

const rect = (left: number, top: number, width: number, height: number) =>
	({
		left,
		top,
		right: left + width,
		bottom: top + height,
		width,
		height,
		x: left,
		y: top,
		toJSON: () => null,
	}) as DOMRect;

/** A 2D context that records nothing and draws nothing. */
function canvas2d(): CanvasRenderingContext2D {
	const gradient = { addColorStop: vi.fn() };
	const calls = new Proxy({ createRadialGradient: () => gradient } as Record<string, unknown>, {
		get: (target, key: string) => (key in target ? target[key] : (target[key] = vi.fn())),
		set: (target, key: string, value) => {
			target[key] = value;
			return true;
		},
	});
	return calls as unknown as CanvasRenderingContext2D;
}

/** A ResizeObserver the test can fire (jsdom has none). */
class ResizeWatch {
	static last: ResizeWatch | null = null;
	constructor(readonly callback: () => void) {
		ResizeWatch.last = this;
	}
	observe(): void {}
	disconnect = vi.fn();
	fire(): void {
		this.callback();
	}
}

/* ------------------------------------------------------------------------------------------ the tests ---- */

const RANGE: AtlasRange = { key: 'r30', from: '2026-11-03', to: '2026-12-02', label: 'Last 30 days' };
const WORLD = ['Asia', 'Europe', 'Oceania', 'Antarctica', 'North America'];
let element: HTMLElement;

interface Inner {
	view: { lon: number; lat: number; scale: number };
	hover: string | null;
	scene: { prevHeat: unknown; heatT: number } | null;
	projection: (point: [number, number]) => [number, number] | null;
}
const inner = (atlas: OrderAtlas) => atlas as unknown as Inner;

/** Builds a globe on an 800 × 500 stage and waits until it has drawn the world. */
async function build(over: Partial<AtlasOptions> = {}, settle = true) {
	const data = source();
	const onOpenOrder = vi.fn();
	const onOpenAll = vi.fn();
	const atlas = new OrderAtlas(element, {
		source: data,
		maps,
		labels: LABELS,
		format: FORMAT,
		range: RANGE,
		onOpenOrder,
		onOpenAll,
		context: () => canvas2d(),
		reducedMotion: true,
		...over,
	});
	atlas.stage.getBoundingClientRect = () => rect(0, 0, 800, 500);
	element.querySelector<HTMLElement>('.ins-globe-nav')!.getBoundingClientRect = () => rect(12, 10, 160, 30);
	element.querySelector<HTMLElement>('.ins-globe-legend')!.getBoundingClientRect = () => rect(560, 470, 228, 20);
	if (settle) {
		await atlas.ready;
		await vi.advanceTimersByTimeAsync(50);
	}
	return { atlas, data, onOpenOrder, onOpenAll };
}

const badge = (key: string) =>
	element.querySelector<HTMLButtonElement>(`.ins-globe-num[data-key="${key}"]:not(.is-leaving)`);
const keys = () =>
	[...element.querySelectorAll<HTMLElement>('.ins-globe-num:not(.is-leaving)')].map((b) => b.dataset['key']);
const crumbs = () => element.querySelector('.ins-globe-crumbs')?.textContent;
const legend = () => element.querySelector('.ins-globe-legend')?.textContent;
const status = () => element.querySelector<HTMLElement>('.ins-globe-status');
const pointer = (type: string, init: Record<string, unknown> = {}) => {
	// Enter and leave do not bubble, as in a browser.
	const event = new MouseEvent(type, {
		bubbles: !/enter|leave/.test(type),
		button: 0,
		clientX: 0,
		clientY: 0,
		...init,
	});
	Object.defineProperties(event, {
		pointerId: { value: init['pointerId'] ?? 1 },
		pointerType: { value: init['pointerType'] ?? 'mouse' },
	});
	return event;
};
/** Where a badge's place is on the stage. */
const placeOf = (key: string): [number, number] => {
	const match = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(badge(key)?.style.transform ?? '');
	return [Number(match?.[1]), Number(match?.[2])];
};
async function drillTo(atlas: OrderAtlas, keys: string[]) {
	expect(await atlas.goTo(keys)).toBe(true);
	await vi.advanceTimersByTimeAsync(50);
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal('ResizeObserver', ResizeWatch);
	vi.stubGlobal('matchMedia', () => ({ matches: false }));
	element = document.createElement('div');
	document.body.append(element);
	element.getBoundingClientRect = () => rect(0, 0, 800, 600);
	maps.mockClear();
});
afterEach(() => {
	element.remove();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('helpers', () => {
	it('reads #rgb and #rrggbb colours, else the fallback', () => {
		expect(hexRgb('#fff', [1, 2, 3])).toEqual([255, 255, 255]);
		expect(hexRgb(' #4fd1c5 ', [1, 2, 3])).toEqual([79, 209, 197]);
		expect(hexRgb('teal', [1, 2, 3])).toEqual([1, 2, 3]);
	});

	it('walks every kind of geometry', () => {
		expect([...positions(null)]).toEqual([]);
		expect([...positions({ type: 'Point', coordinates: [1, 2] })]).toEqual([[1, 2]]);
		expect([...positions({ type: 'MultiPoint', coordinates: [[1, 2]] })]).toEqual([[1, 2]]);
		expect([
			...positions({
				type: 'LineString',
				coordinates: [
					[1, 2],
					[3, 4],
				],
			}),
		]).toHaveLength(2);
		expect([...positions({ type: 'MultiLineString', coordinates: [[[1, 2]], [[3, 4]]] })]).toHaveLength(2);
		expect([
			...positions({
				type: 'MultiPolygon',
				coordinates: [
					[
						[
							[1, 2],
							[3, 4],
						],
					],
				],
			}),
		]).toHaveLength(2);
		expect([...positions({ type: 'GeometryCollection', coordinates: [] })]).toEqual([]);
		expect(ease(0.25)).toBeCloseTo(0.0625);
		expect(ease(0.75)).toBeCloseTo(0.9375);
	});

	it('reads the map files of the current version once each, and tries a failed one again', async () => {
		vi.useRealTimers();
		const answers: Record<string, unknown> = {
			'/m/manifest.json': { version: 'v1' },
			'/m/v1/countries.topo.json': { type: 'Topology' },
		};
		const get = vi.fn(async (url: string | URL | Request) => {
			const body = answers[String(url)];
			return {
				ok: body !== undefined,
				status: body === undefined ? 404 : 200,
				json: async () => body,
			} as Response;
		});
		const load = mapFiles('/m', get as typeof fetch);
		expect(await load('countries')).toEqual({ type: 'Topology' });
		expect(await load('countries')).toEqual({ type: 'Topology' });
		await expect(load('admin1/XXX')).rejects.toThrow('HTTP 404');
		await expect(load('admin1/XXX')).rejects.toThrow('HTTP 404');
		expect(get.mock.calls.map(([url]) => String(url))).toEqual([
			'/m/manifest.json',
			'/m/v1/countries.topo.json',
			'/m/v1/admin1/XXX.topo.json',
			'/m/manifest.json',
			'/m/v1/admin1/XXX.topo.json',
		]);
		// A failed manifest is read again next time.
		const broken = mapFiles('/none', get as typeof fetch);
		await expect(broken('countries')).rejects.toThrow('HTTP 404');
		const fine = mapFiles('/m');
		const fetched = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue({ ok: true, json: async () => ({ version: 'v1' }) } as Response);
		await fine('continents');
		expect(fetched).toHaveBeenCalledWith('/m/manifest.json', undefined);
	});
});

describe('OrderAtlas: the world', () => {
	it('opens on the continents with one number each, leaving out what it cannot place', async () => {
		const { atlas, data } = await build();
		expect(element.dataset['ready']).toBe('true');
		expect(keys()).toEqual(WORLD);
		expect(badge('Asia')?.getAttribute('aria-label')).toBe('Asia: 10 orders');
		expect(crumbs()).toBe('World');
		expect(legend()).toBe('By continent · Last 30 days');
		expect(element.querySelector('.visually-hidden')?.textContent).toBe('World: By continent · Last 30 days');
		expect(status()?.hidden).toBe(true);
		expect(data.counts).toHaveBeenCalledWith('continent', [], RANGE);
		expect(element.querySelector('.ins-globe-credit')?.textContent).toBe('Map data');
		atlas.destroy();
		expect(element.children).toHaveLength(0);
		expect(element.dataset['ready']).toBeUndefined();
	});

	// The four tests that wait on real timers or animation frames take 30 s, as the route specs do: under a full admin run they can pass 5 s.
	it('says the map could not load, and "Loading the map" while it waits', async () => {
		const slow = vi.fn(
			() => new Promise<never>((_, reject) => setTimeout(() => reject(new Error('offline')), 500)),
		);
		const { atlas } = await build({ maps: slow }, false);
		await vi.advanceTimersByTimeAsync(350);
		expect(status()?.textContent).toBe('Loading the map');
		await vi.advanceTimersByTimeAsync(200);
		await expect(atlas.ready).rejects.toThrow('offline');
		expect(status()?.textContent).toBe('The map could not load');
		expect(element.dataset['ready']).toBe('failed');
		// Nothing moves before the map is there.
		await atlas.setRange({ ...RANGE, key: 'double' });
		atlas.stage.dispatchEvent(pointer('pointerdown'));
		atlas.stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 10 }));
	}, 30_000);

	it('draws nothing without a 2D context, and asks the system about reduced motion by default', async () => {
		const { atlas } = await build({ context: () => null, reducedMotion: undefined });
		expect(keys()).toEqual(WORLD);
		atlas.destroy();
		const plain = new OrderAtlas(document.createElement('div'), {
			source: source(),
			maps,
			labels: LABELS,
			format: FORMAT,
			range: RANGE,
		});
		await plain.ready.catch(() => undefined);
		plain.destroy();
	});

	it('shows "No orders" when a level has none', async () => {
		const empty = { counts: vi.fn(async () => []), orders: vi.fn(async () => ORDERS) };
		await build({ source: empty });
		expect(status()?.textContent).toBe('No orders');
	});
});

describe('OrderAtlas: going in and out', () => {
	it('drills World → Asia → India → West Bengal → Kolkata → a postal code, then shows its orders', async () => {
		const { atlas, data, onOpenOrder, onOpenAll } = await build();
		await drillTo(atlas, ['Asia']);
		expect(keys()).toEqual(['IN', 'AE', 'ZZ']);
		expect(legend()).toBe('By country · Last 30 days');
		await drillTo(atlas, ['Asia', 'IN']);
		expect(keys()).toEqual(['IN-WB', 'IN-MH']);
		expect(maps).toHaveBeenCalledWith('admin1/IND');
		await drillTo(atlas, ['Asia', 'IN', 'IN-WB']);
		expect(keys()).toEqual(['Kolkata', 'Howrah']);
		await atlas.setRange({ ...RANGE, key: 'double' });
		await atlas.setRange(RANGE);
		await drillTo(atlas, ['Asia', 'IN', 'IN-WB', 'Kolkata']);
		expect(keys()).toEqual(['700026', '700019']);
		expect(legend()).toBe('By PIN code · Last 30 days');
		expect(badge('700026')?.getAttribute('aria-label')).toBe('700026 · Kalighat: 3 orders, each');
		await drillTo(atlas, ['Asia', 'IN', 'IN-WB', 'Kolkata', '700026']);
		expect(element.dataset['leaf']).toBe('true');
		expect(crumbs()).toBe('WorldAsiaIndiaWest BengalKolkata700026');
		expect(legend()).toBe('Each dot · Last 30 days');
		expect(data.orders).toHaveBeenLastCalledWith(atlas.path, RANGE, 100);
		const dots = element.querySelectorAll<HTMLButtonElement>('.ins-globe-dot');
		expect(dots).toHaveLength(2);
		expect(dots[0]?.getAttribute('aria-label')).toBe('ST-1 · Rupa Sen · ₹5000 · 2026-12-01');
		const table = atlas.tableBox;
		expect(table.hidden).toBe(false);
		expect(table.querySelector('b')?.textContent).toBe('700026 · Kalighat · 3 · Last 30 days');
		expect(table.textContent).toContain('Latest 2 of 3');
		const rows = table.querySelectorAll<HTMLTableRowElement>('tbody tr');
		rows[1]?.dispatchEvent(pointer('pointerenter'));
		expect(dots[1]?.classList.contains('is-hot')).toBe(true);
		rows[1]?.dispatchEvent(pointer('pointerleave'));
		dots[0]?.dispatchEvent(pointer('pointerenter'));
		expect(rows[0]?.classList.contains('is-hot')).toBe(true);
		dots[0]?.dispatchEvent(pointer('pointerleave'));
		table.querySelector<HTMLButtonElement>('.ins-globe-link')?.dispatchEvent(new FocusEvent('focus'));
		table.querySelector<HTMLButtonElement>('.ins-globe-link')?.dispatchEvent(new FocusEvent('blur'));
		table.querySelector<HTMLButtonElement>('.ins-globe-link')?.click();
		rows[1]?.click();
		dots[0]?.click();
		expect(onOpenOrder.mock.calls.map(([row]) => row.id)).toEqual(['o1', 'o2', 'o1']);
		table.querySelector<HTMLButtonElement>('.ins-globe-tip-all')?.click();
		expect(onOpenAll).toHaveBeenCalledWith(atlas.path, 3);
		// At the last level nothing goes further.
		expect(await atlas.drill(atlas.path[0] as AtlasPlace)).toBe(false);
		expect(await atlas.goTo(['Asia', 'IN', 'IN-WB', 'Kolkata', '700026', 'more'])).toBe(false);
		// Back steps out one level; a breadcrumb jumps out to it.
		expect(await atlas.back()).toBe(true);
		expect(keys()).toEqual(['700026', '700019']);
		element.querySelector<HTMLButtonElement>('.ins-globe-crumbs button')?.click();
		await vi.advanceTimersByTimeAsync(50);
		expect(crumbs()).toBe('World');
		expect(await atlas.back()).toBe(false);
		expect(await atlas.climb(3)).toBe(false);
	});

	it('opens a city with no postal positions straight to its orders (the UAE), with Enter from the keyboard', async () => {
		const { atlas } = await build();
		await drillTo(atlas, ['Asia', 'AE', 'AE-DU']);
		expect(badge('Dubai')?.getAttribute('aria-label')).toBe('Dubai: 2 orders, each');
		badge('Dubai')?.dispatchEvent(new MouseEvent('click', { detail: 0 }));
		await vi.advanceTimersByTimeAsync(50);
		expect(atlas.leaf).toBe(true);
		expect(document.activeElement?.classList.contains('ins-globe-back')).toBe(true);
		expect(element.querySelectorAll('.ins-globe-dot')).toHaveLength(2);
		element.querySelector<HTMLButtonElement>('.ins-globe-back')?.click();
		await vi.advanceTimersByTimeAsync(50);
		expect(keys()).toEqual(['Dubai']);
	});

	it('shows the orders of a city whose postal codes have none, a country without States, and a place without orders', async () => {
		const { atlas } = await build();
		await drillTo(atlas, ['Asia', 'IN', 'IN-MH', 'Mumbai']);
		expect(atlas.leaf).toBe(true);
		expect(atlas.tableBox.querySelectorAll('tbody tr')).toHaveLength(2);
		await drillTo(atlas, ['Europe', 'FR']);
		expect(keys()).toEqual([]);
		expect(status()?.textContent).toBe('No orders');
		await drillTo(atlas, ['Europe', 'KOS']);
		await drillTo(atlas, ['Asia', 'ZZ']);
		expect(await atlas.goTo(['Nowhere'])).toBe(false);
		await atlas.setRange({ ...RANGE, key: 'none' });
		await drillTo(atlas, ['Asia', 'IN', 'IN-MH', 'Mumbai']);
		expect(atlas.tableBox.textContent).toContain('No orders');
		expect(atlas.tableBox.querySelector('.ins-globe-tip-all')).toBeNull();
		expect(element.querySelectorAll('.ins-globe-dot')).toHaveLength(0);
	});

	it('loads a country’s States once, and puts back the path when a read fails', async () => {
		const { atlas, data } = await build();
		await drillTo(atlas, ['Asia', 'IN']);
		await drillTo(atlas, ['Asia', 'AE']);
		await drillTo(atlas, ['Asia', 'IN']);
		expect(maps.mock.calls.filter(([name]) => name === 'admin1/IND')).toHaveLength(1);
		data.counts.mockRejectedValueOnce(new Error('down'));
		await expect(atlas.goTo(['Asia', 'IN', 'IN-WB'])).rejects.toThrow('down');
		expect(atlas.path.map((p) => p.key)).toEqual(['Asia', 'IN']);
		expect(atlas.busy).toBe(false);
	});

	it('says "Loading the map" while a country’s States are slow to come', async () => {
		const slowStates = vi.fn(async (name: string) => {
			if (name.startsWith('admin1/')) await new Promise((done) => setTimeout(done, 500));
			return maps(name);
		});
		const { atlas } = await build({ maps: slowStates });
		await atlas.goTo(['Asia']);
		const going = atlas.goTo(['Asia', 'IN']);
		await vi.advanceTimersByTimeAsync(350);
		expect(status()?.textContent).toBe('Loading the map');
		await vi.advanceTimersByTimeAsync(300);
		await going;
		expect(status()?.hidden).toBe(true);
	}, 30_000);
});

describe('OrderAtlas: new dates', () => {
	it('changes the numbers in place, keeping the level', async () => {
		const { atlas, data } = await build();
		await drillTo(atlas, ['Asia']);
		await atlas.setRange({ ...RANGE, key: 'double' });
		expect(badge('IN')?.textContent).toContain('16');
		expect(legend()).toBe('By country · Last 30 days');
		// A place that drops out leaves; one that comes back is added.
		await atlas.setRange({ ...RANGE, key: 'fewer' });
		expect(keys()).toEqual(['AE', 'ZZ']);
		await vi.advanceTimersByTimeAsync(400);
		await atlas.setRange(RANGE);
		expect(keys()).toEqual(['IN', 'AE', 'ZZ']);
		expect(data.counts).toHaveBeenCalledTimes(5);
		await atlas.setRange({ ...RANGE, key: 'empty' });
		expect(status()?.textContent).toBe('No orders');
		await atlas.setRange({ ...RANGE, key: 'nothing' });
		await drillTo(atlas, ['Asia', 'IN', 'IN-WB', 'Kolkata', '700026']);
		await atlas.setRange({ ...RANGE, key: 'none' });
		expect(atlas.tableBox.textContent).toContain('No orders');
	});

	it('animates turns, zooms, numbers and shading when motion is allowed', async () => {
		const { atlas } = await build({ reducedMotion: false });
		const going = atlas.goTo(['Asia']);
		await vi.advanceTimersByTimeAsync(400);
		expect(inner(atlas).view.scale).toBeGreaterThan(0);
		await vi.advanceTimersByTimeAsync(2000);
		await going;
		expect(keys()).toEqual(['IN', 'AE', 'ZZ']);
		await atlas.setRange({ ...RANGE, key: 'double' });
		await vi.advanceTimersByTimeAsync(100);
		expect(inner(atlas).scene?.heatT).toBeLessThan(1);
		await vi.advanceTimersByTimeAsync(1000);
		expect(inner(atlas).scene?.heatT).toBe(1);
		expect(badge('IN')?.querySelector('b')?.textContent).toBe('16');
		// Shading blends from the old counts while a new date range lands mid-blend.
		await atlas.setRange({ ...RANGE, key: 'fewer' });
		await vi.advanceTimersByTimeAsync(100);
		await atlas.setRange(RANGE);
		await vi.advanceTimersByTimeAsync(1000);
		const deep = atlas.goTo(['Asia', 'IN', 'IN-WB', 'Kolkata', '700026']);
		await vi.advanceTimersByTimeAsync(15000);
		await deep;
		const out = atlas.goTo([]);
		await vi.advanceTimersByTimeAsync(5000);
		await out;
		expect(keys()).toEqual(WORLD);
	}, 30_000);
});

describe('OrderAtlas: the panel', () => {
	it('opens on hover after a moment, lists the orders and opens them all', async () => {
		const { atlas, data, onOpenAll } = await build();
		const asia = badge('Asia') as HTMLButtonElement;
		asia.dispatchEvent(pointer('pointerenter'));
		expect(inner(atlas).hover).toBe('Asia');
		await vi.advanceTimersByTimeAsync(150);
		expect(atlas.panel.open).toBe(true);
		expect(asia.getAttribute('aria-expanded')).toBe('true');
		expect(data.orders).toHaveBeenLastCalledWith([expect.objectContaining({ key: 'Asia' })], RANGE, 40);
		atlas.panel.allBtn.click();
		expect(onOpenAll).toHaveBeenCalledWith([expect.objectContaining({ key: 'Asia' })], 10);
		vi.spyOn(atlas.panel.el, 'matches').mockReturnValue(false);
		asia.dispatchEvent(pointer('pointerleave'));
		expect(inner(atlas).hover).toBeNull();
		await vi.advanceTimersByTimeAsync(300);
		expect(atlas.panel.open).toBe(false);
		// A touch does not open it, nor a pointer while dragging; leaving another number keeps the hover.
		asia.dispatchEvent(pointer('pointerenter', { pointerType: 'touch' }));
		badge('Europe')?.dispatchEvent(pointer('pointerenter'));
		asia.dispatchEvent(pointer('pointerleave'));
		expect(inner(atlas).hover).toBe('Europe');
	});

	it('opens on focus, turning the globe to a number out of sight first, and Tab goes into it', async () => {
		const { atlas } = await build();
		const europe = badge('Europe') as HTMLButtonElement;
		europe.classList.add('is-away');
		inner(atlas).view.lon = -120;
		europe.focus();
		await vi.advanceTimersByTimeAsync(50);
		expect(atlas.panel.open).toBe(true);
		europe.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
		await vi.advanceTimersByTimeAsync(10);
		expect(atlas.panel.el.contains(document.activeElement)).toBe(true);
		// Tab back from the panel's first row returns to the number without opening it again.
		atlas.panel.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
		expect(document.activeElement).toBe(europe);
		expect(atlas.panel.open).toBe(false);
		await vi.advanceTimersByTimeAsync(10);
		europe.focus();
		europe.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		expect(atlas.panel.open).toBe(false);
		europe.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		europe.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
		europe.dispatchEvent(new FocusEvent('blur', { relatedTarget: atlas.panel.allBtn }));
		europe.dispatchEvent(new FocusEvent('blur', { relatedTarget: null }));
		// Escape inside the panel gives focus back to its number.
		const asia = badge('Asia') as HTMLButtonElement;
		asia.focus();
		await vi.advanceTimersByTimeAsync(10);
		atlas.panel.focusFirst();
		atlas.panel.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		expect(document.activeElement).toBe(asia);
	});

	it('Tab forward from the panel moves to the next number, or Back after the last', async () => {
		const { atlas } = await build();
		const asia = badge('Asia') as HTMLButtonElement;
		asia.focus();
		await vi.advanceTimersByTimeAsync(10);
		atlas.panel.allBtn.focus();
		atlas.panel.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
		expect(document.activeElement).toBe(badge('Europe'));
		await vi.advanceTimersByTimeAsync(10);
		const after = document.createElement('button');
		const off = document.createElement('button');
		off.disabled = true;
		element.after(off, after);
		(badge('North America') as HTMLButtonElement).focus();
		await vi.advanceTimersByTimeAsync(10);
		atlas.panel.allBtn.focus();
		atlas.panel.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
		expect(document.activeElement).toBe(after);
		after.remove();
		await vi.advanceTimersByTimeAsync(10);
		(badge('Europe') as HTMLButtonElement).focus();
		await vi.advanceTimersByTimeAsync(10);
		atlas.panel.allBtn.focus();
		atlas.panel.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
		off.remove();
		// A panel whose number is gone leaves focus where it is.
		atlas.panel.show(rect(0, 0, 1, 1), { id: 'gone', name: 'Gone', count: 1 }, Promise.resolve(ORDERS));
		atlas.panel.allBtn.focus();
		atlas.panel.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
		atlas.panel.show(rect(0, 0, 1, 1), { id: 'gone', name: 'Gone', count: 1 }, Promise.resolve(ORDERS));
		atlas.panel.hide({ returnFocus: true });
		atlas.panel.allBtn.click();
	});

	it('does not open while busy or while the number is leaving, and hides when its number goes out of sight', async () => {
		const { atlas, data } = await build({ reducedMotion: false });
		const asia = badge('Asia') as HTMLButtonElement;
		const going = atlas.goTo(['Asia']);
		await vi.advanceTimersByTimeAsync(10);
		asia.focus();
		asia.click();
		asia.dispatchEvent(pointer('pointerenter'));
		await vi.advanceTimersByTimeAsync(3000);
		await going;
		expect(data.orders).not.toHaveBeenCalled();
		const india = badge('IN') as HTMLButtonElement;
		india.focus();
		await vi.advanceTimersByTimeAsync(10);
		expect(atlas.panel.open).toBe(true);
		// Turn the globe away: the number leaves sight and the panel closes.
		inner(atlas).view.lon = -100;
		atlas.stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -10, ctrlKey: true }));
		await vi.advanceTimersByTimeAsync(50);
		expect(atlas.panel.open).toBe(false);
	});
});

describe('OrderAtlas: pointing, dragging and zooming', () => {
	it('picks a continent under the pointer, brightens it, and goes in on a click', async () => {
		const { atlas } = await build();
		const canvas = element.querySelector('canvas') as HTMLCanvasElement;
		const [x, y] = placeOf('Asia');
		canvas.dispatchEvent(pointer('pointermove', { clientX: x, clientY: y }));
		expect(inner(atlas).hover).toBe('Asia');
		expect(atlas.stage.classList.contains('is-pointing')).toBe(true);
		canvas.dispatchEvent(pointer('pointermove', { clientX: x, clientY: y, pointerType: 'touch' }));
		canvas.dispatchEvent(pointer('pointermove', { clientX: 2, clientY: 2 }));
		expect(inner(atlas).hover).toBeNull();
		atlas.stage.dispatchEvent(pointer('pointermove', { clientX: x, clientY: y }));
		atlas.stage.dispatchEvent(pointer('pointerleave'));
		canvas.dispatchEvent(pointer('pointerdown', { clientX: x, clientY: y }));
		window.dispatchEvent(pointer('pointerup', { clientX: x, clientY: y, pointerId: 2 }));
		canvas.dispatchEvent(pointer('pointerup', { clientX: x, clientY: y }));
		await vi.advanceTimersByTimeAsync(50);
		expect(atlas.path.map((p) => p.key)).toEqual(['Asia']);
		// A country under the pointer, then a State.
		const [ix, iy] = placeOf('IN');
		canvas.dispatchEvent(pointer('pointermove', { clientX: ix, clientY: iy }));
		expect(inner(atlas).hover).toBe('IN');
		canvas.dispatchEvent(pointer('pointerdown', { clientX: ix, clientY: iy }));
		canvas.dispatchEvent(pointer('pointerup', { clientX: ix, clientY: iy }));
		await vi.advanceTimersByTimeAsync(50);
		const [sx, sy] = placeOf('IN-WB');
		canvas.dispatchEvent(pointer('pointermove', { clientX: sx, clientY: sy }));
		expect(inner(atlas).hover).toBe('IN-WB');
		await drillTo(atlas, ['Asia', 'IN', 'IN-WB']);
		canvas.dispatchEvent(pointer('pointermove', { clientX: 400, clientY: 250 }));
		expect(inner(atlas).hover).toBeNull();
		// Up off the canvas, or a click on nothing, goes nowhere.
		await atlas.goTo([]);
		canvas.dispatchEvent(pointer('pointerdown', { clientX: 2, clientY: 2 }));
		canvas.dispatchEvent(pointer('pointerup', { clientX: 2, clientY: 2 }));
		canvas.dispatchEvent(pointer('pointerdown', { clientX: x, clientY: y }));
		atlas.stage.dispatchEvent(pointer('pointerup', { clientX: x, clientY: y }));
		await vi.advanceTimersByTimeAsync(50);
		expect(atlas.path).toEqual([]);
	});

	it('drags to turn the globe, panning gently from a country down', async () => {
		const { atlas } = await build();
		const canvas = element.querySelector('canvas') as HTMLCanvasElement;
		const lon = inner(atlas).view.lon;
		canvas.dispatchEvent(pointer('pointerdown', { button: 2 }));
		badge('Asia')?.dispatchEvent(pointer('pointerdown'));
		canvas.dispatchEvent(pointer('pointerdown', { clientX: 300, clientY: 300 }));
		window.dispatchEvent(pointer('pointermove', { clientX: 302, clientY: 301 }));
		window.dispatchEvent(pointer('pointermove', { clientX: 400, clientY: 200, pointerId: 9 }));
		expect(atlas.stage.classList.contains('is-dragging')).toBe(false);
		window.dispatchEvent(pointer('pointermove', { clientX: 400, clientY: 200 }));
		window.dispatchEvent(pointer('pointermove', { clientX: 420, clientY: 200 }));
		expect(atlas.stage.classList.contains('is-dragging')).toBe(true);
		await vi.advanceTimersByTimeAsync(50);
		expect(inner(atlas).view.lon).toBeLessThan(lon);
		canvas.dispatchEvent(pointer('pointerup', { clientX: 420, clientY: 200 }));
		expect(atlas.path).toEqual([]);
		window.dispatchEvent(pointer('pointermove', { clientX: 1, clientY: 1 }));
		// From a country down the view stays near the place.
		await drillTo(atlas, ['Asia', 'IN']);
		canvas.dispatchEvent(pointer('pointerdown', { clientX: 300, clientY: 300 }));
		window.dispatchEvent(pointer('pointermove', { clientX: 5000, clientY: -4000 }));
		window.dispatchEvent(new MouseEvent('pointercancel'));
		expect(atlas.stage.classList.contains('is-dragging')).toBe(false);
		canvas.dispatchEvent(pointer('pointerdown', { clientX: 300, clientY: 300 }));
		window.dispatchEvent(pointer('pointermove', { clientX: 310, clientY: 310 }));
		window.dispatchEvent(pointer('pointerup', { clientX: 310, clientY: 310 }));
	});

	it('zooms with Ctrl or ⌘ and the wheel, and shows how when the wheel is plain', async () => {
		const { atlas } = await build();
		const scale = inner(atlas).view.scale;
		const wheel = (init: WheelEventInit) => {
			const event = new WheelEvent('wheel', { cancelable: true, ...init });
			atlas.stage.dispatchEvent(event);
			return event;
		};
		const plain = wheel({ deltaY: 100 });
		expect(plain.defaultPrevented).toBe(false);
		expect(element.querySelector<HTMLElement>('.ins-globe-hint')?.hidden).toBe(false);
		wheel({ deltaY: 100 });
		await vi.advanceTimersByTimeAsync(1500);
		expect(element.querySelector<HTMLElement>('.ins-globe-hint')?.hidden).toBe(true);
		expect(wheel({ deltaY: -2000, ctrlKey: true }).defaultPrevented).toBe(true);
		await vi.advanceTimersByTimeAsync(50);
		expect(inner(atlas).view.scale).toBeCloseTo(scale * 8);
		wheel({ deltaY: 5000, metaKey: true });
		expect(inner(atlas).view.scale).toBeCloseTo(scale * 0.7);
		await drillTo(atlas, ['Asia', 'IN', 'IN-WB', 'Kolkata']);
		wheel({ deltaY: -100000, ctrlKey: true });
		await vi.advanceTimersByTimeAsync(50);
		wheel({ deltaY: 100000, ctrlKey: true });
		await vi.advanceTimersByTimeAsync(50);
	});

	it('fits the view again when the widget changes width', async () => {
		const { atlas } = await build();
		const before = inner(atlas).view.scale;
		ResizeWatch.last?.fire();
		expect(inner(atlas).view.scale).toBe(before);
		atlas.stage.getBoundingClientRect = () => rect(0, 0, 400, 500);
		ResizeWatch.last?.fire();
		expect(inner(atlas).view.scale).toBeLessThan(before);
		atlas.destroy();
		expect(ResizeWatch.last?.disconnect).toHaveBeenCalled();
	});
});

describe('OrderAtlas: the rest', () => {
	it('opens an order from the panel, and Open all for a place no longer on the globe', async () => {
		const { atlas, onOpenOrder, onOpenAll } = await build();
		(badge('Asia') as HTMLButtonElement).focus();
		await vi.advanceTimersByTimeAsync(10);
		atlas.panel.el.querySelector<HTMLButtonElement>('.ins-globe-tip-row')?.click();
		expect(onOpenOrder).toHaveBeenCalledWith(ORDERS.rows[0]);
		atlas.panel.show(rect(0, 0, 1, 1), { id: 'gone', name: 'Gone', count: 4 }, Promise.resolve(ORDERS));
		atlas.panel.allBtn.click();
		expect(onOpenAll).toHaveBeenLastCalledWith([], 0);
	});

	it('keeps the hover while a drag runs off the stage, and draws on a screen without a pixel ratio', async () => {
		Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 0 });
		const { atlas } = await build();
		delete (window as { devicePixelRatio?: number }).devicePixelRatio;
		const canvas = element.querySelector('canvas') as HTMLCanvasElement;
		const [x, y] = placeOf('Asia');
		canvas.dispatchEvent(pointer('pointermove', { clientX: x, clientY: y }));
		canvas.dispatchEvent(pointer('pointerdown', { clientX: x, clientY: y }));
		atlas.stage.dispatchEvent(pointer('pointerleave'));
		expect(inner(atlas).hover).toBe('Asia');
		window.dispatchEvent(pointer('pointerup', { clientX: x, clientY: y }));
	});

	it('frames a continent with no set point, a country across the date line, and blends new countries in', async () => {
		const { atlas } = await build({ reducedMotion: false });
		let going = atlas.goTo(['Antarctica']);
		await vi.advanceTimersByTimeAsync(5000);
		await going;
		expect(status()?.textContent).toBe('No orders');
		going = atlas.goTo(['Oceania', 'FJ']);
		await vi.advanceTimersByTimeAsync(8000);
		await going;
		going = atlas.goTo(['Asia']);
		await vi.advanceTimersByTimeAsync(8000);
		await going;
		await atlas.setRange({ ...RANGE, key: 'fewer' });
		await vi.advanceTimersByTimeAsync(100);
		await atlas.setRange({ ...RANGE, key: 'more' });
		await vi.advanceTimersByTimeAsync(100);
		await atlas.setRange(RANGE);
		await vi.advanceTimersByTimeAsync(1000);
		expect(keys()).toEqual(['IN', 'AE', 'ZZ']);
		going = atlas.goTo(['Europe']);
		await vi.advanceTimersByTimeAsync(8000);
		await going;
		expect(keys()).toEqual(['FR', 'KOS']);
	}, 30_000);

	it('points at shapes at the country level, misses beside them, and finds none where a country has no States', async () => {
		const { atlas } = await build();
		const canvas = element.querySelector('canvas') as HTMLCanvasElement;
		await drillTo(atlas, ['Asia']);
		const [mx, my] = inner(atlas).projection([100, 20]) as [number, number];
		canvas.dispatchEvent(pointer('pointermove', { clientX: mx, clientY: my }));
		expect(inner(atlas).hover).toBeNull();
		await drillTo(atlas, ['Asia', 'IN']);
		const [sx, sy] = placeOf('IN-WB');
		canvas.dispatchEvent(pointer('pointermove', { clientX: sx, clientY: sy }));
		await vi.advanceTimersByTimeAsync(50);
		expect(inner(atlas).hover).toBe('IN-WB');
		await drillTo(atlas, ['Europe', 'FR']);
		canvas.dispatchEvent(pointer('pointermove', { clientX: 400, clientY: 250 }));
		expect(inner(atlas).hover).toBeNull();
	});

	it('takes the first of two quick clicks, and the first of two quick steps back', async () => {
		const { atlas } = await build();
		await drillTo(atlas, ['Asia', 'IN', 'IN-WB', 'Kolkata']);
		const [first, second] = atlas.places;
		const both = await Promise.all([atlas.drill(first as AtlasPlace), atlas.drill(second as AtlasPlace)]);
		expect(both).toEqual([true, false]);
		expect(atlas.path.at(-1)?.key).toBe('700026');
		await drillTo(atlas, ['Asia']);
		expect(await Promise.all([atlas.back(), atlas.back()])).toEqual([true, false]);
		expect(atlas.path).toEqual([]);
	});

	it('turns to a number out of sight before opening its panel, and Escape on the number closes it', async () => {
		const { atlas } = await build();
		const europe = badge('Europe') as HTMLButtonElement;
		inner(atlas).view.lon = -150;
		atlas.stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 0, ctrlKey: true }));
		await vi.advanceTimersByTimeAsync(50);
		expect(europe.classList.contains('is-away')).toBe(true);
		europe.focus();
		await vi.advanceTimersByTimeAsync(50);
		expect(atlas.panel.open).toBe(true);
		europe.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		expect(atlas.panel.open).toBe(false);
	});

	it('leaves a name off when it fits nowhere, hides order dots out of sight, and says all orders are shown', async () => {
		const { atlas } = await build();
		await drillTo(atlas, ['Asia', 'IN', 'IN-MH']);
		expect(badge('L'.repeat(150))?.classList.contains('no-name')).toBe(true);
		await atlas.setRange({ ...RANGE, key: 'all' });
		await drillTo(atlas, ['Asia', 'IN', 'IN-MH', 'Mumbai']);
		expect(atlas.tableBox.textContent).not.toContain('Latest');
		inner(atlas).view.lon = -100;
		atlas.stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 0, ctrlKey: true }));
		await vi.advanceTimersByTimeAsync(50);
		expect(element.querySelector<HTMLElement>('.ins-globe-dot')?.hidden).toBe(true);
	});
});
