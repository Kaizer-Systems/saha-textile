import { gzipSync } from 'node:zlib';

import { runReleaseSteps, type PostalPlace, type ReleaseStepEvent } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import {
	gunzipLines,
	manifestVersion,
	postalPlacesReleaseStep,
	postalPlacesStep,
	type PostalPlacesReleaseDeps,
} from '../src/insights/postal-places-release';

const made = vi.hoisted(() => ({ storage: [] as unknown[] }));

vi.mock('@saha-textile/adapters-db-mongo', () => ({
	MongoPostalPlaceRepository: class {
		replaceCountry = async () => 0;
		count = async () => 0;
	},
	loadedPostalPlacesVersion: async () => null,
	recordPostalPlacesLoaded: async () => undefined,
}));
vi.mock('@saha-textile/adapters-storage-spaces', () => ({
	SpacesStorageAdapter: class {
		constructor(config: unknown) {
			made.storage.push(config);
		}
		download = async () => new TextEncoder().encode(JSON.stringify({ version: 'abcdef0123456789' }));
	},
}));

const VERSION = '4c180b02f67262d4';
const line = (value: object) => JSON.stringify(value);
const FILE = [
	line({ k: 'c', c: 'IN', t: 'Kolkata', s: 'WB', x: 88.36, y: 22.57, p: 4_500_000 }),
	line({ k: 'p', c: 'IN', z: '700026', s: 'WB', t: 'Kolkata', x: 88.34, y: 22.52, cx: 88.36, cy: 22.57 }),
	line({ k: 'p', c: 'GB', z: 'SW1A 1AA', s: 'London', t: 'London', x: -0.14, y: 51.5 }),
	'{broken',
].join('\n');

async function* chunks(...parts: Uint8Array[]): AsyncGenerator<Uint8Array> {
	yield* parts;
}

async function all(lines: AsyncIterable<string>): Promise<string[]> {
	const seen: string[] = [];
	for await (const text of lines) seen.push(text);
	return seen;
}

/** A bucket holding one manifest and one postal-places file, and a database that remembers one version. */
function world(change: { manifest?: unknown; loaded?: string | null; count?: number } = {}) {
	const stored: Array<[string, PostalPlace[]]> = [];
	const state = { loaded: change.loaded ?? null, count: change.count ?? 0 };
	const gz = gzipSync(FILE);
	const storage = {
		download: vi.fn(async (key: string) => {
			expect(key).toBe('maps/order-atlas/manifest.json');
			return new TextEncoder().encode(
				typeof change.manifest === 'string'
					? change.manifest
					: JSON.stringify(change.manifest ?? { version: VERSION }),
			);
		}),
		readStream: vi.fn((key: string) => {
			expect(key).toBe(`maps/order-atlas/${VERSION}/postal-places.ndjson.gz`);
			return chunks(gz.subarray(0, 10), gz.subarray(10));
		}),
	};
	const deps: PostalPlacesReleaseDeps = {
		storage,
		places: {
			replaceCountry: vi.fn(async (country: string, places: readonly PostalPlace[]) => {
				stored.push([country, [...places]]);
				state.count += places.length;
				return places.length;
			}),
			count: vi.fn(async () => state.count),
		},
		loadedVersion: vi.fn(async () => state.loaded),
		recordLoaded: vi.fn(async (version: string) => {
			state.loaded = version;
		}),
		now: () => new Date(Date.UTC(2026, 11, 2)),
	};
	return { deps, storage, stored, state };
}

describe('gunzipLines', () => {
	it('gives each line as the bytes arrive, a line cut between chunks and a last line without a newline', async () => {
		const gz = gzipSync('first\nসেকেন্ড\n\nlast');
		const parts = Array.from({ length: gz.length }, (_, at) => gz.subarray(at, at + 1));
		expect(await all(gunzipLines(chunks(...parts)))).toEqual(['first', 'সেকেন্ড', '', 'last']);
		expect(await all(gunzipLines(chunks(gzipSync('only\n'))))).toEqual(['only']);
		expect(await all(gunzipLines(chunks(gzipSync(''))))).toEqual([]);
	});

	it('ends with the read failure', async () => {
		async function* broken(): AsyncGenerator<Uint8Array> {
			yield gzipSync('a\n').subarray(0, 5);
			throw new Error('connection reset');
		}
		await expect(all(gunzipLines(broken()))).rejects.toThrow('connection reset');
		await expect(all(gunzipLines(chunks(new TextEncoder().encode('not gzip'))))).rejects.toThrow();
	});
});

describe('manifestVersion', () => {
	it('takes a hex version and nothing else', () => {
		expect(manifestVersion(JSON.stringify({ version: VERSION }))).toBe(VERSION);
		for (const text of [
			'{broken',
			'null',
			'{}',
			JSON.stringify({ version: 7 }),
			JSON.stringify({ version: '../secrets' }),
			JSON.stringify({ version: 'abc' }),
		])
			expect(manifestVersion(text)).toBeNull();
	});
});

