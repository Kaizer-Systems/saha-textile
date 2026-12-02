import {
	geoArea,
	geoBounds,
	geoCentroid,
	geoContains,
	geoDistance,
	geoGraticule,
	geoGraticule10,
	geoInterpolate,
	geoOrthographic,
	geoPath,
	type GeoPath,
	type GeoPermissibleObjects,
	type GeoProjection,
} from 'd3-geo';
import { feature as topoFeature, mesh as topoMesh } from 'topojson-client';

import {
	type AtlasFormat,
	type AtlasOrderRow,
	type AtlasOrders,
	el,
	fill,
	OrderListPanel,
	type PanelLabels,
	type PanelPlace,
} from './order-list-panel';

/**
 * OrderAtlas: a globe of order counts, drawn with d3-geo on a canvas from map files we keep ourselves (the
 * continents, the countries, and each country's States). Insights › the order globe, owner-approved 2 Dec 2026.
 *
 * It drills World → continent → country → State → city → postal code → orders on one orthographic globe:
 * every step turns and zooms the same picture. The numbers, the hover panel and the order table are HTML over
 * the canvas, so they are real buttons with names, focus and keyboard use. No word is written here: every
 * label comes from `labels`, so the globe shows in English or বাংলা.
 */

export const ATLAS_LEVELS = ['continent', 'country', 'state', 'city', 'postal'] as const;
export type AtlasLevel = (typeof ATLAS_LEVELS)[number];
const ORDERS = ATLAS_LEVELS.length;
const DEG = Math.PI / 180;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

export interface AtlasRange {
	/** Names the dates and whatever else the numbers depend on (the page's filters): a new key reads them again. */
	key: string;
	from: string;
	to: string;
	/** How the range reads in the legend and the panel. */
	label: string;
}

/** A place with orders, as the source gives it. Positions only where the map has none (cities, postal codes). */
export interface AtlasPlaceInput {
	key: string;
	count: number;
	lat?: number | null;
	lon?: number | null;
	/** A postal code's area. */
	sub?: string | null;
	/** A place with no smaller places that have positions: clicking it shows its orders. */
	leaf?: boolean;
}

export interface AtlasPlace extends AtlasPlaceInput {
	level: AtlasLevel;
	name: string;
	at: [number, number];
	order: number;
}

export interface AtlasSource {
	/** The places of `level` inside the last of `parents` (top down), most orders first. */
	counts(level: AtlasLevel, parents: readonly AtlasPlace[], range: AtlasRange): Promise<AtlasPlaceInput[]>;
	/** The newest `limit` orders of the place at the end of `path`, and how many it has. */
	orders(path: readonly AtlasPlace[], range: AtlasRange, limit: number): Promise<AtlasOrders>;
}

export interface AtlasLabels extends PanelLabels {
	globeAria: string;
	levels: string;
	world: string;
	back: string;
	continents: Record<string, string>;
	/** One per level, then the last: orders as dots. */
	legend: readonly string[];
	legendPin: string;
	legendRange: string;
	placeWithArea: string;
	credit: string;
	numAria: string;
	numAriaLast: string;
	tableTitle: string;
	tableAria: string;
	columns: { no: string; when: string; who: string; amount: string; status: string };
	dotAria: string;
	wheelHint: string;
	mapLoading: string;
	mapFailed: string;
	noOrders: string;
	announce: string;
}

/** A map file by name (`continents`, `countries`, `admin1/IND`), parsed. */
export type MapFileLoader = (name: string) => Promise<Topology>;

export interface AtlasOptions {
	source: AtlasSource;
	maps: MapFileLoader;
	labels: AtlasLabels;
	format: AtlasFormat;
	range: AtlasRange;
	onOpenOrder?: (row: AtlasOrderRow) => void;
	onOpenAll?: (path: readonly AtlasPlace[], total: number) => void;
	/** Draws on this instead of the canvas's own 2D context (tests). */
	context?: (canvas: HTMLCanvasElement) => CanvasRenderingContext2D | null;
	reducedMotion?: boolean;
}

type Topology = Parameters<typeof topoFeature>[0];
type Point = [number, number];
interface Shape {
	type: 'Feature';
	key: string;
	properties: Record<string, unknown>;
	geometry: { type: string; coordinates: unknown } | null;
	circle: { centre: Point; reach: number };
	main?: Shape & { centre: Point };
}
interface AdminMap {
	features: Shape[];
	byCode: Map<string, Shape>;
	mesh: GeoPermissibleObjects;
}
interface Scene {
	depth: number;
	continent: string | null;
	country: string | null;
	state: string | null;
	admin: AdminMap | null;
	heat: Map<string, number>;
	prevHeat: Map<string, number> | null;
	heatT: number;
	mark: Point | null;
}
interface View {
	lon: number;
	lat: number;
	scale: number;
}
interface Badge {
	place: AtlasPlace;
	el: HTMLButtonElement;
	bubble: HTMLElement;
	num: HTMLElement;
	d: number;
	w: number;
	nameW: number;
	x?: number;
	y?: number;
	ox: number;
	oy: number;
	shown: boolean;
	leaving?: boolean;
	side?: string;
}
type Rgb = [number, number, number];

/** Each continent's number sits at `at`; its view frames its countries within `within` degrees of that point. */
export const CONTINENT_POINTS: Readonly<Record<string, { at: Point; within: number }>> = {
	Africa: { at: [20, 5], within: 42 },
	Asia: { at: [90, 38], within: 55 },
	Europe: { at: [14, 50], within: 28 },
	'North America': { at: [-100, 42], within: 42 },
	'South America': { at: [-60, -14], within: 40 },
	Oceania: { at: [138, -26], within: 40 },
};
/** Where the world view faces at first: [lon, lat]. */
const HOME: Point = [72, 20];
/** The smallest area each level frames, in degrees from its centre (world, continent … orders). */
const MIN_RADIUS = [0, 4, 0.8, 0.2, 0.05, 0.05];
/** Countries whose postal codes are called PIN codes. */
const PIN_COUNTRIES = ['IN'];
const PANEL_ROWS = 40;
const TABLE_ROWS = 100;
const FLY_MS = 900;
const MAX_ZOOM = 8;

