#!/usr/bin/env node
/**
 * Builds the order globe's map files and the postal-places reference (Insights › the order globe; owner,
 * 2 Dec 2026: "download and keep files in our spaces and read from there if you're compressed").
 *
 * Sources, all free (the only downloads this script makes):
 * - Natural Earth 1:10m countries in India's point of view, and 1:10m States and provinces (public domain),
 *   from the natural-earth-vector repository at NE_TAG, each checked against its pinned SHA-256.
 * - GeoNames cities15000 and the postal-code positions of every country GeoNames publishes (CC BY 4.0; the
 *   globe shows the credit line).
 * - India Post's all-India PIN directory on data.gov.in (Government Open Data Licence), read through its API
 *   with DATA_GOV_IN_API_KEY: each PIN's position is the middle of its post offices' recorded positions.
 *   Without the key, or for a PIN with no recorded position, GeoNames gives the position.
 *
 * India is drawn to its official outline: its 36 States and Union Territories come from Natural Earth's
 * States, and what of the India-view outline they leave uncovered is added to them (the part west of the line
 * of control to Jammu and Kashmir; Gilgit-Baltistan and Aksai Chin to Ladakh). China's and Pakistan's
 * provinces are trimmed to that outline. Countries with more than 60 divisions use their larger regions
 * (the UK's, France's) so the State level stays readable.
 *
 * Output in `.geo-atlas/out/` (ORDER_ATLAS_DIR overrides `.geo-atlas`; not committed):
 * - `continents.topo.json`, `countries.topo.json`, `admin1/<ADM0_A3>.topo.json` (TopoJSON; each shape
 *   carries `lx`/`ly`, a point well inside it, where the globe puts its number);
 * - `postal-places.ndjson.gz`, one place per line, for `pnpm --filter @saha-textile/api postal-places:load`:
 *   `{ k: 'p', c, z, s, t, x, y, a, cx, cy }` for a postal code (country, code, map State code, city, position,
 *   area name, the city's position) and `{ k: 'c', c, t, s, x, y, p }` for a city (population `p`);
 * - `manifest.json`: the version (a hash of every file) and each file's SHA-256 and size.
 * `scripts/geo/upload-order-atlas.mjs` stores them, compressed, in Spaces. Run it again once a year.
 *
 *   node scripts/geo/build-order-atlas.mjs            downloads kept in .geo-atlas/src are reused
 *   node scripts/geo/build-order-atlas.mjs --fresh    downloads everything again
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { createGzip } from 'node:zlib';

const ROOT = resolve(import.meta.dirname, '..', '..');
export const WORK = process.env.ORDER_ATLAS_DIR ? resolve(process.env.ORDER_ATLAS_DIR) : join(ROOT, '.geo-atlas');

export const NE_TAG = 'v5.1.2';
const NE_BASE = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/${NE_TAG}/geojson`;
export const NATURAL_EARTH = {
	countries: {
		url: `${NE_BASE}/ne_10m_admin_0_countries_ind.geojson`,
		sha256: '3e67a5a6ddeff3247ca8400cd2514fd4a5ac6e5432823b25d610a7028597d45f',
	},
	admin1: {
		url: `${NE_BASE}/ne_10m_admin_1_states_provinces.geojson`,
		sha256: '22d0e3ad85eb3e27f17cabf8ba2d50e554fbc27a87796ff891d958185da62fb5',
	},
};
export const GEONAMES_CITIES_URL = 'https://download.geonames.org/export/dump/cities15000.zip';
export const GEONAMES_POSTAL_URL = 'https://download.geonames.org/export/zip/allCountries.zip';
/** data.gov.in resource: "All India Pincode Directory" (India Post), the one scripts/geo/build.mjs reads. */
export const PIN_API_URL = 'https://api.data.gov.in/resource/5c2f62fe-5afa-4119-a499-fec9d604d5bd';

