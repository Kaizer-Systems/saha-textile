import {
	MediaAssetModel,
	MongoMediaAssetRepository,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { MediaAsset, type Product } from '@saha-textile/contracts';
import {
	type MediaJob,
	processMainPhoto,
	processMediaAsset,
	SEEDED_MEDIA_PROFILES,
	SEEDED_MEDIA_ROLES,
} from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { CatalogService } from '../src/catalog/catalog.service';
import { LanguageStore } from '../src/languages/language-store';
import { MediaService } from '../src/media/media.service';

/**
 * A picture somebody works on while the image worker makes its sizes, which takes seconds, on the real database: what
 * is saved on either side meanwhile stays. The pictures are the real repository's and the worker's run is the real one;
 * Spaces, the image library and the queue are stand-ins.
 *
 * - Texts, Trash, a folder and a name saved during the run are kept; a new web file name waits until the run is over.
 * - A picture that becomes a product's first photo gets the main photo's sizes, also when the worker is asked for them
 *   while another run has the picture.
 * - Texts, or a second "upload finished", read before the run ended and saved after it leave the sizes it made.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/picture-saves-kept-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_picture_saves_test';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const ID = 'med_saree';
const admin = { type: 'admin', id: 'usr_owner' } as const;
const VERSION = {
	id: 'product_3x4.as_is',
	profileKey: 'product_3x4',
	profileVersion: 1,
	fill: 'as_is',
	state: 'making',
	createdAt: '2026-11-16T10:00:00.000Z',
} as const;

/** A photo whose bytes have arrived and wait for the worker. */
const waiting = (over: Record<string, unknown> = {}): MediaAsset =>
	MediaAsset.parse({
		id: ID,
		kind: 'image',
		purpose: 'product',
		originalStorageKey: `originals/${ID}.jpg`,
		originalFormat: 'image/jpeg',
		originalByteSize: 5,
		width: 3000,
		height: 4000,
		slug: 'red-saree',
		processing: { state: 'queued' },
		status: 'live',
		uploadedBy: admin,
		displayName: 'Red saree.jpg',
		...over,
	});

describe.skipIf(!hasMongoEnv())('a picture saved while its sizes are being made, on the database', () => {
	const repo = new MongoMediaAssetRepository();
	let jobs: MediaJob[];
	const queue = { enqueue: async (job: MediaJob) => void jobs.push(job) };
	const picture = async () => (await repo.findById(ID)) as MediaAsset;

	/** What one run of the image worker has; `meanwhile` happens while it is making the sizes. */
	const worker = (meanwhile: () => Promise<unknown> = async () => undefined) =>
		({
			assets: repo,
			roles: { list: async () => [...SEEDED_MEDIA_ROLES] },
			profiles: { list: async () => [...SEEDED_MEDIA_PROFILES] },
			storage: {
				listKeys: async function* (key: string) {
					yield { key, bytes: 5 };
				},
				download: async () => new Uint8Array(5),
				upload: async () => undefined,
				getUrl: (key: string) => `https://cdn.example.test/${key}`,
			},
			codec: {
				probe: async () => ({ width: 3000, height: 4000, format: 'jpeg', hasAlpha: false }),
				placeholder: async () => {
					await meanwhile();
					return { thumbHash: 'AAAA', dominantColor: '#aa3322' };
				},
				render: async (_bytes: Uint8Array, spec: { width: number; height: number | null }) => ({
					bytes: new Uint8Array(10),
					width: spec.width,
					height: spec.height ?? spec.width,
					sha256: `${spec.width}`.padEnd(8, 'a'),
				}),
			},
			queue,
			now: () => new Date('2026-11-16T10:00:00.000Z'),
		}) as never;
	const run = (meanwhile?: () => Promise<unknown>) =>
		processMediaAsset(worker(meanwhile), { assetId: ID, reprocess: false });
	/** The worker's run for a product's first photo. */
	const mainPhotoRun = () => processMainPhoto(worker(), { assetId: ID });

	/** The media service of one API copy; `afterRead` happens right after it has read the picture for the first time. */
	const service = (afterRead: () => Promise<unknown> = async () => undefined) => {
		const assets = new MongoMediaAssetRepository();
		const read = assets.findById.bind(assets);
		let reads = 0;
		assets.findById = async (id) => {
			const found = await read(id);
			reads += 1;
			if (reads === 1) await afterRead();
			return found;
		};
		return new MediaService(
			assets,
			{ list: async () => [] } as never,
			{ getUrl: (key: string) => `https://cdn.example.test/${key}` } as never,
			queue as never,
			{ append: async () => undefined } as never,
			LanguageStore.fixed(['en', 'bn']),
			{} as never,
			{} as never,
			{ release: async () => undefined } as never,
		);
	};

	/** A product with this picture first is saved. */
	const becomesFirstPhoto = () =>
		(
			Object.assign(Object.create(CatalogService.prototype), { media: repo, mediaJobs: queue }) as {
				promotePrimaryImage(product: Partial<Product>): Promise<void>;
			}
		).promotePrimaryImage({ media: { gallery: [ID], compound: [], altOverrides: {}, versions: {} } });

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await MediaAssetModel.syncIndexes();
	}, 180_000);

	beforeEach(async () => {
		await MediaAssetModel.deleteMany({});
		jobs = [];
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('keeps the texts typed during the run beside what it made', async () => {
		await repo.create(waiting());
		await run(() => service().updateText('usr_owner', ID, { alt: { en: 'A red Banarasi saree' }, asRead: {} }));
		const saved = await picture();
		expect(saved).toMatchObject({
			text: { alt: { en: 'A red Banarasi saree' } },
			processing: { state: 'ready' },
			dominantColor: '#aa3322',
		});
		expect(saved.derivatives.length).toBeGreaterThan(0);
		expect(jobs).toEqual([]);
	});

	it('refuses a new web file name during the run, with nothing saved', async () => {
		await repo.create(waiting());
		const write = { slug: 'banarasi', alt: { en: 'Banarasi' }, asRead: { slug: 'red-saree' } };
		const rename = () => service().updateText('usr_owner', ID, write);
		let answer = '';
		await run(async () => {
			answer = await rename().then(
				() => 'saved',
				(error: { response: { issues: { code: string }[] } }) => String(error.response.issues[0]?.code),
			);
		});
		expect(answer).toBe('rename_waits');
		expect(await picture()).toMatchObject({ slug: 'red-saree', text: { alt: {} }, processing: { state: 'ready' } });
	});

	it('leaves a picture moved, renamed and put in Trash during the run there', async () => {
		await repo.create(waiting());
		await run(async () => {
			await repo.moveTo([ID], 'fld_banarasi');
			await repo.rename(ID, 'Banarasi front.jpg');
			await repo.setTrashed([ID], '2026-11-16T10:00:00.000Z', new Map([[ID, 'fld_banarasi']]));
		});
		expect(await picture()).toMatchObject({
			folderId: 'fld_banarasi',
			displayName: 'Banarasi front.jpg',
			trashedAt: '2026-11-16T10:00:00.000Z',
			processing: { state: 'ready' },
		});
	});

	it.each([
		['with versions', { versions: [VERSION] }],
		['without versions', {}],
	])('makes the main photo’s sizes of a picture %s that became a first photo during the run', async (_kind, over) => {
		const asked = { type: 'reprocess', assetId: ID, reason: 'primary' };
		const files = async () => (await picture()).derivatives.map((file) => file.role);
		await repo.create(waiting(over));
		// The product is saved, and another worker takes its job up at once: the picture is taken, so it is only marked.
		await run(async () => {
			await becomesFirstPhoto();
			expect(jobs).toEqual([asked]);
			expect(await mainPhotoRun()).toMatchObject({ status: 'not_claimed' });
		});
		expect((await picture()).servesAsPrimary).toBe(true);
		expect(await files()).not.toContain('share');
		// The run that had it asks for one more at its end.
		expect(jobs).toEqual([asked, asked]);
		await mainPhotoRun();
		expect(await files()).toContain('share');
	});

	it('leaves the sizes made when texts read before the run ended are saved after it', async () => {
		await repo.create(waiting({ versions: [VERSION] }));
		await service(run).updateText('usr_owner', ID, { alt: { en: 'A red saree' }, asRead: {} });
		const saved = await picture();
		expect(saved).toMatchObject({
			text: { alt: { en: 'A red saree' } },
			processing: { state: 'ready' },
			versions: [{ id: VERSION.id, state: 'ready' }],
		});
		expect(saved.derivatives.length).toBeGreaterThan(0);
	});

	it('takes an upload finished twice at one moment once', async () => {
		await repo.create(waiting({ processing: { state: 'awaiting_upload' } }));
		const late = service(async () => {
			await service().finalize(admin, ID);
			await run();
		});
		expect(await late.finalize(admin, ID)).toMatchObject({ assetId: ID, state: 'ready' });
		expect(jobs).toEqual([{ type: 'process', assetId: ID }]);
		expect((await picture()).derivatives.length).toBeGreaterThan(0);
	});
});
