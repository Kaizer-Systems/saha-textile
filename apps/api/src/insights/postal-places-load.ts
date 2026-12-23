import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';

import { cityKey, type PostalPlace, type PostalPlaceRepository, postalKey } from '@saha-textile/core-domain';

/**
 * Loads the order globe's postal-places reference (`postal-places.ndjson.gz` from
 * scripts/geo/build-order-atlas.mjs) through `PostalPlaceRepository`, one country at a time. Each line is a
 * postal code `{ k: 'p', c, z, s, t, x, y, a, cx, cy }` or a city `{ k: 'c', c, t, s, x, y, p }`. The file
 * lists each country's places together, so a country is replaced as soon as its last line is read.
 */

interface Line {
	k: string;
	c: string;
	z?: string | null;
	s?: string | null;
	t?: string | null;
	x: number;
	y: number;
	a?: string | null;
	p?: number | null;
	cx?: number | null;
	cy?: number | null;
}

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** One line as a place; null for a line that is not one (blank, broken, or without a usable code or name). */
export function placeFromLine(text: string): PostalPlace | null {
	let line: Line;
	try {
		line = JSON.parse(text) as Line;
	} catch {
		return null;
	}
	const lat = num(line?.y);
	const lon = num(line?.x);
	if (typeof line?.c !== 'string' || lat === null || lon === null) return null;
	const country = line.c.toUpperCase();
	const common = { country, city: line.t ?? null, state: line.s ?? null, lat, lon };
	if (line.k === 'p') {
		const postalCode = postalKey(country, line.z);
		if (!postalCode) return null;
		return {
			...common,
			kind: 'postal',
			postalCode,
			cityKey: cityKey(line.t),
			area: line.a ?? null,
			population: null,
			cityLat: num(line.cy),
			cityLon: num(line.cx),
		};
	}
	const key = cityKey(line.t);
	if (line.k !== 'c' || !key) return null;
	return {
		...common,
		kind: 'city',
		postalCode: null,
		cityKey: key,
		area: null,
		population: num(line.p),
		cityLat: lat,
		cityLon: lon,
	};
}

/** The lines of a gzip file. */
export function gzipLines(path: string): AsyncIterable<string> {
	return createInterface({ input: createReadStream(path).pipe(createGunzip()), crlfDelay: Infinity });
}

export interface PostalPlacesLoad {
	countries: number;
	places: number;
	skipped: number;
}

/**
 * Replaces each country's places with the file's. `only` limits the load to some countries (ISO alpha-2);
 * `say` reports each country as it is stored.
 */
export async function loadPostalPlaces(
	lines: AsyncIterable<string>,
	repo: Pick<PostalPlaceRepository, 'replaceCountry'>,
	{ only = null, say = () => undefined }: { only?: ReadonlySet<string> | null; say?: (text: string) => void } = {},
): Promise<PostalPlacesLoad> {
	const done: PostalPlacesLoad = { countries: 0, places: 0, skipped: 0 };
	let country: string | null = null;
	let batch: PostalPlace[] = [];
	const flush = async () => {
		if (country === null) return;
		const stored = await repo.replaceCountry(country, batch);
		done.countries += 1;
		done.places += stored;
		say(`${country}: ${stored} places`);
	};
	for await (const text of lines) {
		const place = placeFromLine(text);
		if (!place) {
			done.skipped += text.trim() ? 1 : 0;
			continue;
		}
		if (only && !only.has(place.country)) continue;
		if (place.country !== country) {
			await flush();
			country = place.country;
			batch = [];
		}
		batch.push(place);
	}
	await flush();
	return done;
}
