import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';

import {
	MongoPostalPlaceRepository,
	loadedPostalPlacesVersion,
	recordPostalPlacesLoaded,
} from '@saha-textile/adapters-db-mongo';
import { SpacesStorageAdapter } from '@saha-textile/adapters-storage-spaces';
import type { PostalPlaceRepository, ReleaseStep, StoragePort } from '@saha-textile/core-domain';

import type { AppConfig } from '../config/app-config';
import { loadPostalPlaces } from './postal-places-load';

/** Where scripts/geo/upload-order-atlas.mjs keeps the order globe's files in each environment's bucket. */
export const ORDER_ATLAS_PREFIX = 'maps/order-atlas';
const MANIFEST = `${ORDER_ATLAS_PREFIX}/manifest.json`;

type MapStorage = Pick<StoragePort, 'download' | 'readStream'>;

export interface PostalPlacesReleaseDeps {
	/** The environment's bucket; null when Spaces is not set up there. */
	storage: MapStorage | null;
	places: Pick<PostalPlaceRepository, 'replaceCountry' | 'count'>;
	loadedVersion(): Promise<string | null>;
	recordLoaded(version: string, places: number, at: Date): Promise<void>;
	now?: () => Date;
}

/** The lines of a gzip file as its bytes arrive; a read failure ends the lines with that error. */
export async function* gunzipLines(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
	const source = Readable.from(chunks);
	const gunzip = createGunzip();
	source.on('error', (error) => gunzip.destroy(error));
	source.pipe(gunzip);
	const decoder = new TextDecoder();
	let rest = '';
	for await (const chunk of gunzip as AsyncIterable<Uint8Array>) {
		const text = rest + decoder.decode(chunk, { stream: true });
		const end = text.lastIndexOf('\n');
		rest = text.slice(end + 1);
		if (end >= 0) yield* text.slice(0, end).split('\n');
	}
	rest += decoder.decode();
	if (rest) yield rest;
}

/** The map version a manifest names: hex, as the map build writes it, so it is safe in a storage key. */
export function manifestVersion(text: string): string | null {
	let version: unknown;
	try {
		version = (JSON.parse(text) as { version?: unknown } | null)?.version;
	} catch {
		return null;
	}
	return typeof version === 'string' && /^[0-9a-f]{8,64}$/.test(version) ? version : null;
}

/**
 * The postal-places row of the release steps (the order globe): loads the `postalPlaces` reference from the
 * map version the environment's bucket names, once per version, before the apps switch. No map files in the
 * bucket (or no bucket) leaves the reference as it is and the release goes ahead; a load that starts and fails
 * stops the release, and the next one tries again.
 */
export function postalPlacesStep(deps: PostalPlacesReleaseDeps): ReleaseStep {
	const now = deps.now ?? (() => new Date());
	let plan: { storage: MapStorage; version: string } | null = null;
	return {
		key: 'postal-places',
		label: 'Postal places',
		cadence: 'when-changed',
		needed: async () => {
			const { storage } = deps;
			if (!storage) return { needed: false, reason: 'Spaces is not set up here, so there are no map files' };
			let text: string;
			try {
				text = new TextDecoder().decode(await storage.download(MANIFEST));
			} catch (error) {
				const said = error instanceof Error ? error.message : String(error);
				return {
					needed: false,
					reason: `no map files in this environment's bucket (${said}); upload them with scripts/geo/upload-order-atlas.mjs`,
				};
			}
			const version = manifestVersion(text);
			if (!version) throw new Error(`${MANIFEST} names no map version`);
			plan = { storage, version };
			const loaded = await deps.loadedVersion();
			if (loaded !== version)
				return {
					needed: true,
					reason: loaded
						? `map version ${version} is new (loaded: ${loaded})`
						: `map version ${version} has not been loaded`,
				};
			// The marker alone is not proof: a reference emptied by hand is loaded again.
			return (await deps.places.count()) > 0
				? { needed: false, reason: `map version ${version} is already loaded` }
				: { needed: true, reason: `map version ${version} is recorded, but the postal places are empty` };
		},
		run: async () => {
			if (!plan) throw new Error('asked to load postal places before reading the map version');
			const { storage, version } = plan;
			const file = `${ORDER_ATLAS_PREFIX}/${version}/postal-places.ndjson.gz`;
			const done = await loadPostalPlaces(gunzipLines(storage.readStream(file)), deps.places);
			await deps.recordLoaded(version, done.places, now());
			return `Loaded ${done.places} places in ${done.countries} countries from map version ${version} (${done.skipped} lines skipped)`;
		},
		check: async () => {
			if (!plan) return { ok: true, detail: 'nothing to load' };
			const { version } = plan;
			if ((await deps.loadedVersion()) !== version)
				return { ok: false, detail: `map version ${version} was not recorded as loaded` };
			const held = await deps.places.count();
			return held > 0
				? { ok: true, detail: `map version ${version} is loaded (${held} places)` }
				: { ok: false, detail: 'the postal places are empty' };
		},
	};
}

/** The step wired to the API's own settings: its Spaces bucket and database. */
export function postalPlacesReleaseStep(spaces: AppConfig['spaces']): ReleaseStep {
	const { key, secret, bucket, region, endpoint, cdnUrl } = spaces;
	return postalPlacesStep({
		storage:
			key && secret && bucket
				? new SpacesStorageAdapter({ key, secret, bucket, region, endpoint, cdnUrl })
				: null,
		places: new MongoPostalPlaceRepository(),
		loadedVersion: loadedPostalPlacesVersion,
		recordLoaded: recordPostalPlacesLoaded,
	});
}
