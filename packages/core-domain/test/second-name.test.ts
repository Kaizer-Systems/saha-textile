import type { EmailPicture, MediaAsset, MediaReplacement, MediaVersion } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	SEEDED_MEDIA_PROFILES,
	SEEDED_MEDIA_ROLES,
	type MediaAssetChange,
	type MediaAssetRepository,
	type MediaJob,
	deleteKeptDue,
	giveNewName,
	isEmailPictureKey,
	processMediaAsset,
	replaceMediaAsset,
	wearsItsName,
} from '../src/index';
import { withChange } from './media-asset-change';

/** A photo gets a second web file name while the worker is at the first, or one of its runs stops half way. */
const AT = '2027-01-02T10:00:00.000Z';
const ID = 'med_1';

const photo = (over: Partial<MediaAsset> = {}): MediaAsset => ({
	id: ID,
	kind: 'image',
	purpose: 'product',
	originalStorageKey: `media/${ID}/original.jpg`,
	originalFormat: 'image/jpeg',
	originalByteSize: 5,
	width: 3000,
	height: 4000,
	slug: 'red',
	derivatives: [],
	dominantColor: null,
	thumbHash: null,
	visibility: 'public',
	processing: { state: 'ready', attempts: 0, error: null, processedAt: AT },
	warnings: [],
	servesAsPrimary: true,
	maxDisplayWidth: null,
	renditions: [],
	hlsPlaylistKey: null,
	durationSeconds: null,
	text: { alt: {}, title: {}, caption: {} },
	status: 'live',
	uploadedBy: null,
	deletedAt: null,
	...over,
});

const version = (state: MediaVersion['state']): MediaVersion => ({
	id: 'product_3x4.as_is',
	profileKey: 'product_3x4',
	profileVersion: 1,
	fill: 'as_is',
	state,
	error: null,
	createdAt: AT,
});

/** One photo, its store and its worker. `stopAt` ends a run at that upload, as a worker that is killed there. */
const shop = (start: MediaAsset) => {
	const held = { row: start as MediaAsset | null, stopAt: 0, stopped: false };
	const stored = new Set<string>();
	const jobs: MediaJob[] = [];
	const listed: EmailPicture[] = [];
	const row = () => held.row as MediaAsset;
	const alive = () => {
		if (held.stopped) throw new Error('the worker was killed');
	};
	const assets = {
		findById: async () => held.row,
		claimForProcessing: async (_id: string, options?: { allowReady?: boolean }) => {
			if (!['queued', 'failed', ...(options?.allowReady ? ['ready'] : [])].includes(row().processing.state))
				return null;
			held.row = { ...row(), processing: { ...row().processing, state: 'processing' } };
			return held.row;
		},
		aboutToWrite: async (_id: string, file: { key: string; bytes: number }, now: string) => {
			const entry = { keys: [file.key], bytes: file.bytes, deleteAfter: now, reason: 'removed' as const };
			held.row = { ...row(), keptFiles: [...(row().keptFiles ?? []), entry] };
		},
		change: async (_id: string, change: MediaAssetChange) => {
			alive();
			return (held.row = withChange(row(), change));
		},
		dropKept: async () => void (held.row = { ...row(), keptFiles: [] }),
		startReplace: async (_id: string, replacing: MediaReplacement) => {
			if (row().replacing || row().versions?.some((one) => one.state === 'making')) return null;
			return (held.row = { ...row(), replacing });
		},
		moveReplace: async (_id: string, from: string[], change: Partial<MediaReplacement> | null) => {
			alive();
			const { replacing } = row();
			if (!replacing || !from.includes(replacing.phase)) return null;
			return (held.row = { ...row(), replacing: change && { ...replacing, ...change } });
		},
		finishReplace: async (input: Parameters<MediaAssetRepository['finishReplace']>[0]) =>
			(held.row = {
				...row(),
				...input.set,
				derivatives: [...input.derivatives],
				versions: [...input.versions],
				keptFiles: [...input.keptFiles],
				replacing: null,
			}),
	} as unknown as MediaAssetRepository;
	const deps = {
		assets,
		roles: { list: async () => [...SEEDED_MEDIA_ROLES] },
		profiles: { list: async () => [...SEEDED_MEDIA_PROFILES] },
		storage: {
			listKeys: async function* (key: string) {
				yield { key, bytes: 5 };
			},
			download: async () => new Uint8Array(5),
			upload: async ({ key }: { key: string }) => {
				stored.add(key);
				if (!held.stopAt || stored.size < held.stopAt) return;
				held.stopped = true;
				throw new Error('the worker was killed');
			},
			getUrl: (key: string) => `https://cdn.example.test/${key}`,
		},
		codec: {
			probe: async () => ({ width: 3000, height: 4000, format: 'jpeg', hasAlpha: false }),
			render: async (_bytes: Uint8Array, spec: { width: number; height?: number }) => ({
				bytes: new Uint8Array(10),
				width: spec.width,
				height: spec.height ?? spec.width,
				sha256: 'abcdef0123456789',
			}),
			placeholder: async () => ({ thumbHash: 'AAAA', dominantColor: '#aa3322' }),
		},
		emailPictures: { keep: async (rows: EmailPicture[]) => void listed.push(...rows) },
		queue: { enqueue: async (job: MediaJob) => void jobs.push(job) },
		now: () => new Date(AT),
	} as unknown as Parameters<typeof processMediaAsset>[0];
	/** Stored files that neither the photo, its list of files to delete, a deletion nor Clean up names. */
	const nameless = () => {
		const named = new Set([
			...(held.row?.derivatives.map((file) => file.storageKey) ?? []),
			...(held.row?.keptFiles?.flatMap((entry) => entry.keys) ?? []),
			...jobs.flatMap((job) => (job.type === 'delete-objects' ? job.keys : [])),
			...listed.map((picture) => picture.key),
		]);
		return [...stored].filter((key) => !named.has(key));
	};
	/** The next worker takes over. */
	const again = (change: Partial<MediaAsset> = {}) => {
		held.row = { ...row(), ...change };
		[held.stopAt, held.stopped] = [0, false];
	};
	return { held, deps, jobs, listed, stored, row, nameless, again };
};