/** Places Natural Earth files under "Seven seas"; they belong to a continent for counting orders. */
export const SEAS = { MV: 'Asia', IO: 'Asia', MU: 'Africa', SC: 'Africa', SH: 'Africa' };
/** Natural Earth spellings that differ from the names people use. */
export const NAME_FIX = { Dubay: 'Dubai' };
/** A postal code joins the nearest city within this many degrees (about 65 km). */
export const CITY_REACH = 0.6;

const require = createRequire(import.meta.url);
const MAPSHAPER = require.resolve('mapshaper/bin/mapshaper');
const LABEL = 'lx=+this.innerX.toFixed(3), ly=+this.innerY.toFixed(3)';

/** The continent a Natural Earth country belongs to for counting orders ('' when none). */
export function continentOf(iso2, naturalEarthContinent) {
	const continent = SEAS[iso2] ?? naturalEarthContinent ?? '';
	return continent === 'Seven seas (open ocean)' ? '' : continent;
}

/** Natural Earth writes -99 where a country has no ISO code. */
export const isoOf = (value) => (value === '-99' || value === -99 || !value ? '' : String(value));

/** India Post writes "NA" and odd values where it has no position; only points inside India's box count. */
export function indiaPoint(latitude, longitude) {
	const lat = Number.parseFloat(String(latitude ?? '').trim());
	const lon = Number.parseFloat(String(longitude ?? '').trim());
	if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
	if (lat < 6 || lat > 37.6 || lon < 68 || lon > 97.5) return null;
	return [lon, lat];
}

const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** The middle of a PIN's post offices (median, so one office typed in the wrong place does not move it). */
export function middleOf(points) {
	return points.length ? [median(points.map((p) => p[0])), median(points.map((p) => p[1]))] : null;
}

/** "Ballygunge S.O" → "Ballygunge": the post office's place, without its kind. */
export const officePlace = (name) =>
	String(name ?? '')
		.replace(/\s+(?:[BSHG]\.?\s?P?\.?O\.?|S\.?O|B\.?O|H\.?O)\.?$/i, '')
		.trim();

const round = (value) => Math.round(value * 10_000) / 10_000;

/** A grid of points by whole-degree cell, to find the nearest one quickly. */
export class PointGrid {
	constructor(cell = 0.5) {
		this.cell = cell;
		this.cells = new Map();
	}

	key(x, y) {
		return `${Math.floor(x / this.cell)}:${Math.floor(y / this.cell)}`;
	}

	add(point) {
		const key = this.key(point.x, point.y);
		const list = this.cells.get(key) ?? [];
		list.push(point);
		this.cells.set(key, list);
	}

	/** The nearest point within `reach` degrees for which `accept` is true (east-west distance shrinks with latitude). */
	nearest(x, y, reach, accept = () => true) {
		const span = Math.ceil(reach / this.cell);
		const cx = Math.floor(x / this.cell);
		const cy = Math.floor(y / this.cell);
		const shrink = Math.cos((y * Math.PI) / 180);
		let best = null;
		let bestDistance = reach;
		for (let i = cx - span; i <= cx + span; i += 1)
			for (let j = cy - span; j <= cy + span; j += 1)
				for (const point of this.cells.get(`${i}:${j}`) ?? []) {
					if (!accept(point)) continue;
					const distance = Math.hypot((point.x - x) * shrink, point.y - y);
					if (distance <= bestDistance) {
						best = point;
						bestDistance = distance;
					}
				}
		return best;
	}
}

/** The manifest of a set of built files: a version that changes whenever any file does. */
export function manifestOf(files, sources, counts) {
	const sorted = Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b)));
	return {
		schema: 1,
		version: createHash('sha256').update(JSON.stringify(sorted)).digest('hex').slice(0, 16),
		builtAt: new Date().toISOString(),
		counts,
		sources,
		files: sorted,
	};
}

/* ------------------------------------------------------------------ running the build ---- */