export const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp = (value: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, value));
const rgb = ([r, g, b]: Rgb, alpha = 1) => (alpha >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha})`);
const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => a.map((x, i) => Math.round(x + ((b[i] as number) - x) * t)) as Rgb;

/** `#rrggbb` (or `#rgb`) as [r, g, b]; anything else gives the fallback. */
export function hexRgb(css: string, fallback: Rgb): Rgb {
	const hex = css.trim().replace(/^#/, '');
	const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
	return /^[0-9a-f]{6}$/i.test(full) ? ([0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as Rgb) : fallback;
}

/** Every [lon, lat] of a geometry. */
export function* positions(geometry: Shape['geometry']): Generator<Point> {
	if (!geometry) return;
	const c = geometry.coordinates as never;
	if (geometry.type === 'Point') yield c;
	else if (geometry.type === 'MultiPoint' || geometry.type === 'LineString') yield* c as Point[];
	else if (geometry.type === 'Polygon' || geometry.type === 'MultiLineString')
		for (const ring of c as Point[][]) yield* ring;
	else if (geometry.type === 'MultiPolygon')
		for (const polygon of c as Point[][][]) for (const ring of polygon) yield* ring;
}

/**
 * The map files at `base` (the Spaces CDN address of `maps/order-atlas`): `manifest.json` names the current
 * version, each file lives under it. Each file is downloaded once; a failed download is tried again next time.
 */
export function mapFiles(base: string, get: typeof fetch = (input, init) => fetch(input, init)): MapFileLoader {
	const json = async <T>(url: string): Promise<T> => {
		const response = await get(url);
		if (!response.ok) throw new Error(`Map file ${url}: HTTP ${response.status}`);
		return (await response.json()) as T;
	};
	let version: Promise<string> | null = null;
	const cache = new Map<string, Promise<Topology>>();
	return (name) => {
		let request = cache.get(name);
		if (!request) {
			version ??= json<{ version: string }>(`${base}/manifest.json`).then((manifest) => manifest.version);
			request = version.then((v) => json<Topology>(`${base}/${v}/${name}.topo.json`));
			request.catch(() => {
				cache.delete(name);
				version = null;
			});
			cache.set(name, request);
		}
		return request;
	};
}

const COLOURS = {
	ocean: ['--ins-globe-ocean', '#0b1830'],
	oceanHi: ['--ins-globe-ocean-hi', '#15305a'],
	land: ['--ins-globe-land', '#1f3150'],
	landDim: ['--ins-globe-land-dim', '#141f35'],
	landLift: ['--ins-globe-land-lift', '#2a4672'],
	border: ['--ins-globe-border', '#3d5b86'],
	borderDim: ['--ins-globe-border-dim', '#2a3e5f'],
	region: ['--ins-globe-region', '#6283b4'],
	grid: ['--ins-globe-grid', '#7fb4ff'],
	heatLo: ['--ins-globe-heat-lo', '#1f4560'],
	heatHi: ['--ins-globe-heat-hi', '#2c9a93'],
	accent: ['--ins-globe-accent', '#4fd1c5'],
	glow: ['--ins-globe-glow', '#4fd1c5'],
	ink: ['--ins-globe-ink', '#e6edf7'],
	mark: ['--ins-globe-dot', '#f5b74f'],
} as const;
type ColourName = keyof typeof COLOURS;

export class OrderAtlas {
	readonly el: HTMLElement;
	readonly ready: Promise<void>;
	readonly stage: HTMLDivElement;
	readonly panel: OrderListPanel;
	readonly tableBox: HTMLDivElement;
	path: AtlasPlace[] = [];
	places: AtlasPlace[] = [];
	leaf = false;
	busy = false;
	view: View = { lon: HOME[0], lat: HOME[1], scale: 1 };
	range: AtlasRange;
	private readonly o: AtlasOptions;
	private readonly reduce: boolean;
	private readonly canvas: HTMLCanvasElement;
	private readonly ctx: CanvasRenderingContext2D | null;
	private readonly leaders: SVGSVGElement;
	private readonly backBtn: HTMLButtonElement;
	private readonly crumbList: HTMLOListElement;
	private readonly nav: HTMLDivElement;
	private readonly numsEl: HTMLDivElement;
	private readonly dotsEl: HTMLDivElement;
	private readonly legend: HTMLDivElement;
	private readonly legendMain: HTMLSpanElement;
	private readonly hint: HTMLDivElement;
	private readonly statusEl: HTMLDivElement;
	private readonly live: HTMLParagraphElement;
	private chain: Promise<unknown>;
	private levels: Array<{ key: string; places: AtlasPlace[] } | undefined> = [];
	private placeByGeo = new Map<string, AtlasPlace>();
	private readonly admins = new Map<string, AdminMap | null>();
	private readonly badges = new Map<string, Badge>();
	private dots: Array<{ el: HTMLButtonElement; i: number }> = [];
	private dotsAt: Point | null = null;
	private hover: string | null = null;
	private size = { w: 0, h: 0 };
	private dpr = 1;
	private mix = 1;
	private reserved: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
	private inset = { top: 16, bottom: 18, side: 14 };
	private viewReach = Math.PI / 2;
	private levelTarget: View | null = null;
	private lastContinent: Point | null = null;
	private scene: Scene | null = null;
	private prevScene: Scene | null = null;
	private continents: Shape[] = [];
	private continentById = new Map<string, Shape>();
	private countries: Shape[] = [];
	private countryById = new Map<string, Shape>();
	private countriesFile: Topology | null = null;
	private worldMesh: GeoPermissibleObjects | null = null;
	private readonly continentMeshes = new Map<string, GeoPermissibleObjects>();
	private projection: GeoProjection = geoOrthographic();
	private pathFn: GeoPath | null = null;
	private colours = {} as Record<ColourName, string>;
	private tones = {} as Record<ColourName, Rgb>;
	private down: { id: number; x: number; y: number; view: View } | null = null;
	private dragged = false;
	private quietFocus = false;
	private frame = 0;
	private flyFrame = 0;
	private tintFrame = 0;
	private hoverTimer: ReturnType<typeof setTimeout> | undefined;
	private hintTimer: ReturnType<typeof setTimeout> | undefined;
	private resizeObserver: ResizeObserver | null = null;
	private readonly cleanups: Array<() => void> = [];

	constructor(element: HTMLElement, options: AtlasOptions) {
		this.el = element;
		this.o = options;
		this.range = options.range;
		this.reduce = options.reducedMotion ?? matchMedia('(prefers-reduced-motion: reduce)').matches;
		const L = options.labels;
		element.classList.add('ins-globe-atlas');
		element.replaceChildren();

		this.stage = el('div', 'ins-globe-stage');
		this.stage.setAttribute('role', 'group');
		this.stage.setAttribute('aria-label', L.globeAria);
		this.canvas = el('canvas', 'ins-globe-canvas');
		this.canvas.setAttribute('aria-hidden', 'true');
		this.ctx = (options.context ?? ((canvas) => canvas.getContext('2d')))(this.canvas);
		this.leaders = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		this.leaders.setAttribute('class', 'ins-globe-leaders');
		this.leaders.setAttribute('aria-hidden', 'true');
		this.nav = el('div', 'ins-globe-nav');
		this.backBtn = el('button', 'btn btn-sm ins-globe-back', L.back);
		this.backBtn.type = 'button';
		this.backBtn.hidden = true;
		this.backBtn.addEventListener('click', () => void this.back());
		const crumbs = el('nav', 'ins-globe-crumbs');
		crumbs.setAttribute('aria-label', L.levels);
		this.crumbList = el('ol');
		crumbs.append(this.crumbList);
		this.nav.append(this.backBtn, crumbs);
		this.numsEl = el('div', 'ins-globe-nums');
		this.dotsEl = el('div', 'ins-globe-dots');
		this.legend = el('div', 'ins-globe-legend');
		this.legendMain = el('span');
		this.legend.append(this.legendMain);
		this.hint = el('div', 'ins-globe-hint', L.wheelHint);
		this.hint.hidden = true;
		this.statusEl = el('div', 'ins-globe-status');
		this.statusEl.hidden = true;
		this.live = el('p', 'visually-hidden');
		this.live.setAttribute('aria-live', 'polite');
		this.stage.append(
			this.canvas,
			this.leaders,
			this.dotsEl,
			this.nav,
			this.numsEl,
			this.legend,
			this.hint,
			this.statusEl,
			this.live,
		);
		this.tableBox = el('div', 'ins-globe-table');
		this.tableBox.hidden = true;
		element.append(this.stage, this.tableBox, el('p', 'ins-globe-credit', L.credit));

		this.panel = new OrderListPanel(element, {
			labels: L,
			format: options.format,
			onOpen: (row) => options.onOpenOrder?.(row),
			onOpenAll: (place) => this.openAll(place.id),
			onClose: (place, { returnFocus }) => {
				const badge = this.badges.get(place.id);
				badge?.el.setAttribute('aria-expanded', 'false');
				if (returnFocus && badge) this.focusQuietly(badge.el);
			},
			onTabOut: (direction, place) => this.tabOut(direction, place),
		});

		this.listen(this.stage, 'pointerdown', (event) => this.onPointerDown(event as PointerEvent));
		this.listen(this.stage, 'pointermove', (event) => this.onHoverMove(event as PointerEvent));
		this.listen(this.stage, 'pointerleave', () => {
			if (!this.down) this.setHover(null);
		});
		this.listen(window, 'pointermove', (event) => this.onDragMove(event as PointerEvent));
		this.listen(window, 'pointerup', (event) => this.onPointerUp(event as PointerEvent));
		this.listen(window, 'pointercancel', () => this.endDrag());
		this.listen(this.stage, 'wheel', (event) => this.onWheel(event as WheelEvent), { passive: false });

		this.ready = this.start().catch((error: unknown) => {
			this.showStatus(L.mapFailed);
			this.el.dataset['ready'] = 'failed';
			throw error;
		});
		this.chain = this.ready.catch(() => undefined);
	}

	private listen(
		target: EventTarget,
		type: string,
		handler: (event: Event) => void,
		options?: AddEventListenerOptions,
	): void {
		target.addEventListener(type, handler, options);
		this.cleanups.push(() => target.removeEventListener(type, handler, options));
	}

	private showStatus(text: string): void {
		this.statusEl.textContent = text;
		this.statusEl.hidden = !text;
	}

	private setBusy(on: boolean): void {
		this.busy = on;
		this.el.dataset['busy'] = String(on);
	}

	/* ------------------------------------------------------------------ colours ---- */

	private readColours(): void {
		const style = getComputedStyle(this.el);
		for (const [name, [token, fallback]] of Object.entries(COLOURS) as Array<
			[ColourName, readonly [string, string]]
		>) {
			const tone = hexRgb(style.getPropertyValue(token), hexRgb(fallback, [0, 0, 0]));
			this.tones[name] = tone;
			this.colours[name] = rgb(tone);
		}
	}

	/** A shape's fill: shaded by its orders, brighter while pointed at. */
	private shade(t: number | null, hot: boolean): string {
		const base =
			t === null ? this.tones.land : mixRgb(this.tones.heatLo, this.tones.heatHi, 0.12 + 0.88 * clamp(t, 0, 1));
		return rgb(hot ? mixRgb(base, this.tones.ink, 0.3) : base);
	}

	/* ------------------------------------------------------------------ start ---- */

	private async start(): Promise<void> {
		const slow = setTimeout(() => this.showStatus(this.o.labels.mapLoading), 300);
		try {
			const [continentsFile, countriesFile, raw] = await Promise.all([
				this.o.maps('continents'),
				this.o.maps('countries'),
				this.o.source.counts('continent', [], this.range),
			]);
			this.continents = this.prepare(continentsFile, (p) => String(p['continent'])).features;
			this.continentById = new Map(this.continents.map((f) => [f.key, f]));
			const countries = this.prepare(countriesFile, (p) => String(p['iso2'] || p['id']));
			this.countries = countries.features;
			// Natural Earth keeps a few far territories under their country's code: the largest shape is the country.
			const area = (f: Shape) => geoArea(f as never);
			for (const f of this.countries) {
				const kept = this.countryById.get(f.key);
				if (!kept || area(f) > area(kept)) this.countryById.set(f.key, f);
			}
			this.countriesFile = countriesFile;
			this.worldMesh = topoMesh(countriesFile, countries.object as never, (a, b) => a !== b);
			this.pathFn = geoPath(this.projection.precision(0.4), this.ctx);
			this.readColours();
			this.measure();
			this.places = this.decorate(raw, 0, null);
			this.levels[0] = { key: `${this.rangeKey()}|`, places: this.places };
			this.placeByGeo = new Map(this.places.map((p) => [p.key, p]));
			this.scene = this.makeScene(null);
			this.view = this.targetFor(0);
			this.levelTarget = this.view;
			this.renderBadges(this.places);
			this.updateNav();
			this.drawNow();
			this.resizeObserver = new ResizeObserver(() => {
				const before = this.size.w;
				this.measure();
				if (!this.busy && Math.abs(before - this.size.w) > 1) {
					this.levelTarget = this.targetFor();
					this.view = { ...this.levelTarget };
				}
				this.drawNow();
			});
			this.resizeObserver.observe(this.stage);
			this.el.dataset['depth'] = '0';
			this.el.dataset['ready'] = 'true';
		} finally {
			clearTimeout(slow);
			if (this.statusEl.textContent === this.o.labels.mapLoading) this.showStatus('');
		}
	}

	/** Features from a TopoJSON file, each with its key and a circle that holds it (for quick culling). */
	private prepare(
		topology: Topology,
		keyOf: (p: Record<string, unknown>) => string,
	): { object: unknown; features: Shape[] } {
		const object = Object.values(topology.objects)[0];
		// A shape with no outline (Natural Earth keeps a few) has nothing to draw or point at.
		const features = (topoFeature(topology, object as never) as unknown as { features: Shape[] }).features.filter(
			(f) => f.geometry,
		);
		for (const shape of features) {
			this.rewind(shape);
			shape.properties ??= {};
			shape.key = keyOf(shape.properties);
			const centre = geoCentroid(shape as never);
			let reach = 0;
			for (const point of positions(shape.geometry)) reach = Math.max(reach, geoDistance(centre, point));
			shape.circle = { centre, reach };
		}
		return { object, features };
	}

	/** d3 reads a ring the other way round as "everything but this"; turn any such ring the right way. */
	private rewind(shape: Shape): void {
		const g = shape.geometry as { type: string; coordinates: unknown };
		// The map files hold polygons and multipolygons only.
		const polygons = g.type === 'Polygon' ? [g.coordinates as Point[][]] : (g.coordinates as Point[][][]);
		for (const rings of polygons)
			if (geoArea({ type: 'Polygon', coordinates: rings }) > 2 * Math.PI)
				for (const ring of rings) ring.reverse();
	}

	/**
	 * The parts of a shape that frame it: its largest piece, pieces at least a quarter of its size, and pieces
	 * inside the largest one's box (grown by 15%), so far islands and territories do not shrink the view.
	 */
	private mainParts(shape: Shape): Shape & { centre: Point } {
		if (shape.main) return shape.main;
		const g = shape.geometry;
		let main: Shape & { centre: Point };
		if (g?.type === 'MultiPolygon' && (g.coordinates as unknown[]).length > 1) {
			const parts = (g.coordinates as Point[][][]).map((coordinates) => {
				const polygon = { type: 'Polygon' as const, coordinates };
				return { coordinates, area: geoArea(polygon), centre: geoCentroid(polygon) };
			});
			const largest = parts.reduce((a, b) => (b.area > a.area ? b : a));
			const [[x0, y0], [x1Raw, y1]] = geoBounds({ type: 'Polygon', coordinates: largest.coordinates });
			const x1 = x1Raw < x0 ? x1Raw + 360 : x1Raw;
			const padX = (x1 - x0) * 0.15 + 0.2;
			const padY = (y1 - y0) * 0.15 + 0.2;
			const near = ([lon, lat]: Point) => {
				const x = lon < x0 - padX ? lon + 360 : lon;
				return x >= x0 - padX && x <= x1 + padX && lat >= y0 - padY && lat <= y1 + padY;
			};
			const keep = parts.filter((p) => p === largest || p.area >= largest.area * 0.25 || near(p.centre));
			const geometry = { type: 'MultiPolygon', coordinates: keep.map((p) => p.coordinates) };
			main = { ...shape, geometry, centre: geoCentroid({ type: 'Feature', properties: {}, geometry } as never) };
		} else main = { ...shape, centre: shape.circle.centre };
		shape.main = main;
		return main;
	}

	private continentMesh(id: string): GeoPermissibleObjects {
		let found = this.continentMeshes.get(id);
		if (!found) {
			const inside = (g: { properties?: Record<string, unknown> }) => g.properties?.['continent'] === id;
			const file = this.countriesFile as Topology;
			found = topoMesh(
				file,
				Object.values(file.objects)[0] as never,
				(a, b) => a !== b && (inside(a as never) || inside(b as never)),
			);
			this.continentMeshes.set(id, found);
		}
		return found;
	}

	/* ------------------------------------------------------------------ size, view and fitting ---- */

	private measure(): void {
		const box = this.stage.getBoundingClientRect();
		const w = Math.max(1, box.width);
		const h = Math.max(1, box.height);
		const dpr = Math.min(2, window.devicePixelRatio || 1);
		this.canvas.width = Math.round(w * dpr);
		this.canvas.height = Math.round(h * dpr);
		this.size = { w, h };
		this.dpr = dpr;
		this.measureReserved();
	}

	/** The corners the numbers keep clear of: the breadcrumb and the legend. */
	private measureReserved(): void {
		const box = this.stage.getBoundingClientRect();
		const rel = (b: DOMRect) => ({
			x0: b.left - box.left - 4,
			y0: b.top - box.top - 4,
			x1: b.right - box.left + 4,
			y1: b.bottom - box.top + 4,
		});
		const nav = this.nav.getBoundingClientRect();
		const legend = this.legend.getBoundingClientRect();
		this.reserved = [rel(nav), rel(legend)].filter((r) => r.x1 > r.x0 + 8 && r.y1 > r.y0 + 8);
		this.inset = {
			top: Math.max(16, nav.bottom - box.top + 8),
			bottom: Math.max(18, box.bottom - legend.top + 6),
			side: 14,
		};
	}

	/** The area a level's view fills, a little inside the corners. */
	private fitBox() {
		const { w, h } = this.size;
		const i = this.inset;
		const bw = Math.max(40, w - i.side * 2);
		const bh = Math.max(40, h - i.top - i.bottom);
		return { cx: w / 2, cy: i.top + bh / 2, w: bw * 0.9, h: bh * 0.9 };
	}

	private worldScale(): number {
		const box = this.fitBox();
		return (Math.min(box.w / 0.9, box.h / 0.9) / 2) * 0.97;
	}

	private applyView(): void {
		const { cx, cy } = this.fitBox();
		const { w, h } = this.size;
		this.projection
			.rotate([-this.view.lon, -this.view.lat])
			.scale(this.view.scale)
			.translate([cx, cy])
			.clipExtent([
				[-2, -2],
				[w + 2, h + 2],
			]);
		const half = Math.hypot(w, h) / 2 + 20;
		this.viewReach = half >= this.view.scale ? Math.PI / 2 : Math.asin(half / this.view.scale) * 1.15;
	}

	private inView(shape: Shape): boolean {
		return geoDistance([this.view.lon, this.view.lat], shape.circle.centre) - shape.circle.reach < this.viewReach;
	}

	/** The centre and scale that make `objects` and `points` fill the widget, never tighter than `minRadius` degrees. */
	private fit(
		objects: readonly Shape[],
		points: readonly Point[],
		minRadius: number,
		hint: Point | null = null,
	): View {
		const features = [
			...objects,
			...points.map((p) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: p } })),
		];
		const all = { type: 'FeatureCollection', features } as never;
		const unit = geoOrthographic().scale(1).translate([0, 0]).precision(0.05);
		const path = geoPath(unit);
		const invert = unit.invert as (point: Point) => Point;
		let centre: Point = hint ?? geoCentroid(all);
		for (let i = 0; i < 3; i += 1) {
			unit.rotate([-centre[0], -centre[1]]);
			const [[x0, y0], [x1, y1]] = path.bounds(all);
			centre = invert([(x0 + x1) / 2, (y0 + y1) / 2]);
		}
		unit.rotate([-centre[0], -centre[1]]);
		const [[x0, y0], [x1, y1]] = path.bounds(all);
		const box = this.fitBox();
		// Never tighter than `minRadius` degrees around the centre (every level below the world has one).
		const scale = Math.min(
			box.w / Math.max(x1 - x0, 1e-9),
			box.h / Math.max(y1 - y0, 1e-9),
			Math.min(box.w, box.h) / 2 / Math.sin(minRadius * DEG),
		);
		return { lon: centre[0], lat: centre[1], scale: Math.max(scale, this.worldScale()) };
	}

	/** The view for the current level (or `depth`, when stepping out). */
	private targetFor(depth = this.path.length): View {
		const here = this.path[depth - 1];
		if (!here) {
			const centre = this.lastContinent ?? HOME;
			return { lon: centre[0], lat: centre[1], scale: this.worldScale() };
		}
		const points = this.places.map((p) => p.at);
		if (this.leaf && depth === this.path.length)
			return this.fit([], [here.at], MIN_RADIUS[ORDERS] as number, here.at);
		if (depth === 1) {
			const conf = CONTINENT_POINTS[here.key];
			const anchor = conf?.at ?? here.at;
			const within = (conf?.within ?? 40) * DEG;
			const land = this.countries
				.filter((f) => f.properties['continent'] === here.key)
				.map((f) => this.mainParts(f))
				.filter((f) => geoDistance(f.centre, anchor) <= within);
			return this.fit(land, [...points, anchor], MIN_RADIUS[1] as number, anchor);
		}
		const shape =
			depth === 2
				? this.countryById.get(here.key)
				: depth === 3
					? this.scene?.admin?.byCode.get(here.key)
					: undefined;
		if (shape) return this.fit([this.mainParts(shape)], [], MIN_RADIUS[depth] as number);
		return this.fit([], [...points, here.at], MIN_RADIUS[Math.min(depth, 4)] as number);
	}

	/** Turns and zooms to `target` along the shortest way round, stepping back a little on long turns. */
	private fly(target: View, duration = FLY_MS, onProgress?: (k: number) => void): Promise<void> {
		cancelAnimationFrame(this.flyFrame);
		const from = { ...this.view };
		if (this.reduce || duration <= 0) {
			this.view = { ...target };
			this.mix = 1;
			onProgress?.(1);
			this.drawNow();
			return Promise.resolve();
		}
		const a: Point = [from.lon, from.lat];
		const b: Point = [target.lon, target.lat];
		const dist = geoDistance(a, b);
		const turn = geoInterpolate(a, b);
		const l0 = Math.log(from.scale);
		const l1 = Math.log(target.scale);
		const R = Math.min(this.size.w, this.size.h) / 2;
		const inSight = Math.log(Math.max(this.worldScale(), R / Math.sin(Math.min(Math.PI / 2, dist / 2 + 0.04))));
		const control = 2 * Math.min((l0 + l1) / 2, inSight) - (l0 + l1) / 2;
		const ms = duration * (1 + Math.min(0.45, dist / 3));
		return new Promise((resolve) => {
			const t0 = performance.now();
			const step = (now: number) => {
				const k = Math.min(1, (now - t0) / ms);
				const e = ease(k);
				const [lon, lat] = turn(e);
				const ls = (1 - e) * (1 - e) * l0 + 2 * e * (1 - e) * control + e * e * l1;
				this.view = { lon, lat, scale: Math.exp(ls) };
				this.mix = e;
				onProgress?.(k);
				if (k < 1) {
					this.drawNow();
					this.flyFrame = requestAnimationFrame(step);
				} else {
					this.view = { ...target };
					this.drawNow();
					resolve();
				}
			};
			this.flyFrame = requestAnimationFrame(step);
		});
	}

	/* ------------------------------------------------------------------ drawing ---- */

	private render(): void {
		if (this.frame || !this.scene) return;
		this.frame = requestAnimationFrame(() => {
			this.frame = 0;
			this.drawNow();
		});
	}

	private drawNow(): void {
		cancelAnimationFrame(this.frame);
		this.frame = 0;
		this.applyView();
		this.draw();
		this.sync();
	}

	private draw(): void {
		const ctx = this.ctx;
		const path = this.pathFn;
		if (!ctx || !path) return;
		const c = this.colours;
		const tone = this.tones;
		const { w, h } = this.size;
		ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
		ctx.clearRect(0, 0, w, h);
		const [cx, cy] = this.projection.translate();
		const r = this.view.scale;
		// a soft atmosphere just outside the rim
		if (r < Math.max(w, h) * 2.5) {
			const glow = ctx.createRadialGradient(cx, cy, r * 0.97, cx, cy, r * 1.16);
			glow.addColorStop(0, rgb(tone.glow, 0.32));
			glow.addColorStop(0.45, rgb(tone.glow, 0.09));
			glow.addColorStop(1, rgb(tone.glow, 0));
			ctx.fillStyle = glow;
			ctx.beginPath();
			ctx.arc(cx, cy, r * 1.16, 0, Math.PI * 2);
			ctx.fill();
		}
		// the sea, lit from the upper left
		const sea = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.05, cx, cy, r * 1.02);
		sea.addColorStop(0, c.oceanHi);
		sea.addColorStop(1, c.ocean);
		ctx.beginPath();
		path({ type: 'Sphere' });
		ctx.fillStyle = sea;
		ctx.fill();
		const grid = (alpha: number) => {
			ctx.beginPath();
			path(this.fineGrid() ?? geoGraticule10());
			ctx.strokeStyle = rgb(tone.grid, alpha);
			ctx.lineWidth = 0.6;
			ctx.stroke();
		};
		grid(0.08);
		// every country's land as one shape, so no seams show between them
		ctx.beginPath();
		for (const f of this.countries) if (this.inView(f)) path(f as never);
		ctx.fillStyle = c.land;
		ctx.fill();
		const scene = this.scene as Scene;
		if (this.prevScene && this.mix < 1) this.drawScene(ctx, path, this.prevScene, 1 - this.mix);
		this.drawScene(ctx, path, scene, this.prevScene ? this.mix : 1);
		// At a city the faint grid is the only sign of distance and movement.
		if (scene.depth >= 3) grid(0.06);
		// A soft light on the place a city or postal-code view is about.
		const focus = scene.depth >= 4 ? (this.leaf ? this.path.at(-1) : this.path[3])?.at : null;
		const spot = focus ? this.project(focus) : null;
		if (spot) {
			const light = ctx.createRadialGradient(spot[0], spot[1], 0, spot[0], spot[1], Math.min(w, h) * 0.5);
			light.addColorStop(0, rgb(tone.accent, 0.12 * (this.prevScene ? this.mix : 1)));
			light.addColorStop(1, rgb(tone.accent, 0));
			ctx.fillStyle = light;
			ctx.fillRect(0, 0, w, h);
		}
		ctx.beginPath();
		path({ type: 'Sphere' });
		ctx.strokeStyle = rgb(tone.accent, 0.35);
		ctx.lineWidth = 1;
		ctx.stroke();
	}

	/** Grid lines about 110 px apart once zoomed past the 10° world grid, over the part in sight only. */
	private fineGrid(): GeoPermissibleObjects | null {
		const perDegree = this.view.scale * DEG;
		if (5 * perDegree < 90) return null;
		// Zoom stops at eight times a postal code's view, where 0.005° is still under 220 px.
		const step = [5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002].find(
			(s) => s * perDegree <= 220,
		) as number;
		const reach = Math.min(89, this.viewReach / DEG);
		const { lon, lat } = this.view;
		const across = Math.min(179, reach / Math.max(0.05, Math.cos(Math.min(89, Math.abs(lat) + reach) * DEG)));
		const snap = (v: number) => Math.floor(v / step) * step;
		return geoGraticule()
			.extent([
				[snap(lon - across), Math.max(-89.9, snap(lat - reach))],
				[snap(lon + across) + step, Math.min(89.9, snap(lat + reach) + step)],
			])
			.step([step, step])
			.precision(Math.max(step / 4, 0.001))();
	}

	private heatOf(scene: Scene, id: string): number | null {
		const now = scene.heat.get(id);
		if (!scene.prevHeat || scene.heatT >= 1) return now ?? null;
		const before = scene.prevHeat.get(id);
		if (now === undefined && before === undefined) return null;
		return (before ?? 0) + ((now ?? 0) - (before ?? 0)) * scene.heatT;
	}

	private outline(
		ctx: CanvasRenderingContext2D,
		path: GeoPath,
		shape: GeoPermissibleObjects | null | undefined,
		colour: string,
		width: number,
	): void {
		if (!shape) return;
		ctx.beginPath();
		path(shape);
		ctx.strokeStyle = colour;
		ctx.lineWidth = width;
		ctx.stroke();
	}

	private drawScene(ctx: CanvasRenderingContext2D, path: GeoPath, scene: Scene, alpha: number): void {
		if (alpha <= 0.01) return;
		const c = this.colours;
		const tone = this.tones;
		const hover = scene === this.scene ? this.hover : null;
		ctx.save();
		ctx.globalAlpha = alpha;
		ctx.lineJoin = 'round';
		if (scene.depth === 0) {
			for (const f of this.continents) {
				if (!this.inView(f)) continue;
				ctx.beginPath();
				path(f as never);
				ctx.fillStyle = this.shade(this.heatOf(scene, f.key), f.key === hover);
				ctx.fill();
			}
			this.outline(ctx, path, hover ? (this.continentById.get(hover) as never) : null, c.accent, 1.8);
		} else if (scene.depth === 1) {
			const mine = (f: Shape) => f.properties['continent'] === scene.continent;
			ctx.beginPath();
			for (const f of this.countries) if (!mine(f) && this.inView(f)) path(f as never);
			ctx.fillStyle = c.landDim;
			ctx.fill();
			for (const f of this.countries) {
				if (!mine(f) || !this.inView(f)) continue;
				const t = this.heatOf(scene, f.key);
				if (t === null && f.key !== hover) continue;
				ctx.beginPath();
				path(f as never);
				ctx.fillStyle = this.shade(t, f.key === hover);
				ctx.fill();
			}
			this.outline(ctx, path, this.worldMesh, c.borderDim, 0.5);
			this.outline(ctx, path, this.continentMesh(scene.continent as string), c.border, 0.9);
			this.outline(
				ctx,
				path,
				this.continentById.get(scene.continent as string) as never,
				rgb(tone.accent, 0.45),
				1.2,
			);
			this.outline(ctx, path, hover ? (this.countryById.get(hover) as never) : null, c.ink, 1.6);
		} else {
			const country = this.countryById.get(scene.country as string);
			ctx.beginPath();
			for (const f of this.countries) if (f !== country && this.inView(f)) path(f as never);
			ctx.fillStyle = c.landDim;
			ctx.fill();
			this.outline(ctx, path, this.worldMesh, c.borderDim, 0.7);
			const admin = scene.admin;
			if (admin) {
				for (const f of admin.features) {
					if (!this.inView(f)) continue;
					let fillStyle: string | null;
					if (scene.depth === 2) {
						const t = this.heatOf(scene, f.key);
						fillStyle = t !== null || f.key === hover ? this.shade(t, f.key === hover) : null;
					} else if (f.key === scene.state) fillStyle = scene.depth === 3 ? c.landLift : c.land;
					else fillStyle = rgb(mixRgb(tone.land, tone.landDim, 0.55));
					if (!fillStyle) continue;
					ctx.beginPath();
					path(f as never);
					ctx.fillStyle = fillStyle;
					ctx.fill();
				}
				this.outline(ctx, path, admin.mesh, c.region, scene.depth === 2 ? 0.8 : 0.7);
			}
			this.outline(
				ctx,
				path,
				country as never,
				scene.depth === 2 ? c.accent : c.border,
				scene.depth === 2 ? 1.6 : 1.1,
			);
			if (scene.depth >= 3)
				this.outline(ctx, path, admin?.byCode.get(scene.state as string) as never, c.accent, 2);
			if (scene.depth === 2 && hover) this.outline(ctx, path, admin?.byCode.get(hover) as never, c.ink, 1.6);
			const p = scene.mark ? this.projection(scene.mark) : null;
			if (p) {
				ctx.beginPath();
				ctx.arc(p[0], p[1], 5, 0, Math.PI * 2);
				ctx.fillStyle = c.mark;
				ctx.fill();
				ctx.lineWidth = 2;
				ctx.strokeStyle = rgb(tone.mark, 0.35);
				ctx.beginPath();
				ctx.arc(p[0], p[1], 10, 0, Math.PI * 2);
				ctx.stroke();
			}
		}
		ctx.restore();
	}

	/* ------------------------------------------------------------------ pointing, dragging and zooming ---- */

	private stagePoint(event: { clientX: number; clientY: number }): Point {
		const box = this.stage.getBoundingClientRect();
		return [event.clientX - box.left, event.clientY - box.top];
	}

	/** The level's shape under the pointer, when it has orders. */
	private pick(event: PointerEvent): AtlasPlace | null {
		if (this.leaf || this.path.length > 2) return null;
		// d3 keeps a point off the globe on its rim, which the distance test below leaves out.
		const at = (this.projection.invert as (point: Point) => Point)(this.stagePoint(event));
		if (geoDistance(at, [this.view.lon, this.view.lat]) > Math.PI / 2) return null;
		const depth = this.path.length;
		const shapes =
			depth === 0
				? this.continents
				: depth === 1
					? this.countries.filter((f) => f.properties['continent'] === this.path[0]?.key)
					: (this.scene?.admin?.features ?? []);
		for (const f of shapes) {
			const place = this.placeByGeo.get(f.key);
			if (!place || geoDistance(at, f.circle.centre) > f.circle.reach + 1e-6) continue;
			if (geoContains(f as never, at)) return place;
		}
		return null;
	}

	private setHover(key: string | null): void {
		if (key === this.hover) return;
		this.hover = key;
		this.el.dataset['hover'] = key ?? '';
		for (const badge of this.badges.values())
			badge.el.classList.toggle('is-hot', key !== null && badge.place.key === key);
		this.stage.classList.toggle('is-pointing', key !== null);
		this.render();
	}

	private onPointerDown(event: PointerEvent): void {
		if (event.button !== 0 || this.busy || !this.scene) return;
		if ((event.target as Element).closest('.ins-globe-num, .ins-globe-dot, .ins-globe-nav')) return;
		this.down = { id: event.pointerId, x: event.clientX, y: event.clientY, view: { ...this.view } };
		this.dragged = false;
	}

	private onDragMove(event: PointerEvent): void {
		const down = this.down;
		if (!down || event.pointerId !== down.id) return;
		const dx = event.clientX - down.x;
		const dy = event.clientY - down.y;
		if (!this.dragged) {
			if (Math.hypot(dx, dy) < 5) return;
			this.dragged = true;
			this.panel.hide();
			this.setHover(null);
			this.stage.classList.add('is-dragging');
		}
		const perPixel = 1 / (down.view.scale * DEG);
		let centre: Point = [down.view.lon - dx * perPixel, clamp(down.view.lat + dy * perPixel, -85, 85)];
		// From a country down, the view pans gently and stays near the place it shows.
		if (this.path.length >= 2 && this.levelTarget) {
			const home: Point = [this.levelTarget.lon, this.levelTarget.lat];
			const limit = Math.asin(Math.min(1, Math.max(this.size.w, this.size.h) / 2 / this.levelTarget.scale));
			const away = geoDistance(home, centre);
			if (away > limit) centre = geoInterpolate(home, centre)(limit / away);
		}
		this.view = { lon: centre[0], lat: centre[1], scale: this.view.scale };
		this.render();
	}

	private onHoverMove(event: PointerEvent): void {
		if (this.down || this.busy || event.pointerType === 'touch' || event.target !== this.canvas) return;
		this.setHover(this.pick(event)?.key ?? null);
	}

	private onPointerUp(event: PointerEvent): void {
		const down = this.down;
		if (!down || event.pointerId !== down.id) return;
		const dragged = this.dragged;
		this.endDrag();
		if (dragged || event.target !== this.canvas || this.busy) return;
		const place = this.pick(event);
		if (place) void this.drill(place);
	}

	private endDrag(): void {
		this.down = null;
		this.dragged = false;
		this.stage.classList.remove('is-dragging');
	}

	/** Ctrl or ⌘ and the wheel zoom; the plain wheel scrolls the page and shows how to zoom. */
	private onWheel(event: WheelEvent): void {
		if (!this.scene) return;
		if (!(event.ctrlKey || event.metaKey)) {
			this.hint.hidden = false;
			clearTimeout(this.hintTimer);
			this.hintTimer = setTimeout(() => (this.hint.hidden = true), 1400);
			return;
		}
		event.preventDefault();
		this.hint.hidden = true;
		const base = (this.levelTarget as View).scale;
		const low = base * (this.path.length ? 0.6 : 0.7);
		this.view = {
			...this.view,
			scale: clamp(this.view.scale * Math.exp(-event.deltaY * 0.0022), low, base * MAX_ZOOM),
		};
		this.render();
	}

	/* ------------------------------------------------------------------ levels ---- */

	/** Names and positions for a level's places; a place the map cannot put anywhere is left out. */
	private decorate(list: readonly AtlasPlaceInput[], depth: number, admin: AdminMap | null): AtlasPlace[] {
		const level = ATLAS_LEVELS[depth] as AtlasLevel;
		return list.flatMap((p, order) => {
			if (p.count <= 0) return [];
			const shape =
				depth === 0
					? this.continentById.get(p.key)
					: depth === 1
						? this.countryById.get(p.key)
						: depth === 2
							? admin?.byCode.get(p.key)
							: undefined;
			const props = shape?.properties ?? {};
			const name =
				depth === 0
					? (this.o.labels.continents[p.key] ?? p.key)
					: typeof props['name'] === 'string'
						? props['name']
						: p.key;
			let at: Point | null = typeof p.lon === 'number' && typeof p.lat === 'number' ? [p.lon, p.lat] : null;
			at ??= depth === 0 ? (CONTINENT_POINTS[p.key]?.at ?? null) : null;
			if (!at && typeof props['lx'] === 'number' && typeof props['ly'] === 'number')
				at = [props['lx'], props['ly']];
			if (!at && shape) at = shape.circle.centre;
			return at ? [{ ...p, level, name, at, order }] : [];
		});
	}

	/** The dates and the filters a level's numbers were read for. */
	private rangeKey(): string {
		return `${this.range.key}|${this.range.from}|${this.range.to}`;
	}

	private async placesAt(depth: number, admin: AdminMap | null): Promise<AtlasPlace[]> {
		const parents = this.path.slice(0, depth);
		const key = `${this.rangeKey()}|${parents.map((p) => p.key).join('/')}`;
		const cached = this.levels[depth];
		if (cached?.key === key) return cached.places;
		const raw = await this.o.source.counts(ATLAS_LEVELS[depth] as AtlasLevel, parents, this.range);
		const places = this.decorate(raw, depth, admin);
		this.levels[depth] = { key, places };
		return places;
	}

	/** The name of a country's States file: its map id (`IND`), or its key when the map has no shape for it. */
	private adminId(country: AtlasPlace): string {
		return String(this.countryById.get(country.key)?.properties['id'] ?? country.key);
	}

	/** A country's States, loaded once ("Loading the map…" if it takes a while); null when it has none. */
	private async loadAdmin(country: AtlasPlace): Promise<AdminMap | null> {
		const id = this.adminId(country);
		if (this.admins.has(id)) return this.admins.get(id) as AdminMap | null;
		const slow = setTimeout(() => this.showStatus(this.o.labels.mapLoading), 300);
		try {
			const topology = await this.o.maps(`admin1/${id}`);
			const { object, features } = this.prepare(topology, (p) => String(p['code']));
			const admin = {
				features,
				byCode: new Map(features.map((f) => [f.key, f])),
				mesh: topoMesh(topology, object as never, (a, b) => a !== b),
			};
			this.admins.set(id, admin);
			return admin;
		} catch {
			this.admins.set(id, null);
			return null;
		} finally {
			clearTimeout(slow);
			this.showStatus('');
		}
	}

	private makeScene(admin: AdminMap | null): Scene {
		const depth = this.path.length;
		const heat = new Map<string, number>();
		if (!this.leaf && depth <= 2) {
			const max = Math.max(1, ...this.places.map((p) => p.count));
			for (const p of this.places) heat.set(p.key, Math.sqrt(p.count / max));
		}
		return {
			depth,
			continent: this.path[0]?.key ?? null,
			country: this.path[1]?.key ?? null,
			state: this.path[2]?.key ?? null,
			admin: depth >= 2 ? admin : null,
			heat,
			prevHeat: null,
			heatT: 1,
			mark: this.leaf ? (this.path.at(-1) as AtlasPlace).at : null,
		};
	}

	private queue<T>(task: () => Promise<T>): Promise<T> {
		const run = this.chain.then(task);
		this.chain = run.catch(() => undefined);
		return run;
	}

	/** Goes into a place: its smaller places, or its orders at the last level. */
	drill(place: AtlasPlace, { fromKeyboard = false } = {}): Promise<boolean> {
		if (this.busy || this.leaf) return Promise.resolve(false);
		return this.queue(() => this.drillNow(place, fromKeyboard));
	}

	private async drillNow(place: AtlasPlace, fromKeyboard = false): Promise<boolean> {
		const depth = this.path.length + 1;
		// A second click queued behind the one that reached the orders.
		if (this.leaf) return false;
		this.setBusy(true);
		this.panel.hide();
		clearTimeout(this.hoverTimer);
		this.setHover(null);
		try {
			const admin = depth === 2 ? await this.loadAdmin(place) : ((this.scene as Scene).admin ?? null);
			this.path = [...this.path, place];
			let leaf = depth === ORDERS || place.leaf === true;
			let places: AtlasPlace[] = [];
			if (!leaf) {
				places = await this.placesAt(depth, admin);
				if (depth === ORDERS - 1 && !places.length) leaf = true;
			}
			const orders = leaf ? await this.o.source.orders(this.path, this.range, TABLE_ROWS) : null;
			this.leaf = leaf;
			this.places = places;
			if (depth === 1) this.lastContinent = place.at;
			await this.transition(this.makeScene(admin), 0.62, () => {
				if (orders) this.renderDots(place, orders.rows);
				else this.renderBadges(places, true);
			});
			if (orders) this.renderTable(place, orders);
			if (fromKeyboard) this.backBtn.focus();
			return true;
		} catch (error) {
			this.path = this.path.filter((p) => p !== place);
			throw error;
		} finally {
			this.setBusy(false);
		}
	}

	/** Steps out to `depth` (0 = the world). */
	climb(depth: number): Promise<boolean> {
		if (this.busy || depth >= this.path.length) return Promise.resolve(false);
		return this.queue(() => this.climbNow(depth));
	}

	private async climbNow(depth: number): Promise<boolean> {
		if (depth >= this.path.length) return false;
		this.setBusy(true);
		this.panel.hide();
		this.setHover(null);
		try {
			this.path = this.path.slice(0, depth);
			this.leaf = false;
			const country = this.path[1];
			// A country's States were loaded (or found missing) on the way in.
			const admin = country ? (this.admins.get(this.adminId(country)) as AdminMap | null) : null;
			const places = await this.placesAt(depth, admin);
			this.places = places;
			await this.transition(this.makeScene(admin), 0.5, () => this.renderBadges(places, true));
			return true;
		} finally {
			this.setBusy(false);
		}
	}

	back(): Promise<boolean> {
		return this.climb(Math.max(0, this.path.length - 1));
	}

	/** Goes to a path of place keys, e.g. ['Asia', 'IN']; steps out and in as needed. */
	goTo(keys: readonly string[]): Promise<boolean> {
		return this.queue(async () => {
			let common = 0;
			while (common < this.path.length && common < keys.length && this.path[common]?.key === keys[common])
				common += 1;
			if (this.path.length > common) await this.climbNow(common);
			for (let depth = common; depth < keys.length; depth += 1) {
				const place = this.leaf ? undefined : this.places.find((p) => p.key === keys[depth]);
				if (!place) return false;
				await this.drillNow(place);
			}
			return true;
		});
	}

	/** Moves to the scene of the new level: numbers out, turn and zoom, the new numbers in. */
	private async transition(scene: Scene, revealAt: number, reveal: () => void): Promise<void> {
		this.prevScene = this.scene;
		this.scene = scene;
		this.mix = 0;
		this.placeByGeo = new Map(this.places.map((p) => [p.key, p]));
		this.tableBox.hidden = true;
		this.clearDots();
		this.fadeOutBadges();
		this.updateNav();
		const target = this.targetFor();
		this.levelTarget = target;
		let shown = false;
		await this.fly(target, FLY_MS, (k) => {
			if (shown || k < revealAt) return;
			shown = true;
			reveal();
		});
		this.prevScene = null;
		this.mix = 1;
		this.el.dataset['depth'] = String(this.path.length);
		this.el.dataset['leaf'] = String(this.leaf);
		this.drawNow();
	}

	/* ------------------------------------------------------------------ dates ---- */

	/** New dates: every number changes in place at the level shown. */
	setRange(range: AtlasRange): Promise<void> {
		return this.queue(async () => {
			this.range = range;
			this.panel.hide();
			if (!this.scene) return;
			if (this.leaf) {
				const place = this.path.at(-1) as AtlasPlace;
				const orders = await this.o.source.orders(this.path, range, TABLE_ROWS);
				this.renderDots(place, orders.rows);
				this.renderTable(place, orders);
			} else {
				const places = await this.placesAt(this.path.length, this.scene.admin);
				this.places = places;
				this.placeByGeo = new Map(places.map((p) => [p.key, p]));
				this.updateBadges(places);
				this.retint(places);
			}
			this.updateNav();
		});
	}

	/** New shading for new counts, blended over 0.6 s. */
	private retint(places: readonly AtlasPlace[]): void {
		const scene = this.scene as Scene;
		const before = new Map<string, number>();
		for (const id of new Set([...scene.heat.keys(), ...(scene.prevHeat?.keys() ?? [])]))
			before.set(id, this.heatOf(scene, id) as number);
		const heat = new Map<string, number>();
		if (scene.depth <= 2) {
			const max = Math.max(1, ...places.map((p) => p.count));
			for (const p of places) heat.set(p.key, Math.sqrt(p.count / max));
		}
		scene.prevHeat = before;
		scene.heat = heat;
		scene.heatT = 0;
		cancelAnimationFrame(this.tintFrame);
		if (this.reduce) {
			scene.heatT = 1;
			this.render();
			return;
		}
		const t0 = performance.now();
		const step = (now: number) => {
			scene.heatT = ease(Math.min(1, (now - t0) / 600));
			this.render();
			if (scene.heatT < 1) this.tintFrame = requestAnimationFrame(step);
		};
		this.tintFrame = requestAnimationFrame(step);
	}

	/* ------------------------------------------------------------------ numbers ---- */

	private panelName(place: AtlasPlace): string {
		return place.sub ? fill(this.o.labels.placeWithArea, { code: place.name, area: place.sub }) : place.name;
	}

	private badgeLabel(place: AtlasPlace): string {
		const last = this.path.length === ORDERS - 1 || place.leaf === true;
		const L = this.o.labels;
		return fill(last ? L.numAriaLast : L.numAria, {
			name: this.panelName(place),
			count: this.o.format.count(place.count),
		});
	}

	private renderBadges(places: readonly AtlasPlace[], fadeIn = false): void {
		for (const badge of this.badges.values()) badge.el.remove();
		this.badges.clear();
		const max = Math.max(1, ...places.map((p) => p.count));
		for (const place of places) this.badges.set(place.key, this.makeBadge(place, max, fadeIn));
		this.sync();
		if (fadeIn) this.settleNew();
		this.showStatus(places.length ? '' : this.o.labels.noOrders);
	}

	/** New numbers fade in on the frame after they are placed. */
	private settleNew(): void {
		requestAnimationFrame(() =>
			requestAnimationFrame(() => {
				for (const badge of this.badges.values()) badge.el.classList.remove('is-new');
			}),
		);
	}

	private makeBadge(place: AtlasPlace, max: number, fadeIn: boolean): Badge {
		const button = el('button', 'ins-globe-num');
		button.type = 'button';
		button.dataset['key'] = place.key;
		button.setAttribute('aria-haspopup', 'dialog');
		button.setAttribute('aria-expanded', 'false');
		button.setAttribute('aria-controls', this.panel.el.id);
		if (fadeIn) button.classList.add('is-new');
		const bubble = el('span', 'ins-globe-num-b');
		const num = el('b', '', this.o.format.count(place.count));
		bubble.append(num);
		button.append(bubble, el('span', 'ins-globe-num-name', place.name));
		const badge: Badge = { place, el: button, bubble, num, d: 0, w: 0, nameW: 0, ox: 0, oy: 0, shown: false };
		this.sizeBadge(badge, max);
		button.setAttribute('aria-label', this.badgeLabel(place));
		button.addEventListener('pointerenter', (event) => {
			if (event.pointerType === 'touch' || this.down) return;
			this.setHover(badge.place.key);
			clearTimeout(this.hoverTimer);
			this.hoverTimer = setTimeout(() => this.openPanel(badge), 110);
		});
		button.addEventListener('pointerleave', () => {
			clearTimeout(this.hoverTimer);
			if (this.hover === badge.place.key) this.setHover(null);
			this.panel.scheduleHide();
		});
		button.addEventListener('focus', () => {
			if (this.quietFocus) {
				this.quietFocus = false;
				return;
			}
			if (!badge.shown && !this.busy) void this.turnTo(badge.place).then(() => this.openPanel(badge));
			else this.openPanel(badge);
		});
		button.addEventListener('blur', (event) => {
			if (!this.panel.el.contains(event.relatedTarget as Node | null)) this.panel.scheduleHide();
		});
		button.addEventListener('click', (event) => {
			if (!this.busy) void this.drill(badge.place, { fromKeyboard: event.detail === 0 });
		});
		button.addEventListener('keydown', (event) => {
			if (event.key === 'Tab' && !event.shiftKey && this.panel.open && this.panel.place?.id === badge.place.key) {
				event.preventDefault();
				this.panel.focusFirst();
			} else if (event.key === 'Escape' && this.panel.open) {
				event.preventDefault();
				this.panel.hide();
			}
		});
		this.numsEl.append(button);
		return badge;
	}

	private sizeBadge(badge: Badge, max: number): void {
		badge.d = 21 + 33 * Math.sqrt(badge.place.count / max);
		badge.w = Math.max(badge.d, this.o.format.count(badge.place.count).length * 7.4 + 11);
		badge.bubble.style.width = `${Math.round(badge.w)}px`;
		badge.bubble.style.height = `${Math.round(badge.d)}px`;
		badge.nameW = badge.place.name.length * 6.3 + 6;
	}

	/** New counts for the same level: bubbles grow and shrink in place, numbers count to the new value. */
	private updateBadges(places: readonly AtlasPlace[]): void {
		const max = Math.max(1, ...places.map((p) => p.count));
		const next = new Set(places.map((p) => p.key));
		for (const [key, badge] of this.badges) {
			if (next.has(key)) continue;
			badge.el.classList.add('is-leaving');
			badge.leaving = true;
			this.badges.delete(key);
			setTimeout(() => badge.el.remove(), 320);
		}
		for (const place of places) {
			const badge = this.badges.get(place.key);
			if (!badge) {
				this.badges.set(place.key, this.makeBadge(place, max, true));
				continue;
			}
			const from = badge.place.count;
			badge.place = place;
			this.sizeBadge(badge, max);
			badge.el.setAttribute('aria-label', this.badgeLabel(place));
			this.countTo(badge.num, from, place.count);
		}
		// The Tab order stays biggest first.
		for (const place of places) this.numsEl.append((this.badges.get(place.key) as Badge).el);
		this.settleNew();
		this.sync();
		this.showStatus(places.length ? '' : this.o.labels.noOrders);
	}

	private countTo(node: HTMLElement, from: number, to: number): void {
		const format = this.o.format;
		if (this.reduce || from === to) {
			node.textContent = format.count(to);
			return;
		}
		const t0 = performance.now();
		const step = (now: number) => {
			const k = Math.min(1, (now - t0) / 600);
			node.textContent = format.count(Math.round(from + (to - from) * ease(k)));
			if (k < 1) requestAnimationFrame(step);
		};
		requestAnimationFrame(step);
	}

	private fadeOutBadges(): void {
		for (const badge of this.badges.values()) {
			badge.el.classList.add('is-leaving');
			badge.el.tabIndex = -1;
			badge.leaving = true;
		}
		this.leaders.replaceChildren();
	}

	/**
	 * Puts every number on its place each frame. A number that would sit on a bigger one moves to the nearest
	 * free spot (outwards in a spiral) with a thin line to its place; names go only where they fit.
	 */
	private sync(): void {
		const { w: W, h: H } = this.size;
		const centre: Point = [this.view.lon, this.view.lat];
		const list: Badge[] = [];
		for (const badge of this.badges.values()) {
			const p = geoDistance(badge.place.at, centre) < Math.PI / 2 - 0.04 ? this.projection(badge.place.at) : null;
			badge.shown =
				Boolean(p) &&
				!badge.leaving &&
				(p as Point)[0] >= 0 &&
				(p as Point)[0] <= W &&
				(p as Point)[1] >= 0 &&
				(p as Point)[1] <= H;
			if (p) [badge.x, badge.y] = p;
			if (badge.shown) list.push(badge);
		}
		list.sort((a, b) => b.place.count - a.place.count || a.place.order - b.place.order);
		const reserved = this.reserved;
		const hitsRect = (x: number, y: number, r: number, b: { x0: number; y0: number; x1: number; y1: number }) =>
			Math.hypot(x - clamp(x, b.x0, b.x1), y - clamp(y, b.y0, b.y1)) < r;
		const maxR = Math.max(16, ...list.map((b) => b.w / 2 + 2));
		const cell = maxR * 2 + 2;
		const grid = new Map<string, Array<{ x: number; y: number; r: number; badge: Badge }>>();
		const circles: Array<{ x: number; y: number; r: number; badge: Badge }> = [];
		const near = (x: number, y: number) => {
			const i = Math.floor(x / cell);
			const j = Math.floor(y / cell);
			const out: Array<{ x: number; y: number; r: number; badge: Badge }> = [];
			for (let a = i - 1; a <= i + 1; a += 1)
				for (let b = j - 1; b <= j + 1; b += 1) out.push(...(grid.get(`${a},${b}`) ?? []));
			return out;
		};
		for (const badge of list) {
			const r = badge.w / 2 + 2;
			const bx = badge.x as number;
			const by = badge.y as number;
			const free = (ox: number, oy: number) => {
				const x = bx + ox;
				const y = by + oy;
				if (x - r < 2 || x + r > W - 2 || y - r < 2 || y + r > H - 2) return false;
				if (reserved.some((b) => hitsRect(x, y, r, b))) return false;
				return !near(x, y).some((c) => Math.hypot(c.x - x, c.y - y) < c.r + r);
			};
			// Its own place, else where it sat last time, else outwards in a spiral; on its place if nothing is free.
			const tries: Point[] = [
				[0, 0],
				[badge.ox, badge.oy],
			];
			for (let i = 1; i <= 360; i += 1) {
				const dist = r * 1.02 * Math.sqrt(i);
				const angle = i * GOLDEN - Math.PI / 2;
				tries.push([Math.cos(angle) * dist, Math.sin(angle) * dist]);
			}
			tries.push([0, 0]);
			[badge.ox, badge.oy] = tries.find(([ox, oy], i) => i === tries.length - 1 || free(ox, oy)) as Point;
			const circle = { x: bx + badge.ox, y: by + badge.oy, r, badge };
			const key = `${Math.floor(circle.x / cell)},${Math.floor(circle.y / cell)}`;
			grid.set(key, [...(grid.get(key) ?? []), circle]);
			circles.push(circle);
		}
		for (const badge of this.badges.values()) {
			badge.el.classList.toggle('is-away', !badge.shown);
			if (badge.x === undefined) continue;
			badge.el.style.transform = `translate(${(badge.x + badge.ox).toFixed(1)}px, ${((badge.y as number) + badge.oy).toFixed(1)}px) translate(-50%, -50%)`;
		}
		const names: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
		const overlaps = (a: (typeof names)[number], b: (typeof names)[number]) =>
			a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
		let lines = '';
		for (const c of circles) {
			const badge = c.badge;
			const nw = badge.nameW;
			const half = badge.w / 2;
			const sides: Record<string, (typeof names)[number]> = {
				below: { x0: c.x - nw / 2, y0: c.y + badge.d / 2, x1: c.x + nw / 2, y1: c.y + badge.d / 2 + 14 },
				above: { x0: c.x - nw / 2, y0: c.y - badge.d / 2 - 14, x1: c.x + nw / 2, y1: c.y - badge.d / 2 },
				right: { x0: c.x + half + 3, y0: c.y - 7, x1: c.x + half + 3 + nw, y1: c.y + 7 },
				left: { x0: c.x - half - 3 - nw, y0: c.y - 7, x1: c.x - half - 3, y1: c.y + 7 },
			};
			const side = [badge.side, 'below', 'above', 'right', 'left'].find((name): name is string => {
				const box = name ? sides[name] : undefined;
				if (!box) return false;
				const around = [...near(c.x, c.y), ...near((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2)];
				return (
					box.x0 > 2 &&
					box.x1 < W - 2 &&
					box.y0 > 2 &&
					box.y1 < H - 2 &&
					!around.some((o) => o !== c && hitsRect(o.x, o.y, o.r, box)) &&
					!names.some((n) => overlaps(n, box)) &&
					!reserved.some((b) => overlaps(b, box))
				);
			});
			if (side !== badge.side) {
				badge.el.classList.remove('name-below', 'name-above', 'name-right', 'name-left');
				badge.el.classList.toggle(`name-${side}`, side !== undefined);
				badge.side = side;
			}
			badge.el.classList.toggle('no-name', !side);
			if (side) names.push(sides[side] as (typeof names)[number]);
			if (badge.ox || badge.oy) {
				const len = Math.hypot(badge.ox, badge.oy);
				const x = badge.x as number;
				const y = badge.y as number;
				const ex = x + badge.ox * (1 - c.r / len);
				const ey = y + badge.oy * (1 - c.r / len);
				lines += `<line x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.2"/>`;
			}
		}
		this.leaders.innerHTML = lines;
		if (this.dotsAt) {
			const p = this.project(this.dotsAt);
			for (const dot of this.dots) {
				dot.el.hidden = !p;
				if (!p) continue;
				const dist = 16 * Math.sqrt(dot.i + 0.5);
				const angle = dot.i * GOLDEN;
				dot.el.style.transform = `translate(${(p[0] + Math.cos(angle) * dist).toFixed(1)}px, ${(p[1] + Math.sin(angle) * dist).toFixed(1)}px) translate(-50%, -50%)`;
			}
		}
		const open = this.panel.open && this.panel.place ? this.badges.get(this.panel.place.id) : undefined;
		if (open && !open.shown) this.panel.hide();
		else if (open) this.panel.position(open.bubble.getBoundingClientRect());
	}

	/* ------------------------------------------------------------------ the panel ---- */

	private openPanel(badge: Badge): void {
		if (this.busy || this.dragged || badge.leaving || this.badges.get(badge.place.key) !== badge) return;
		for (const other of this.badges.values()) other.el.setAttribute('aria-expanded', String(other === badge));
		const place: PanelPlace = { id: badge.place.key, name: this.panelName(badge.place), count: badge.place.count };
		const data = this.o.source.orders([...this.path, badge.place], this.range, PANEL_ROWS);
		this.panel.show(badge.bubble.getBoundingClientRect(), place, data, {
			anchorEl: badge.el,
			rangeLabel: this.range.label,
		});
	}

	/** Open all N in Orders, for a number at this level or for the place shown. */
	private openAll(key: string): void {
		const place = this.badges.get(key)?.place;
		const path = place ? [...this.path, place] : this.path;
		this.o.onOpenAll?.(path, place?.count ?? 0);
	}

	private tabOut(direction: 'back' | 'forward', place: PanelPlace): void {
		const badge = this.badges.get(place.id);
		this.panel.hide();
		if (!badge) return;
		if (direction === 'back') {
			this.focusQuietly(badge.el);
			return;
		}
		// The next place Tab would reach after the number: the next number, or what follows the globe.
		const all = [
			...document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]'),
		].filter(
			(node) =>
				node.tabIndex >= 0 &&
				!(node as HTMLButtonElement).disabled &&
				!node.closest('[hidden]') &&
				!this.panel.el.contains(node),
		);
		all[all.indexOf(badge.el) + 1]?.focus();
	}

	/** Moves focus back to a number without opening its panel again. */
	private focusQuietly(node: HTMLElement): void {
		this.quietFocus = true;
		node.focus({ preventScroll: true });
		setTimeout(() => (this.quietFocus = false), 0);
	}

	/** Turns the globe so a place faces the viewer, keeping the zoom. */
	private turnTo(place: AtlasPlace): Promise<void> {
		return this.fly({ lon: place.at[0], lat: place.at[1], scale: this.view.scale }, 600);
	}

	/* ------------------------------------------------------------------ the last level: dots and the table ---- */

	private clearDots(): void {
		for (const dot of this.dots) dot.el.remove();
		this.dots = [];
		this.dotsAt = null;
	}

	private renderDots(place: AtlasPlace, rows: readonly AtlasOrderRow[]): void {
		this.clearDots();
		this.dotsAt = place.at;
		const { labels: L, format } = this.o;
		rows.forEach((row, i) => {
			const dot = el('button', 'ins-globe-dot');
			dot.type = 'button';
			dot.tabIndex = -1;
			const text = fill(L.dotAria, {
				no: row.no,
				who: row.who,
				amount: format.amount(row.amount),
				when: format.when(row.when),
			});
			dot.setAttribute('aria-label', text);
			dot.title = text;
			if (!this.reduce) dot.style.animationDelay = `${Math.min(i, 60) * 12}ms`;
			dot.addEventListener('click', () => this.o.onOpenOrder?.(row));
			dot.addEventListener('pointerenter', () => this.mark(i, true));
			dot.addEventListener('pointerleave', () => this.mark(i, false));
			this.dotsEl.append(dot);
			this.dots.push({ el: dot, i });
		});
		this.showStatus(rows.length ? '' : L.noOrders);
		this.sync();
	}

	/** Marks an order's dot and its row in the table together. */
	private mark(i: number, on: boolean): void {
		this.tableBox.querySelector(`tr[data-i="${i}"]`)?.classList.toggle('is-hot', on);
		this.dots[i]?.el.classList.toggle('is-hot', on);
	}

	private renderTable(place: AtlasPlace, { total, rows }: AtlasOrders): void {
		const { labels: L, format } = this.o;
		const box = this.tableBox;
		const name = this.panelName(place);
		box.replaceChildren();
		const head = el('div', 'ins-globe-table-head');
		head.append(el('b', '', fill(L.tableTitle, { name, count: format.count(total), range: this.range.label })));
		if (total) {
			const all = el('button', 'ins-globe-tip-all', fill(L.openAll, { total: format.count(total) }));
			all.type = 'button';
			all.addEventListener('click', () => this.o.onOpenAll?.(this.path, total));
			head.append(all);
		}
		box.append(head);
		box.hidden = false;
		if (!rows.length) {
			box.append(el('p', 'ins-globe-table-foot', L.noOrders));
			return;
		}
		const scroll = el('div', 'ins-globe-table-scroll');
		scroll.tabIndex = 0;
		scroll.setAttribute('role', 'region');
		scroll.setAttribute('aria-label', fill(L.tableAria, { name }));
		const table = el('table', 'table table-sm mb-0');
		const headRow = el('tr');
		for (const key of ['no', 'when', 'who', 'amount', 'status'] as const) {
			const th = el('th', key === 'amount' ? 'text-end' : '', L.columns[key]);
			th.scope = 'col';
			headRow.append(th);
		}
		const thead = el('thead');
		thead.append(headRow);
		const body = el('tbody');
		rows.forEach((row, i) => {
			const tr = el('tr');
			tr.dataset['i'] = String(i);
			const link = el('button', 'ins-globe-link', row.no);
			link.type = 'button';
			const when = format.when(row.when);
			const amount = format.amount(row.amount);
			link.setAttribute(
				'aria-label',
				fill(L.rowAria, { no: row.no, who: row.who, amount, when, status: row.status }),
			);
			link.addEventListener('click', (event) => {
				event.stopPropagation();
				this.o.onOpenOrder?.(row);
			});
			link.addEventListener('focus', () => this.mark(i, true));
			link.addEventListener('blur', () => this.mark(i, false));
			const first = el('td');
			first.append(link);
			tr.append(
				first,
				el('td', '', when),
				el('td', '', row.who),
				el('td', 'text-end', amount),
				el('td', '', row.status),
			);
			tr.addEventListener('click', () => this.o.onOpenOrder?.(row));
			tr.addEventListener('pointerenter', () => this.mark(i, true));
			tr.addEventListener('pointerleave', () => this.mark(i, false));
			body.append(tr);
		});
		table.append(thead, body);
		scroll.append(table);
		box.append(scroll);
		if (rows.length < total)
			box.append(
				el(
					'p',
					'ins-globe-table-foot',
					fill(L.latestOf, { shown: format.count(rows.length), total: format.count(total) }),
				),
			);
	}

	/* ------------------------------------------------------------------ breadcrumb, legend, announcements ---- */

	private updateNav(): void {
		const L = this.o.labels;
		const depth = this.path.length;
		this.crumbList.replaceChildren();
		const steps = [{ name: L.world }, ...this.path];
		steps.forEach((step, i) => {
			const item = el('li');
			if (i === steps.length - 1) {
				const here = el('span', '', step.name);
				here.setAttribute('aria-current', 'location');
				item.append(here);
			} else {
				const button = el('button', '', step.name);
				button.type = 'button';
				button.addEventListener('click', () => void this.climb(i));
				item.append(button);
			}
			this.crumbList.append(item);
		});
		this.backBtn.hidden = depth === 0;
		// At the postal-code level the path always holds a country.
		const pin = !this.leaf && depth === ORDERS - 1 && PIN_COUNTRIES.includes((this.path[1] as AtlasPlace).key);
		const legend = pin ? L.legendPin : (L.legend[this.leaf ? ORDERS : depth] as string);
		const text = fill(L.legendRange, { legend, range: this.range.label });
		this.legendMain.textContent = text;
		this.live.textContent = fill(L.announce, { place: (steps.at(-1) as { name: string }).name, legend: text });
		this.measureReserved();
	}

	/** Where [lon, lat] is on the widget, in pixels from its top-left corner; null when out of sight. */
	private project(point: Point): Point | null {
		return geoDistance(point, [this.view.lon, this.view.lat]) > Math.PI / 2
			? null
			: (this.projection(point) as Point);
	}

	destroy(): void {
		cancelAnimationFrame(this.flyFrame);
		cancelAnimationFrame(this.frame);
		cancelAnimationFrame(this.tintFrame);
		clearTimeout(this.hoverTimer);
		clearTimeout(this.hintTimer);
		this.resizeObserver?.disconnect();
		for (const cleanup of this.cleanups) cleanup();
		this.panel.destroy();
		this.el.replaceChildren();
		this.el.classList.remove('ins-globe-atlas');
		delete this.el.dataset['ready'];
	}
}