describe('a run that stops half way', () => {
	it.each([1, 4, 9])(
		'leaves no file without a record, killed at file %i, and the newer name wins',
		async (stopAt) => {
			const run = shop(photo());
			run.held.stopAt = stopAt;
			await expect(processMediaAsset(run.deps, { assetId: ID, reprocess: true })).rejects.toThrow('killed');
			expect(run.stored.size).toBe(stopAt);
			expect(run.nameless()).toEqual([]);

			const old = [...run.stored];
			run.again({ slug: 'blue', processing: { ...run.row().processing, state: 'queued' } });
			await processMediaAsset(run.deps, { assetId: ID, reprocess: true });
			expect(run.row().derivatives.length).toBeGreaterThan(9);
			expect(wearsItsName(run.row())).toBe(true);
			expect(run.nameless()).toEqual([]);
			// What the first try left under the old name goes at once, its email picture too: no email ever showed it.
			expect(run.jobs).toEqual([{ type: 'delete-objects', keys: old, urls: expect.any(Array) }]);
			expect(run.row().keptFiles).toEqual([]);
		},
	);

	it('leaves none of a Replace either, which ends as failed', async () => {
		const run = shop(photo({ versions: [version('ready')] }));
		const replacing = { key: `media/${ID}/original.jpg`, contentType: 'image/jpeg', phase: 'queued' };
		run.again({ replacing: { ...replacing, reason: 'rename', slug: 'blue' } as MediaReplacement });
		run.held.stopAt = 3;
		await expect(replaceMediaAsset(run.deps, { assetId: ID })).rejects.toThrow('killed');
		expect([...run.stored].every((key) => key.includes('/blue-'))).toBe(true);
		expect(run.nameless()).toEqual([]);

		// The safety net puts it back, and the run that finishes takes its own files off the list.
		run.again({ replacing: { ...(run.row().replacing as MediaReplacement), phase: 'queued' } });
		await replaceMediaAsset(run.deps, { assetId: ID });
		expect([run.row().slug, wearsItsName(run.row()), run.nameless()]).toEqual(['blue', true, []]);
	});
});