describe('the postal-places release step', () => {
	it('loads a version the database has not seen, records it, and proves it, through the runner', async () => {
		const { deps, stored, state } = world();
		const events: ReleaseStepEvent[] = [];
		const result = await runReleaseSteps([postalPlacesStep(deps)], (event) => events.push(event));
		expect(result).toEqual({ ran: ['postal-places'], skipped: [] });
		expect(stored.map(([country, places]) => [country, places.length])).toEqual([
			['IN', 2],
			['GB', 1],
		]);
		expect(deps.recordLoaded).toHaveBeenCalledWith(VERSION, 3, new Date(Date.UTC(2026, 11, 2)));
		expect(state.loaded).toBe(VERSION);
		expect(events.map((event) => `${event.phase}:${event.detail}`)).toEqual([
			'start:Postal places',
			`run:map version ${VERSION} has not been loaded`,
			`check:Loaded 3 places in 2 countries from map version ${VERSION} (1 lines skipped)`,
			`done:map version ${VERSION} is loaded (3 places)`,
		]);
		expect(events[0]).toMatchObject({ step: 'postal-places', cadence: 'when-changed' });
	});

	it('names the version it replaces, and skips a version already loaded', async () => {
		const newer = world({ loaded: 'aaaaaaaaaaaaaaaa', count: 9 });
		await expect(postalPlacesStep(newer.deps).needed()).resolves.toEqual({
			needed: true,
			reason: `map version ${VERSION} is new (loaded: aaaaaaaaaaaaaaaa)`,
		});

		const same = world({ loaded: VERSION, count: 9 });
		const step = postalPlacesStep(same.deps);
		await expect(step.needed()).resolves.toEqual({
			needed: false,
			reason: `map version ${VERSION} is already loaded`,
		});
		await expect(step.check()).resolves.toEqual({
			ok: true,
			detail: `map version ${VERSION} is loaded (9 places)`,
		});
		expect(same.storage.readStream).not.toHaveBeenCalled();
	});

	it('loads again when the marker is there but the places are not', async () => {
		const { deps } = world({ loaded: VERSION, count: 0 });
		await expect(postalPlacesStep(deps).needed()).resolves.toEqual({
			needed: true,
			reason: `map version ${VERSION} is recorded, but the postal places are empty`,
		});
	});

	it('goes ahead without Spaces or without map files, and says why', async () => {
		const none = world();
		const bare = postalPlacesStep({ ...none.deps, storage: null });
		await expect(bare.needed()).resolves.toEqual({
			needed: false,
			reason: 'Spaces is not set up here, so there are no map files',
		});
		await expect(bare.check()).resolves.toEqual({ ok: true, detail: 'nothing to load' });

		for (const [failure, said] of [
			[new Error('Failed to download object "maps/order-atlas/manifest.json"'), 'Failed to download object'],
			['timed out', 'timed out'],
		] as const) {
			const { deps } = world();
			deps.storage = {
				download: async () => Promise.reject(failure),
				readStream: () => chunks(),
			};
			const step = postalPlacesStep(deps);
			const need = await step.needed();
			expect(need.needed).toBe(false);
			expect(need.reason).toContain(said);
			expect(need.reason).toContain('upload them with scripts/geo/upload-order-atlas.mjs');
			await expect(step.check()).resolves.toEqual({ ok: true, detail: 'nothing to load' });
		}
	});

	it('stops on a manifest with no usable version, a load that is not recorded, or empty places', async () => {
		await expect(postalPlacesStep(world({ manifest: '{"version":"../x"}' }).deps).needed()).rejects.toThrow(
			'maps/order-atlas/manifest.json names no map version',
		);

		const unrecorded = world();
		unrecorded.deps.recordLoaded = vi.fn(async () => undefined);
		const step = postalPlacesStep(unrecorded.deps);
		await step.needed();
		await step.run();
		await expect(step.check()).resolves.toEqual({
			ok: false,
			detail: `map version ${VERSION} was not recorded as loaded`,
		});

		const emptied = world({ loaded: VERSION, count: 0 });
		const after = postalPlacesStep(emptied.deps);
		await after.needed();
		await expect(after.check()).resolves.toEqual({ ok: false, detail: 'the postal places are empty' });
	});

	it('refuses to load before it has read the version, and stamps the load with the time by default', async () => {
		const { deps } = world();
		await expect(postalPlacesStep(deps).run()).rejects.toThrow(
			'asked to load postal places before reading the map version',
		);
		const step = postalPlacesStep({ ...deps, now: undefined });
		await step.needed();
		await step.run();
		expect(vi.mocked(deps.recordLoaded).mock.calls[0]?.[2]).toBeInstanceOf(Date);
	});
});

describe('postalPlacesReleaseStep', () => {
	const spaces = {
		key: 'k',
		secret: 's',
		bucket: 'b',
		region: 'sgp1',
		endpoint: 'https://sgp1.example.test',
		cdnUrl: 'https://cdn.example.test',
		configured: true,
	};

	it("reads the API's own bucket and database", async () => {
		made.storage.length = 0;
		const step = postalPlacesReleaseStep(spaces);
		expect(made.storage).toEqual([
			{
				key: 'k',
				secret: 's',
				bucket: 'b',
				region: 'sgp1',
				endpoint: 'https://sgp1.example.test',
				cdnUrl: 'https://cdn.example.test',
			},
		]);
		await expect(step.needed()).resolves.toEqual({
			needed: true,
			reason: 'map version abcdef0123456789 has not been loaded',
		});
	});

	it('has no bucket to read when Spaces is not set up', async () => {
		made.storage.length = 0;
		for (const missing of [{ key: undefined }, { secret: undefined }, { bucket: undefined }]) {
			const step = postalPlacesReleaseStep({ ...spaces, ...missing, configured: false });
			await expect(step.needed()).resolves.toMatchObject({ needed: false });
		}
		expect(made.storage).toEqual([]);
	});
});