function mapshaper(...args) {
	const run = spawnSync(process.execPath, ['--max-old-space-size=6144', MAPSHAPER, '-quiet', ...args], {
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
	});
	if (run.status !== 0) throw new Error(`mapshaper ${args.slice(0, 4).join(' ')}: ${run.stderr.slice(-800)}`);
	return run.stdout;
}

const sha256File = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

async function download(url, path, { sha256 = null, fresh = false } = {}) {
	if (existsSync(path) && !fresh && (!sha256 || sha256File(path) === sha256)) return { reused: true };
	const response = await fetch(url, { signal: AbortSignal.timeout(15 * 60_000) });
	if (!response.ok || !response.body) throw new Error(`${url} answered HTTP ${response.status}`);
	await pipeline(Readable.fromWeb(response.body), createWriteStream(path));
	if (sha256 && sha256File(path) !== sha256) throw new Error(`${url} is not the pinned file (SHA-256 differs)`);
	return { reused: false, lastModified: response.headers.get('last-modified') };
}

function unzip(zip, dir) {
	const run = spawnSync('unzip', ['-o', '-q', zip, '-d', dir], { encoding: 'utf8' });
	if (run.status !== 0) throw new Error(`unzip ${zip}: ${run.stderr}`);
}

async function* lines(path) {
	const reader = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
	for await (const line of reader) if (line) yield line;
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** data.gov.in refuses bursts: one page at a time, spaced, with a few retries. The key is never printed. */
async function pinPage(url, key) {
	for (let attempt = 0; ; attempt += 1) {
		await pause(1_200);
		const response = await fetch(url, { signal: AbortSignal.timeout(90_000) }).catch((error) => ({
			ok: false,
			status: error.name,
		}));
		if (response.ok) return response.json();
		if (attempt >= 4) throw new Error(`${PIN_API_URL} answered ${response.status}`.split(key).join('<key>'));
		await pause(15_000 * (attempt + 1));
	}
}

/** India Post's PIN directory: PIN → its offices' middle position, its first office's place, its district. */
async function indiaPostPins(path, fresh) {
	if (existsSync(path) && !fresh) return JSON.parse(readFileSync(path, 'utf8'));
	const key = process.env.DATA_GOV_IN_API_KEY?.trim();
	if (!key) return null;
	const offices = new Map();
	let read = 0;
	for (let offset = 0; ; offset += 1000) {
		const page = await pinPage(
			`${PIN_API_URL}?api-key=${encodeURIComponent(key)}&format=json&limit=1000&offset=${offset}`,
			key,
		);
		const records = Array.isArray(page.records) ? page.records : [];
		for (const record of records) {
			const pin = String(record.pincode ?? '').trim();
			if (!/^\d{6}$/.test(pin)) continue;
			const entry = offices.get(pin) ?? { points: [], place: '', district: '', delivery: false };
			const point = indiaPoint(record.latitude, record.longitude);
			if (point) entry.points.push(point);
			const delivers = /^delivery$/i.test(String(record.delivery ?? ''));
			if (!entry.place || (delivers && !entry.delivery)) {
				entry.place = officePlace(record.officename);
				entry.delivery = delivers;
			}
			entry.district ||= String(record.district ?? '').trim();
			offices.set(pin, entry);
		}
		read += records.length;
		if (offset % 20_000 === 0) console.log(`India Post: ${read} of ${page.total ?? '?'} offices read`);
		if (records.length < 1000) break;
	}
	const pins = {};
	for (const [pin, entry] of [...offices].sort(([a], [b]) => a.localeCompare(b)))
		pins[pin] = { at: middleOf(entry.points), place: entry.place, district: entry.district };
	writeFileSync(path, JSON.stringify({ offices: read, pins }));
	return { offices: read, pins };
}

async function main() {
	const fresh = process.argv.includes('--fresh');
	const SRC = join(WORK, 'src');
	const TMP = join(WORK, 'tmp');
	const OUT = join(WORK, 'out');
	for (const dir of [SRC, TMP]) mkdirSync(dir, { recursive: true });
	rmSync(OUT, { recursive: true, force: true });
	mkdirSync(join(OUT, 'admin1'), { recursive: true });

	console.log('Downloading (files already in .geo-atlas/src are reused)…');
	const countriesPath = join(SRC, 'ne_10m_admin_0_countries_ind.geojson');
	const admin1Path = join(SRC, 'ne_10m_admin_1_states_provinces.geojson');
	await download(NATURAL_EARTH.countries.url, countriesPath, { sha256: NATURAL_EARTH.countries.sha256, fresh });
	await download(NATURAL_EARTH.admin1.url, admin1Path, { sha256: NATURAL_EARTH.admin1.sha256, fresh });
	const citiesZip = join(SRC, 'cities15000.zip');
	const postalZip = join(SRC, 'allCountries.zip');
	const citiesInfo = await download(GEONAMES_CITIES_URL, citiesZip, { fresh });
	const postalInfo = await download(GEONAMES_POSTAL_URL, postalZip, { fresh });
	unzip(citiesZip, join(TMP, 'cities'));
	unzip(postalZip, join(TMP, 'postal'));
	const india = await indiaPostPins(join(SRC, 'india-post-pins.json'), fresh);
	console.log(
		india
			? `India Post: ${Object.keys(india.pins).length} PINs`
			: "India Post skipped: DATA_GOV_IN_API_KEY is not set (GeoNames gives India's PIN positions)",
	);

	// Countries: id (ADM0_A3), iso2, name, continent.
	const countrySource = JSON.parse(readFileSync(countriesPath, 'utf8'));
	const iso2ToA3 = new Map();
	const sizeOf = new Map();
	const features = countrySource.features.map((feature) => {
		const p = feature.properties;
		const iso2 = isoOf(p.ISO_A2_EH);
		return {
			type: 'Feature',
			geometry: feature.geometry,
			properties: { id: p.ADM0_A3, iso2, name: p.NAME, continent: continentOf(iso2, p.CONTINENT) },
		};
	});
	for (const feature of features) {
		const { iso2, id } = feature.properties;
		const size = JSON.stringify(feature.geometry).length;
		if (iso2 && size > (sizeOf.get(iso2) ?? -1)) {
			iso2ToA3.set(iso2, id);
			sizeOf.set(iso2, size);
		}
	}
	const countriesFull = join(TMP, 'countries-full.json');
	writeFileSync(countriesFull, JSON.stringify({ type: 'FeatureCollection', features }));
	mapshaper(
		'-i',
		countriesFull,
		'-simplify',
		'visvalingam',
		'weighted',
		'4%',
		'keep-shapes',
		'-each',
		LABEL,
		'-o',
		'format=topojson',
		'quantization=100000',
		join(OUT, 'countries.topo.json'),
	);
	mapshaper(
		'-i',
		countriesFull,
		'-filter',
		'!!continent && continent != "Antarctica"',
		'-simplify',
		'visvalingam',
		'weighted',
		'3%',
		'keep-shapes',
		'-dissolve',
		'continent',
		'-o',
		'format=topojson',
		'quantization=100000',
		join(OUT, 'continents.topo.json'),
	);

	// India's States completed to the official outline.
	const outline = join(TMP, 'india-outline.json');
	mapshaper('-i', countriesFull, '-filter', 'id == "IND"', '-o', outline);
	const neStates = join(TMP, 'india-ne-states.json');
	mapshaper('-i', admin1Path, '-filter', 'adm0_a3 == "IND"', '-filter-fields', 'iso_3166_2,name', '-o', neStates);
	const leftover = join(TMP, 'india-leftover.json');
	mapshaper('-i', outline, '-erase', neStates, '-explode', '-filter', 'this.area > 1e9', '-o', leftover);
	const ajk = join(TMP, 'ajk.json');
	mapshaper('-i', admin1Path, '-filter', 'iso_3166_2 == "PK-JK"', '-o', ajk);
	const jkExtra = join(TMP, 'jk-extra.json');
	const laExtra = join(TMP, 'la-extra.json');
	mapshaper(
		'-i',
		leftover,
		'-clip',
		ajk,
		'-each',
		'iso_3166_2 = "IN-JK"',
		'-filter-fields',
		'iso_3166_2',
		'-o',
		jkExtra,
	);
	mapshaper(
		'-i',
		leftover,
		'-erase',
		ajk,
		'-each',
		'iso_3166_2 = "IN-LA"',
		'-filter-fields',
		'iso_3166_2',
		'-o',
		laExtra,
	);
	const area = (path) =>
		Number(
			mapshaper('-i', path, '-dissolve', '-each', 'km=Math.round(this.area/1e6)', '-o', 'format=csv', '-')
				.trim()
				.split('\n')
				.pop(),
		);
	const indiaAdded = { jammuKashmirKm2: area(jkExtra), ladakhKm2: area(laExtra) };
	console.log(
		`India: added ${indiaAdded.jammuKashmirKm2} km² to Jammu and Kashmir, ${indiaAdded.ladakhKm2} km² to Ladakh`,
	);
	const indiaStates = join(TMP, 'india-states.json');
	mapshaper(
		'-i',
		neStates,
		jkExtra,
		laExtra,
		'combine-files',
		'-merge-layers',
		'force',
		'-dissolve',
		'iso_3166_2',
		'copy-fields=name',
		'-o',
		indiaStates,
	);

	// Every country's States: Natural Earth's, India's replaced, China's and Pakistan's trimmed to India's outline.
	const admin1 = JSON.parse(readFileSync(admin1Path, 'utf8'));
	const byCountry = new Map();
	const add = (a3, feature) => byCountry.set(a3, [...(byCountry.get(a3) ?? []), feature]);
	for (const feature of admin1.features) {
		const p = feature.properties;
		if (p.adm0_a3 === 'IND') continue;
		add(p.adm0_a3, {
			type: 'Feature',
			geometry: feature.geometry,
			properties: {
				code: p.iso_3166_2 || p.code_hasc || p.name,
				name: NAME_FIX[p.name] ?? (p.name || p.woe_name || ''),
				region: p.region || '',
				geonunit: p.geonunit || '',
			},
		});
	}
	for (const feature of JSON.parse(readFileSync(indiaStates, 'utf8')).features)
		add('IND', {
			type: 'Feature',
			geometry: feature.geometry,
			properties: {
				code: feature.properties.iso_3166_2,
				name: feature.properties.name,
				region: '',
				geonunit: '',
			},
		});
	const extentOf = (list) => {
		let x0 = Infinity,
			y0 = Infinity,
			x1 = -Infinity,
			y1 = -Infinity;
		const walk = (c) => {
			if (typeof c[0] === 'number') {
				x0 = Math.min(x0, c[0]);
				x1 = Math.max(x1, c[0]);
				y0 = Math.min(y0, c[1]);
				y1 = Math.max(y1, c[1]);
				return;
			}
			for (const inner of c) walk(inner);
		};
		for (const feature of list) if (feature.geometry) walk(feature.geometry.coordinates);
		return Math.max(x1 - x0, y1 - y0);
	};
	const fullShapes = new Map();
	for (const [a3, list] of [...byCountry].sort(([a], [b]) => a.localeCompare(b))) {
		const path = join(TMP, `a1-${a3}.json`);
		writeFileSync(path, JSON.stringify({ type: 'FeatureCollection', features: list }));
		const args = ['-i', path];
		if (a3 === 'CHN' || a3 === 'PAK') args.push('-erase', outline);
		// More than 60 divisions: the larger regions people know (the UK's, France's).
		let group = '';
		if (list.length > 60)
			for (const key of ['region', 'geonunit']) {
				const values = new Set(list.map((f) => f.properties[key]).filter(Boolean));
				if (values.size >= 4 && values.size <= 40 && list.every((f) => f.properties[key])) {
					group = key;
					break;
				}
			}
		if (group) args.push('-dissolve', group, 'copy-fields=code', '-each', `name=${group}, code=${group}`);
		// The tolerance grows with the country, so each country drawn full width keeps its detail.
		const interval = Math.max(60, Math.min(4000, Math.trunc((extentOf(list) * 111_000) / 1600)));
		const full = join(TMP, `a1-${a3}-full.json`);
		args.push(
			'-filter-fields',
			'code,name',
			'-o',
			full,
			'-simplify',
			'dp',
			`interval=${interval}`,
			'keep-shapes',
			'-each',
			LABEL,
			'-filter-fields',
			'code,name,lx,ly',
			'-o',
			'format=topojson',
			'quantization=100000',
			join(OUT, 'admin1', `${a3}.topo.json`),
		);
		mapshaper(...args);
		fullShapes.set(a3, full);
	}

	// Cities (GeoNames cities15000) and postal codes, each matched to the State on our map it lies in.
	const cityRows = new Map();
	for await (const line of lines(join(TMP, 'cities', 'cities15000.txt'))) {
		const c = line.split('\t');
		const list = cityRows.get(c[8]) ?? [];
		list.push({ t: c[2] || c[1], y: round(Number(c[4])), x: round(Number(c[5])), p: Number(c[14] || 0) });
		cityRows.set(c[8], list);
	}
	const postalRows = new Map();
	for await (const line of lines(join(TMP, 'postal', 'allCountries.txt'))) {
		const c = line.split('\t');
		if (c.length < 11 || !c[9] || !c[10]) continue;
		const byCode = postalRows.get(c[0]) ?? new Map();
		const entry = byCode.get(c[1]) ?? { n: 0, y: 0, x: 0, a: c[2] };
		entry.n += 1;
		entry.y += Number(c[9]);
		entry.x += Number(c[10]);
		byCode.set(c[1], entry);
		postalRows.set(c[0], byCode);
	}
	const join_ = (a3, points, tag) => {
		if (!points.length) return new Map();
		const src = join(TMP, `pts-${tag}-${a3}.json`);
		const dst = join(TMP, `pts-${tag}-${a3}-joined.json`);
		writeFileSync(
			src,
			JSON.stringify({
				type: 'FeatureCollection',
				features: points.map((point) => ({
					type: 'Feature',
					geometry: { type: 'Point', coordinates: [point.x, point.y] },
					properties: { i: point.i },
				})),
			}),
		);
		mapshaper('-i', src, '-join', fullShapes.get(a3), 'fields=code', '-o', dst);
		const codes = new Map();
		for (const feature of JSON.parse(readFileSync(dst, 'utf8')).features)
			if (feature.properties.code) codes.set(feature.properties.i, feature.properties.code);
		return codes;
	};
	const out = createGzip({ level: 9 });
	const placesPath = join(OUT, 'postal-places.ndjson.gz');
	const written = pipeline(out, createWriteStream(placesPath));
	const counts = {
		countries: features.length,
		admin1Countries: byCountry.size,
		cities: 0,
		postalCodes: 0,
		indiaPostPins: 0,
		unplaced: 0,
	};
	const codes = new Set([...cityRows.keys(), ...postalRows.keys(), ...(india ? ['IN'] : [])]);
	for (const iso2 of [...codes].sort()) {
		const a3 = iso2ToA3.get(iso2);
		if (!a3 || !fullShapes.has(a3)) continue;
		const cities = (cityRows.get(iso2) ?? []).map((city, i) => ({ ...city, i }));
		const postal = [...(postalRows.get(iso2) ?? new Map())].map(([z, e], i) => ({
			z,
			a: e.a,
			x: round(e.x / e.n),
			y: round(e.y / e.n),
			i,
		}));
		if (iso2 === 'IN' && india) {
			const byPin = new Map(postal.map((p) => [p.z, p]));
			for (const [pin, row] of Object.entries(india.pins)) {
				const known = byPin.get(pin);
				if (row.at) {
					counts.indiaPostPins += 1;
					if (known)
						Object.assign(known, { x: round(row.at[0]), y: round(row.at[1]), a: row.place || known.a });
					else {
						const point = {
							z: pin,
							a: row.place,
							x: round(row.at[0]),
							y: round(row.at[1]),
							i: postal.length,
						};
						postal.push(point);
						byPin.set(pin, point);
					}
				} else if (known && row.place) known.a = row.place;
			}
		}
		const cityState = join_(a3, cities, `cities-${iso2}`);
		const postalState = postal.length ? join_(a3, postal, `postal-${iso2}`) : new Map();
		// A place just off the drawn coast takes the State of the nearest placed point.
		const placed = new PointGrid();
		for (const city of cities) if (cityState.has(city.i)) placed.add({ ...city, s: cityState.get(city.i) });
		for (const p of postal) if (postalState.has(p.i)) placed.add({ x: p.x, y: p.y, s: postalState.get(p.i) });
		const stateOf = (point, known) => known.get(point.i) ?? placed.nearest(point.x, point.y, 0.5)?.s ?? null;
		const cityGrid = new PointGrid();
		for (const city of cities) {
			city.s = stateOf(city, cityState);
			cityGrid.add(city);
			out.write(
				`${JSON.stringify({ k: 'c', c: iso2, t: city.t, s: city.s, x: city.x, y: city.y, p: city.p })}\n`,
			);
			counts.cities += 1;
		}
		for (const p of postal) {
			const s = stateOf(p, postalState);
			if (!s) counts.unplaced += 1;
			// Each postal code belongs to its nearest city in the same State.
			const city = cityGrid.nearest(p.x, p.y, CITY_REACH, (c) => c.s === s);
			out.write(
				`${JSON.stringify({ k: 'p', c: iso2, z: p.z, s, t: city?.t ?? null, x: p.x, y: p.y, a: p.a || null, cx: city?.x ?? null, cy: city?.y ?? null })}\n`,
			);
			counts.postalCodes += 1;
		}
	}
	out.end();
	await written;

	const entries = new Map();
	const record = (name, path) => entries.set(name, { sha256: sha256File(path), bytes: statSync(path).size });
	record('continents', join(OUT, 'continents.topo.json'));
	record('countries', join(OUT, 'countries.topo.json'));
	for (const a3 of fullShapes.keys()) record(`admin1/${a3}`, join(OUT, 'admin1', `${a3}.topo.json`));
	record('postal-places', placesPath);
	const manifest = manifestOf(
		entries,
		{
			naturalEarth: {
				tag: NE_TAG,
				countries: NATURAL_EARTH.countries.sha256,
				admin1: NATURAL_EARTH.admin1.sha256,
			},
			geonames: { cities: citiesInfo.lastModified ?? 'kept', postal: postalInfo.lastModified ?? 'kept' },
			indiaPost: india ? { offices: india.offices, pins: Object.keys(india.pins).length } : null,
			indiaAdded,
		},
		counts,
	);
	writeFileSync(join(OUT, 'manifest.json'), `${JSON.stringify(manifest, null, '\t')}\n`);
	const mapBytes = [...entries].filter(([name]) => name !== 'postal-places').reduce((sum, [, e]) => sum + e.bytes, 0);
	console.log(
		`Map files: ${entries.size - 1} (${(mapBytes / 1e6).toFixed(1)} MB before compression); places: ${counts.cities} cities, ${counts.postalCodes} postal codes (${counts.unplaced} outside any State), India Post positions for ${counts.indiaPostPins} PINs`,
	);
	console.log(
		`Version ${manifest.version}; files in ${OUT}. Next: node --env-file=apps/api/.env scripts/geo/upload-order-atlas.mjs`,
	);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().catch((error) => {
		console.error(`order atlas build failed: ${error.message}`);
		process.exitCode = 1;
	});
}