describe('email pictures under the old name', () => {
	it('stay for emails already sent, and Clean up lists them', async () => {
		const run = shop(photo());
		await processMediaAsset(run.deps, { assetId: ID, reprocess: true });
		const shown = run.row().derivatives.filter((file) => isEmailPictureKey(file.storageKey));
		expect(shown.length).toBeGreaterThan(0);
		// The same name again: they are the photo's own still.
		run.again({ versions: [] });
		await processMediaAsset(run.deps, { assetId: ID, reprocess: true });
		expect(run.listed).toEqual([]);

		run.again({ slug: 'blue', versions: [] });
		await processMediaAsset(run.deps, { assetId: ID, reprocess: true });
		expect(run.listed.map((picture) => picture.key)).toEqual(shown.map((file) => file.storageKey));
		expect(run.listed[0]).toMatchObject({ assetId: ID, why: 'replaced', goneBy: null });
		const gone = run.jobs.flatMap((job) => (job.type === 'delete-objects' ? job.keys : []));
		expect(gone.filter(isEmailPictureKey)).toEqual([]);
		expect(run.nameless()).toEqual([]);
	});

	it('are never deleted from a list a Replace left', async () => {
		const key = `media/email/${ID}/red-150w-abcdef01.jpg`;
		const kept = { keys: [key], bytes: 1, deleteAfter: AT, reason: 'replace' as const };
		const run = shop(photo({ keptFiles: [kept] }));
		await deleteKeptDue(run.deps, run.row(), new Date(AT));
		expect(run.jobs).toEqual([]);
	});
});

describe('the job for a new name', () => {
	it('makes the files again under it, and does nothing the second time', async () => {
		const run = shop(photo());
		await processMediaAsset(run.deps, { assetId: ID, reprocess: true });
		run.again({ slug: 'blue', versions: [] });
		expect(await giveNewName(run.deps, { assetId: ID })).toMatchObject({ status: 'ready' });
		expect(wearsItsName(run.row())).toBe(true);
		const after = run.row();
		expect(await giveNewName(run.deps, { assetId: ID })).toEqual({ status: 'not_claimed' });
		expect(run.row()).toBe(after);
	});

	it('runs as a Replace when the photo got a version first: that run left the older files as they were', async () => {
		const run = shop(photo());
		await processMediaAsset(run.deps, { assetId: ID, reprocess: true });
		run.again({ slug: 'blue' });
		expect(run.row().versions?.length).toBeGreaterThan(0);
		await giveNewName(run.deps, { assetId: ID });
		expect(run.jobs).toContainEqual({ type: 'replace', assetId: ID });
		await replaceMediaAsset(run.deps, { assetId: ID });
		expect([run.row().slug, wearsItsName(run.row()), run.nameless()]).toEqual(['blue', true, []]);
	});

	it('waits for a run that has the photo, so that the name is not lost with that run', async () => {
		const old = { role: 'card', storageKey: `media/${ID}/red-card-400w-abcdef01.webp`, byteSize: 1 };
		const derivatives = [old] as unknown as MediaAsset['derivatives'];
		const busy = shop(
			photo({ slug: 'blue', derivatives, processing: { ...photo().processing, state: 'processing' } }),
		);
		await expect(giveNewName(busy.deps, { assetId: ID })).rejects.toThrow('busy');
		const making = shop(photo({ slug: 'blue', derivatives, versions: [version('making')] }));
		await expect(giveNewName(making.deps, { assetId: ID })).rejects.toThrow('busy');
	});

	it.each([
		['has gone', null],
		['was deleted', photo({ slug: 'blue', deletedAt: AT })],
		['kept no original', photo({ slug: 'blue', originalStorageKey: null })],
	])('asks for nothing when the photo %s', async (_why, now) => {
		const run = shop(photo());
		run.held.row = now;
		expect(await giveNewName(run.deps, { assetId: ID })).toEqual({ status: 'not_claimed' });
		expect([run.stored.size, run.jobs]).toEqual([0, []]);
	});
});

describe('the name a file wears', () => {
	const file = (role: string, storageKey: string) => ({ role, storageKey }) as MediaAsset['derivatives'][number];
	it.each([
		['its own', 'red', 'card', 'media/med_1/red-card-400w-abcdef01.webp', true],
		[
			'its own, in a version’s folder',
			'red',
			'swatch_image',
			'media/med_1/v/red-swatch-image-60w-abcdef01.webp',
			true,
		],
		['its own, in an email', 'red', 'email_thumb', 'media/email/med_1/red-150w-abcdef01.jpg', true],
		['a longer one', 'red', 'card', 'media/med_1/red-silk-card-400w-abcdef01.webp', false],
		['a shorter one', 'red-silk', 'card', 'media/med_1/red-card-400w-abcdef01.webp', false],
		['none that can be read', 'red', 'card', 'media/med_1/card', false],
	])('is %s', (_what, slug, role, key, wears) => {
		expect(wearsItsName({ slug, derivatives: [file(role, key)] })).toBe(wears);
	});

	it('is missing on a photo without files', () => {
		expect(wearsItsName({ slug: 'red', derivatives: [] })).toBe(false);
	});
});
