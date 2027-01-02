import { HttpException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { type AuditLog, PHOTO_UPLOAD_MAX_BYTES, REVIEW_PHOTO_MAX_BYTES } from '@saha-textile/contracts';
import { maxMegapixels } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminContentController } from '../src/media/admin-content.controller';
import { AdminMediaController } from '../src/media/admin-media.controller';
import { AdminReviewsController } from '../src/media/admin-reviews.controller';
import { ContentBlocksService } from '../src/media/content-blocks.service';
import { profileLimits } from '../src/media/media-refusal';
import { MediaService } from '../src/media/media.service';
import { ReviewsService } from '../src/media/reviews.service';
import {
	CatalogReviewsController,
	StorefrontMediaController,
	StorefrontReviewsController,
} from '../src/media/storefront-media.controller';
import { YouTubeService } from '../src/media/youtube.service';
import { LanguageStore } from '../src/languages/language-store';
import { mediaJobsInMemory, withItsRow } from './waiting-messages-copy';

const derivative = (role: string, width = 100) => ({
	role,
	storageKey: `k/${role}/${width}`,
	width,
	height: 100,
	byteSize: 1,
	format: 'image/webp',
	roleVersion: 1,
});

const asset = (overrides: Record<string, unknown> = {}) =>
	({
		id: 'med_1',
		kind: 'image',
		purpose: 'product',
		originalStorageKey: 'media/med_1/original.jpg',
		slug: 'red',
		width: 300,
		height: 400,
		derivatives: [],
		renditions: [],
		visibility: 'public',
		processing: { state: 'ready', attempts: 1, error: null, processedAt: null },
		warnings: [],
		text: { alt: {}, title: {}, caption: {} },
		dominantColor: null,
		thumbHash: null,
		uploadedBy: { type: 'admin', id: 'a1' },
		deletedAt: null,
		...overrides,
	}) as never;

const mediaDeps = (found: unknown = asset()) => {
	const assets = {
		findById: vi.fn(async () => found),
		findManyByIds: vi.fn(async () => []),
		create: vi.fn(async (row: unknown) => row),
		change: vi.fn(async () => found),
		list: vi.fn(async () => ({ items: [found], total: 1, page: 1, pageSize: 24 })),
		countReferences: vi.fn(async () => 0),
		softDelete: vi.fn(async () => {}),
	};
	const roles = {
		list: vi.fn(async () => [{ key: 'card', version: 2 }]),
		findByKey: vi.fn(async () => null as unknown),
		save: vi.fn(async (row: unknown) => row),
		insertMissing: vi.fn(async () => 0),
	};
	const storage = {
		getUrl: (key: string) => `https://cdn.test/${key}`,
		createSignedUploadUrl: vi.fn(async () => ({ url: 'https://upload.test', headers: { a: 'b' } })),
		createSignedDownloadUrl: vi.fn(async () => 'https://signed.test'),
	};
	const queue = { enqueue: vi.fn(async () => {}) };
	const audit = { append: vi.fn(async () => {}) };
	const browse = { namesIn: vi.fn(async () => ['Red Saree.jpg']) };
	const folders = {
		findById: vi.fn(async (id: string) =>
			id === 'fld_trash'
				? { id, trashedAt: '2026-11-01T00:00:00.000Z' }
				: id === 'fld_1'
					? { id, trashedAt: null }
					: null,
		),
	};
	const storageCheck = { admit: vi.fn(async () => undefined), release: vi.fn(async () => undefined) };
	const follows = mediaJobsInMemory(queue, assets);
	const service = new MediaService(
		assets as never,
		roles as never,
		storage as never,
		queue as never,
		audit as never,
		LanguageStore.fixed(['en', 'bn']),
		browse as never,
		folders as never,
		storageCheck as never,
		undefined,
		null,
		null,
		follows.service,
	);
	return { service, assets, roles, storage, queue, audit, browse, folders, storageCheck, follows };
};

const admin = { type: 'admin', id: 'a1' } as const;
const customer = { type: 'customer', id: 'c1' } as const;
const upload = {
	purpose: 'product',
	contentType: 'image/jpeg',
	byteSize: 1000,
	fileName: 'Red Saree.jpg',
	width: 1600,
	height: 2133,
} as never;
/** The same upload with Media-page fields (folder, fingerprint, storage hold) or another purpose. */
const uploadWith = (extra: Record<string, unknown>) => ({ ...(upload as object), ...extra }) as never;

const statusOf = async (work: Promise<unknown>) => {
	const error = (await work.catch((caught: unknown) => caught)) as HttpException;
	return { status: error.getStatus(), body: error.getResponse() };
};

describe('MediaService', () => {
	it('seeds roles on boot, skips for a docs build, and survives no database', async () => {
		const { service, roles } = mediaDeps();
		const before = process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD;
		process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD = '1';
		await service.reconcileRolesAtStart();
		expect(roles.list).not.toHaveBeenCalled();
		delete process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD;
		roles.list.mockResolvedValue([]);
		await service.reconcileRolesAtStart();
		roles.list.mockRejectedValue(new Error('no mongo'));
		await expect(service.reconcileRolesAtStart()).resolves.toBeUndefined();
		if (before !== undefined) process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD = before;
	});

	it('logs nothing when every role already matches', async () => {
		const { service, roles } = mediaDeps();
		const seeded = (await import('@saha-textile/core-domain')).SEEDED_MEDIA_ROLES;
		roles.list.mockResolvedValue(seeded as never);
		await expect(service.reconcileRolesAtStart()).resolves.toBeUndefined();
	});

	it('states the upload rules and the active languages', () => {
		const { service } = mediaDeps();
		expect(service.uploadRules().acceptedTypes).toContain('image/jpeg');
		// The shop's own photos take 100 MB; a customer's review photo keeps 25 MB (owner, 2 Dec 2026). Core holds its own
		// copy of both numbers (no runtime import of contracts), so this keeps the two equal.
		expect(service.uploadRules()).toMatchObject({ maxBytes: 100 * 1024 * 1024, reviewMaxBytes: 25 * 1024 * 1024 });
		expect([PHOTO_UPLOAD_MAX_BYTES, REVIEW_PHOTO_MAX_BYTES]).toEqual([100 * 1024 * 1024, 25 * 1024 * 1024]);
		expect(service.activeLocales).toEqual(['en', 'bn']);
		expect(MediaService.ADMIN_PURPOSES).toContain('banner');
	});

	it('refuses an upload the policy rejects, with a message for each reason', async () => {
		const { service } = mediaDeps();
		const refused = async (extra: Record<string, unknown>) => {
			const { status, body } = await statusOf(service.presign(admin, uploadWith(extra)));
			const { code, message, params } = (body as { issues: Record<string, unknown>[] }).issues[0] ?? {};
			return { status, code, message, params };
		};
		const types = 'JPEG, PNG, WEBP, GIF, AVIF';
		expect(await refused({ contentType: 'image/tiff' })).toEqual({
			status: 422,
			code: 'type_not_accepted',
			message: `Upload a picture of one of these types: ${types}.`,
			params: { types },
		});
		expect(await refused({ byteSize: 100 * 1024 * 1024 + 1 })).toEqual({
			status: 422,
			code: 'too_large',
			message: 'The file is larger than 100 MB.',
			params: { mb: 100 },
		});
		expect(await refused({ width: 9000 })).toEqual({
			status: 422,
			code: 'too_many_pixels',
			message: 'The image is larger than 8192 px on its long edge or 50 megapixels.',
			params: { px: 8192, mp: 50 },
		});
		// A type the worker needs more memory for has a limit of its own, and the refusal names that one.
		const avif = maxMegapixels('image/avif');
		expect(await refused({ contentType: 'image/avif', width: 8000, height: 6000 })).toEqual({
			status: 422,
			code: 'too_many_pixels',
			message: `The image is larger than 8192 px on its long edge or ${avif} megapixels.`,
			params: { px: 8192, mp: avif },
		});
		expect(await refused({ width: 900 })).toEqual({
			status: 422,
			code: 'below_minimum',
			message: 'Product and category photos need at least 1600 px on the short edge.',
			params: { px: 1600 },
		});
	});

	it('gives the limits of an image profile as the words of a refusal name them', () => {
		const profile = { accepts: ['image/jpeg', 'image/png'], maxBytes: 5 * 1024 * 1024 };
		expect(profileLimits({ ...profile, minSize: { edge: 'short', px: 512, mode: 'refuse' } } as never)).toEqual({
			types: 'JPEG, PNG',
			mb: 5,
			px: 512,
		});
		expect(profileLimits({ ...profile, minSize: null } as never)).toEqual({ types: 'JPEG, PNG', mb: 5 });
	});

	it('starts an admin upload as public, with a slug from the file name', async () => {
		const { service, assets, storage } = mediaDeps();
		const response = await service.presign(admin, upload);
		expect(response).toMatchObject({ uploadUrl: 'https://upload.test', headers: { a: 'b' } });
		expect(assets.create).toHaveBeenCalledWith(
			expect.objectContaining({ visibility: 'public', slug: 'red-saree', maxDisplayWidth: null }),
		);
		expect(storage.createSignedUploadUrl).toHaveBeenCalledWith(expect.objectContaining({ visibility: 'private' }));
	});

	it('quarantines a customer upload, keeps a given slug, and copes with no headers', async () => {
		const { service, assets, storage } = mediaDeps();
		storage.createSignedUploadUrl.mockResolvedValue({ url: 'u' } as never);
		const response = await service.presign(customer, {
			...(upload as object),
			slug: 'given',
			maxDisplayWidth: 800,
		} as never);
		expect(response.headers).toEqual({});
		expect(assets.create).toHaveBeenCalledWith(
			expect.objectContaining({ visibility: 'private', slug: 'given', maxDisplayWidth: 800 }),
		);
	});

	it('queues processing once', async () => {
		const waiting = asset({
			processing: { state: 'awaiting_upload', attempts: 0, error: null, processedAt: null },
		});
		const { service, queue, assets, storageCheck } = mediaDeps(waiting);
		// Redis doesn't take it: the record says that it waits, and the upload is finished.
		queue.enqueue.mockRejectedValueOnce(new Error('Redis did not answer within 2000 ms'));
		expect(await service.finalize(admin, 'med_1')).toMatchObject({ assetId: 'med_1' });
		expect(storageCheck.release).toHaveBeenCalledWith('res_med_1');
		expect(queue.enqueue).toHaveBeenCalledWith({ type: 'process', assetId: 'med_1' });
		expect(assets.change.mock.calls).toEqual([['med_1', { processing: { state: 'queued' } }, ['awaiting_upload']]]);
		// A second call at the same moment: the first one has put it in line already.
		const second = mediaDeps(waiting);
		second.assets.change.mockResolvedValueOnce(null);
		await second.service.finalize(admin, 'med_1');
		expect(second.queue.enqueue).not.toHaveBeenCalled();
		expect(second.storageCheck.release).not.toHaveBeenCalled();
		const done = mediaDeps();
		await done.service.finalize(admin, 'med_1');
		expect(done.queue.enqueue).not.toHaveBeenCalled();
	});

	it('holds storage for an admin upload until it is finished, never for a customer’s review photo', async () => {
		const { service, storageCheck, assets } = mediaDeps();
		const presigned = await service.presign(admin, uploadWith({ reservationId: 'res_batch' }));
		expect(storageCheck.admit).toHaveBeenCalledWith('a1', 1000, 'res_batch', `res_${presigned.assetId}`);
		const waiting = asset({
			id: presigned.assetId,
			processing: { state: 'awaiting_upload', attempts: 0, error: null, processedAt: null },
		});
		assets.findById.mockResolvedValue(waiting as never);
		await service.finalize(admin, presigned.assetId);
		expect(storageCheck.release).toHaveBeenCalledWith(`res_${presigned.assetId}`);
		const review = mediaDeps();
		await review.service.presign(customer, uploadWith({ purpose: 'review' }));
		expect(review.storageCheck.admit).not.toHaveBeenCalled();
	});

	it('puts a Media-page upload in its folder with a free name and its fingerprint; other screens leave it in My files', async () => {
		const { service, assets } = mediaDeps();
		await service.presign(admin, uploadWith({ folderId: 'fld_1', sha256: 'a'.repeat(64) }));
		expect(assets.create).toHaveBeenLastCalledWith(
			expect.objectContaining({ folderId: 'fld_1', displayName: 'Red Saree (1).jpg', sha256: 'a'.repeat(64) }),
		);
		await service.presign(admin, upload as never);
		expect(assets.create.mock.lastCall?.[0]).not.toHaveProperty('folderId');
		const trashed = mediaDeps();
		await expect(trashed.service.presign(admin, uploadWith({ folderId: 'fld_trash' }))).rejects.toMatchObject({
			status: 422,
		});
		expect(trashed.storageCheck.admit).not.toHaveBeenCalled();
	});

	it('picks the best preview: known roles first, widest within a role', async () => {
		const rows = [
			derivative('zoom', 900),
			derivative('card', 200),
			derivative('card', 400),
			derivative('thumb', 50),
		];
		const { service } = mediaDeps(asset({ derivatives: rows }));
		expect((await service.status(admin, 'med_1')).previewUrl).toBe('https://cdn.test/k/thumb/50');
		const unknown = mediaDeps(asset({ derivatives: [derivative('zoom', 100), derivative('other', 900)] }));
		expect((await unknown.service.status(admin, 'med_1')).previewUrl).toBe('https://cdn.test/k/other/900');
		const none = mediaDeps();
		expect((await none.service.status(admin, 'med_1')).previewUrl).toBeNull();
	});

	it('signs a preview of a private photo', async () => {
		const owned = asset({
			visibility: 'private',
			derivatives: [derivative('card')],
			uploadedBy: { type: 'customer', id: 'c1' },
		});
		const { service } = mediaDeps(owned);
		expect((await service.status(customer, 'med_1')).previewUrl).toBe('https://signed.test');
	});

	it('keeps one customer out of another customer upload, and admins out of customer uploads', async () => {
		const theirs = asset({ uploadedBy: { type: 'customer', id: 'other' } });
		await expect(mediaDeps(theirs).service.status(customer, 'med_1')).rejects.toBeInstanceOf(NotFoundException);
		await expect(mediaDeps(theirs).service.status(admin, 'med_1')).rejects.toBeInstanceOf(NotFoundException);
		await expect(mediaDeps().service.status(customer, 'med_1')).rejects.toBeInstanceOf(NotFoundException);
		await expect(mediaDeps(null).service.status(admin, 'med_1')).rejects.toMatchObject({
			response: { issues: [{ code: 'media_upload_not_found' }] },
		});
		await expect(mediaDeps(asset({ uploadedBy: null })).service.status(customer, 'med_1')).rejects.toBeInstanceOf(
			NotFoundException,
		);
		expect((await mediaDeps(asset({ uploadedBy: null })).service.status(admin, 'med_1')).assetId).toBe('med_1');
	});

	it('lists the library with stale roles and usage', async () => {
		const { service, assets } = mediaDeps(asset({ derivatives: [derivative('card')] }));
		assets.countReferences.mockResolvedValue(2);
		const page = await service.library({ page: 1, pageSize: 24 } as never);
		expect(page.items[0]).toMatchObject({ usageCount: 2, staleRoles: ['card'] });
		expect(page.items[0]?.preview?.roles['card']?.[0]?.url).toContain('cdn.test');
	});

	it('hides a deleted asset', async () => {
		await expect(mediaDeps(asset({ deletedAt: 'x' })).service.get('med_1')).rejects.toBeInstanceOf(
			NotFoundException,
		);
		await expect(mediaDeps(null).service.get('med_1')).rejects.toBeInstanceOf(NotFoundException);
	});

	/** A new web file name, typed on the popup that read the old one. */
	const renamed = { slug: 'new', asRead: { slug: 'red' } };

	it('edits text, and reprocesses only for a new slug on a ready asset', async () => {
		const { service, assets, queue, audit } = mediaDeps();
		await service.updateText('a1', 'med_1', {
			alt: { en: 'A' },
			title: { en: 'T' },
			caption: { en: 'C' },
			asRead: {},
		});
		expect(assets.change).toHaveBeenLastCalledWith(
			'med_1',
			{ text: { alt: { en: 'A' }, title: { en: 'T' }, caption: { en: 'C' } } },
			undefined,
		);
		expect(queue.enqueue).not.toHaveBeenCalled();
		await service.updateText('a1', 'med_1', { slug: 'red', asRead: { slug: 'red' } });
		expect(queue.enqueue).not.toHaveBeenCalled();
		await service.updateText('a1', 'med_1', renamed);
		expect(assets.change).toHaveBeenLastCalledWith('med_1', { slug: 'new', text: {} }, ['ready']);
		expect(queue.enqueue).toHaveBeenCalledWith(withItsRow({ type: 'reprocess', assetId: 'med_1', reason: 'slug' }));
		expect(audit.append).toHaveBeenCalledTimes(3);
		const busy = mediaDeps(asset({ processing: { state: 'queued', attempts: 0, error: null, processedAt: null } }));
		await busy.service.updateText('a1', 'med_1', renamed);
		expect(busy.assets.change).toHaveBeenLastCalledWith('med_1', { slug: 'new', text: {} }, ['queued']);
		expect(busy.queue.enqueue).not.toHaveBeenCalled();
	});

	it('keeps the request for files under a new name with it, as nothing on the photo says they have the old one', async () => {
		const { service, queue, follows } = mediaDeps();
		queue.enqueue.mockRejectedValueOnce(new Error('Redis did not answer within 2000 ms'));
		await service.updateText('a1', 'med_1', renamed);
		expect([...follows.waiting.rows.keys()]).toEqual(['media_job:slug:med_1']);
	});

	it('asks for the files of a second new name too when the run for the first one has failed', async () => {
		const failed = { state: 'failed', attempts: 2, error: 'storage is away', processedAt: null };
		const { service, queue } = mediaDeps(asset({ processing: failed, derivatives: [derivative('card')] }));
		await service.updateText('a1', 'med_1', renamed);
		expect(queue.enqueue).toHaveBeenCalledWith(withItsRow({ type: 'reprocess', assetId: 'med_1', reason: 'slug' }));
	});

	it('refuses a second new name when the run for the first one ended since the photo was read', async () => {
		const { assets, roles, storage, queue, audit, browse, folders, storageCheck, follows } = mediaDeps();
		const made = asset({ versions: [{ id: 'product_3x4.white', state: 'ready' }] });
		assets.findById.mockResolvedValueOnce(asset()).mockResolvedValue(made);
		const renamer = { renames: ({ versions }: { versions?: unknown[] }) => !!versions?.length };
		const service = new MediaService(
			assets as never,
			roles as never,
			storage as never,
			queue as never,
			audit as never,
			LanguageStore.fixed(['en', 'bn']),
			browse as never,
			folders as never,
			storageCheck as never,
			renamer as never,
			null,
			null,
			follows.service,
		);
		const refused = await service.updateText('a1', 'med_1', renamed).catch((e) => e);
		expect(refused.getResponse()).toMatchObject({ issues: [{ code: 'rename_waits' }] });
		expect(assets.change).not.toHaveBeenCalled();
		expect(follows.waiting.rows.size).toBe(0);
	});

	it('refuses a new web file name while the worker is making the files under the old one', async () => {
		const making = mediaDeps(
			asset({ processing: { state: 'processing', attempts: 1, error: null, processedAt: null } }),
		);
		making.assets.change.mockResolvedValueOnce(null);
		const refused = await making.service.updateText('a1', 'med_1', renamed).catch((e) => e);
		expect(refused.getResponse()).toMatchObject({ issues: [{ code: 'rename_waits' }] });
		expect(making.assets.change).toHaveBeenCalledWith('med_1', { slug: 'new', text: {} }, []);
		expect(making.queue.enqueue).not.toHaveBeenCalled();
		expect(making.audit.append).not.toHaveBeenCalled();
	});

	it('saves the words and their line also where nothing that follows a save is wired', async () => {
		const { assets, roles, storage, queue, audit, browse, folders, storageCheck } = mediaDeps();
		const bare = new MediaService(
			assets as never,
			roles as never,
			storage as never,
			queue as never,
			audit as never,
			LanguageStore.fixed(['en', 'bn']),
			browse as never,
			folders as never,
			storageCheck as never,
		);
		await bare.updateText('a1', 'med_1', { ...renamed, alt: { en: 'A' } });
		expect(assets.change).toHaveBeenCalledExactlyOnceWith('med_1', { slug: 'new', text: { alt: { en: 'A' } } }, [
			'ready',
		]);
		expect(audit.append).toHaveBeenCalledTimes(1);
		expect(queue.enqueue).not.toHaveBeenCalled();
	});

	it('a new web file name on a photo with versions runs like a Replace; a busy one is refused before anything is saved (step 3d)', async () => {
		const deps = mediaDeps();
		const withRenamer = (renamer: unknown) =>
			new MediaService(
				deps.assets as never,
				deps.roles as never,
				deps.storage as never,
				deps.queue as never,
				deps.audit as never,
				LanguageStore.fixed(['en', 'bn']),
				deps.browse as never,
				deps.folders as never,
				deps.storageCheck as never,
				renamer as never,
			);
		const renamer = {
			renames: vi.fn(() => true),
			rename: vi.fn(async (_by: string, _id: string, _slug: string, alongside: () => Promise<void>) => {
				await alongside();
				return { phase: 'queued' };
			}),
		};
		await withRenamer(renamer).updateText('a1', 'med_1', { ...renamed, alt: { en: 'A' } });
		// The words are saved in the step that starts the run; the name changes with the new files.
		expect(renamer.rename).toHaveBeenCalledWith('a1', 'med_1', 'new', expect.any(Function));
		expect(deps.assets.change).toHaveBeenCalledExactlyOnceWith('med_1', { text: { alt: { en: 'A' } } }, undefined);
		expect(deps.audit.append).toHaveBeenCalledOnce();
		expect(deps.queue.enqueue).not.toHaveBeenCalled();
		deps.assets.change.mockClear();
		const busy = {
			renames: vi.fn(() => {
				throw new Error('rename_waits');
			}),
			rename: vi.fn(),
		};
		await expect(withRenamer(busy).updateText('a1', 'med_1', renamed)).rejects.toThrow('rename_waits');
		expect(deps.assets.change).not.toHaveBeenCalled();
		expect(busy.rename).not.toHaveBeenCalled();
		// The same name again is no rename.
		await withRenamer(renamer).updateText('a1', 'med_1', { slug: 'red', asRead: { slug: 'red' } });
		expect(renamer.rename).toHaveBeenCalledTimes(1);
	});

	it('refuses words or a web name made from older ones, and never because something else of the photo moved on', async () => {
		const stored = { alt: { en: 'A', bn: '' }, title: {}, caption: { en: 'C' } };
		const { service, assets, audit } = mediaDeps(asset({ slug: null, text: stored, updatedAt: '2026-12-01' }));
		const stale = { status: 409, response: { issues: [{ path: 'expectedUpdatedAt', code: 'stale_revision' }] } };
		for (const older of [
			{ alt: { en: 'Mine' }, asRead: {} },
			{ alt: { en: 'Mine' }, asRead: { alt: { en: 'Before' } } },
			{ title: { en: 'Mine' }, asRead: { title: { en: 'Before' } } },
			{ alt: { en: 'Mine' }, caption: {}, asRead: { alt: { en: 'A' } } },
			{ slug: 'mine', asRead: { slug: 'red' } },
		])
			await expect(service.updateText('a1', 'med_1', older)).rejects.toMatchObject(stale);
		expect(assets.change).not.toHaveBeenCalled();
		expect(audit.append).not.toHaveBeenCalled();
		// A language without words is the same as one left out, and a photo without a web name takes its first one.
		await service.updateText('a1', 'med_1', { alt: { en: 'Mine' }, asRead: { alt: { bn: '', en: 'A' } } });
		await service.updateText('a1', 'med_1', { slug: 'mine', asRead: {} });
		expect(assets.change).toHaveBeenCalledTimes(2);
	});

	it('reprocesses only with an original', async () => {
		const { service, queue } = mediaDeps();
		await service.reprocess('a1', 'med_1');
		expect(queue.enqueue).toHaveBeenCalledWith({ type: 'reprocess', assetId: 'med_1', reason: 'manual' });
		const refused = await statusOf(mediaDeps(asset({ originalStorageKey: null })).service.reprocess('a1', 'med_1'));
		expect(refused.status).toBe(409);
	});

	it('refuses to delete what is in use', async () => {
		const { service, assets } = mediaDeps();
		await service.remove('a1', 'med_1');
		expect(assets.softDelete).toHaveBeenCalledTimes(1);
		assets.countReferences.mockResolvedValue(3);
		const refused = await statusOf(service.remove('a1', 'med_1'));
		expect(refused.status).toBe(409);
		expect(JSON.stringify(refused.body)).toContain('3 place');
	});

	it('lists roles', async () => {
		expect(await mediaDeps().service.listRoles()).toEqual([{ key: 'card', version: 2 }]);
	});

	it('bumps a role version only when its output changes', async () => {
		const role = { key: 'card', label: 'Card', widths: [400, 200], quality: 80, version: 3 };
		const { service, roles } = mediaDeps();
		const filled = { expectedUpdatedAt: null };
		await expect(service.updateRole('a1', 'nope', filled)).rejects.toBeInstanceOf(NotFoundException);
		roles.findByKey.mockResolvedValue(role);
		expect(await service.updateRole('a1', 'card', { label: 'New', ...filled })).toMatchObject({
			label: 'New',
			version: 3,
		});
		expect((await service.updateRole('a1', 'card', { widths: [200, 400], quality: 80, ...filled })).version).toBe(
			3,
		);
		expect(await service.updateRole('a1', 'card', { widths: [600, 600, 300], ...filled })).toMatchObject({
			widths: [300, 600],
			version: 4,
		});
		const saved = '2026-12-01T00:00:00.000Z';
		roles.findByKey.mockResolvedValue({ ...role, updatedAt: saved });
		await expect(service.updateRole('a1', 'card', { quality: 70, ...filled })).rejects.toMatchObject({
			status: 409,
		});
		expect(await service.updateRole('a1', 'card', { quality: 70, expectedUpdatedAt: saved })).toMatchObject({
			quality: 70,
			version: 4,
		});
	});
});

describe('ReviewsService', () => {
	const product = { id: 'p1', title: { en: 'Red', bn: 'লাল' } };
	const order = { id: 'o1', userId: 'c1', status: 'delivered', lines: [{ productId: 'p1', quantity: 2 }] };
	const review = {
		id: 'r1',
		productId: 'p1',
		userId: 'c1',
		orderId: 'o1',
		rating: 5,
		status: 'pending',
		moderationNote: null,
		imageAssetIds: ['m1'],
	};
	const build = (
		overrides: {
			order?: unknown;
			product?: unknown;
			verified?: boolean;
			review?: unknown;
			moderated?: unknown;
			locales?: string[];
			transactional?: boolean;
			own?: unknown;
			orderId?: string | null;
		} = {},
	) => {
		const reviews = {
			hasVerifiedPurchase: vi.fn(async () => overrides.verified ?? true),
			findByUserAndProduct: vi.fn(async () => overrides.own ?? null),
			findReviewableOrderId: vi.fn(async () => (overrides.orderId === undefined ? 'o1' : overrides.orderId)),
			updateByAuthor: vi.fn(async (input: { reviewId: string }) => ({ id: input.reviewId, status: 'pending' })),
			listApprovedForProduct: vi.fn(async () => ({
				items: [{ id: 'r1', userId: 'c1', rating: 5, title: null, body: 'Lovely', imageAssetIds: ['m1'] }],
				total: 1,
				page: 1,
				pageSize: 10,
			})),
			getAggregate: vi.fn(async () => ({ average: 5, count: 1, buckets: { 5: 1 } }) as unknown),
			create: vi.fn(async (row: unknown) => row),
			list: vi.fn(async () => ({ items: [review], total: 1, page: 1, pageSize: 20 })),
			findById: vi.fn(async () => (overrides.review === undefined ? review : overrides.review)),
			moderate: vi.fn(async (decision: { status: string; note?: string; imageAssetIds?: string[] }) => {
				const { status, note = null, imageAssetIds = review.imageAssetIds } = decision;
				if (overrides.moderated !== undefined) return overrides.moderated;
				return { ...review, status, moderationNote: note, imageAssetIds };
			}),
			recomputeAggregate: vi.fn(async () => {}),
		};
		const assets = {
			findManyByIds: vi.fn(async () => [] as unknown[]),
			change: vi.fn(async () => null),
			hardDelete: vi.fn(async () => {}),
		};
		const products = {
			findById: vi.fn(async () => (overrides.product === undefined ? product : overrides.product)),
			findBySlug: vi.fn(async () => (overrides.product === undefined ? product : overrides.product)),
		};
		const orders = { findById: vi.fn(async () => (overrides.order === undefined ? order : overrides.order)) };
		const customers = {
			findById: vi.fn(async () => ({ displayName: 'Asha Roy', email: 'a@example.test' }) as unknown),
		};
		const storage = {
			getUrl: (key: string) => `https://cdn.test/${key}`,
			createSignedDownloadUrl: vi.fn(async () => 'https://signed.test'),
			setVisibility: vi.fn(async () => {}),
		};
		const queue = { enqueue: vi.fn(async () => {}) };
		const media = { presign: vi.fn(async () => 'presigned') };
		const transactions = { withTransaction: vi.fn(async (work: () => Promise<unknown>) => work()) };
		const outbox = { request: vi.fn(async (_ids: readonly string[], _at: Date) => undefined) };
		const log = { append: vi.fn(async (entry: AuditLog, _context?: unknown) => entry) };
		const follows = mediaJobsInMemory(queue, assets);
		const service = new ReviewsService(
			reviews as never,
			assets as never,
			products as never,
			orders as never,
			customers as never,
			storage as never,
			queue as never,
			media as never,
			LanguageStore.fixed(overrides.locales ?? ['en', 'bn']),
			overrides.transactional === false ? null : (transactions as never),
			overrides.transactional === false ? null : outbox,
			overrides.transactional === false ? null : log,
			overrides.transactional === false ? null : follows.service,
		);
		const made = { service, reviews, assets, products, customers, storage, media, transactions, outbox, log };
		return { ...made, queue, follows };
	};
	const submit = { orderId: 'o1', productId: 'p1', rating: 5, title: 'T', body: 'B', imageAssetIds: [] } as never;

	it('lets only a verified buyer upload', async () => {
		const request = {
			productId: 'p1',
			contentType: 'image/jpeg',
			byteSize: 1,
			fileName: 'a.jpg',
			width: 1,
			height: 1,
		} as never;
		await expect(build({ product: null }).service.presignPhoto('c1', request)).rejects.toBeInstanceOf(
			NotFoundException,
		);
		expect((await statusOf(build({ verified: false }).service.presignPhoto('c1', request))).status).toBe(403);
		const { service, media } = build();
		expect(await service.presignPhoto('c1', request)).toBe('presigned');
		expect(media.presign).toHaveBeenCalledWith(
			{ type: 'customer', id: 'c1' },
			expect.objectContaining({ purpose: 'review' }),
		);
	});

	it.each([
		['no order', null],
		['someone else’s order', { ...order, userId: 'x' }],
		['an undelivered order', { ...order, status: 'paid' }],
		['another product', { ...order, lines: [{ productId: 'other', quantity: 1 }] }],
		[
			'an order that left the product out whole',
			{ ...order, lines: [{ productId: 'p1', quantity: 2, leftOut: [{ quantity: 2 }] }] },
		],
	])('refuses a review from %s', async (_label, found) => {
		expect((await statusOf(build({ order: found }).service.submit('c1', submit))).status).toBe(403);
	});

	it.each([
		['a part of the product was left out', [{ productId: 'p1', quantity: 2, leftOut: [{ quantity: 1 }] }]],
		[
			'one of its two lines was left out',
			[
				{ productId: 'p1', quantity: 1, leftOut: [{ quantity: 1 }] },
				{ productId: 'p1', quantity: 1 },
			],
		],
	])('takes a review from an order of which %s', async (_label, lines) => {
		const { service, reviews } = build({ order: { ...order, lines } });
		await service.submit('c1', submit);
		expect(reviews.create).toHaveBeenCalledOnce();
	});

	it('refuses a photo it cannot attach', async () => {
		const refused = await statusOf(
			build().service.submit('c1', { ...(submit as object), imageAssetIds: ['m1', 'm1', 'm2'] } as never),
		);
		expect(refused.status).toBe(422);
	});

	it('stores a pending review and names photos after the product in each language', async () => {
		const { service, assets, reviews } = build({ locales: ['en', 'bn', 'de'] });
		const photo = {
			id: 'm1',
			purpose: 'review',
			uploadedBy: { type: 'customer', id: 'c1' },
			processing: { state: 'ready' },
			text: { alt: {}, title: {}, caption: {} },
		};
		assets.findManyByIds.mockResolvedValue([photo]);
		const saved = await service.submit('c1', { ...(submit as object), imageAssetIds: ['m1', 'm1'] } as never);
		expect(saved).toMatchObject({ status: 'pending', imageAssetIds: ['m1'] });
		expect(assets.change).toHaveBeenCalledWith('m1', {
			text: { alt: { en: 'Red — customer photo', bn: 'লাল — গ্রাহকের ছবি', de: 'Red — customer photo' } },
		});
		expect(reviews.create).toHaveBeenCalledTimes(1);
	});

	it('refuses the second of two reviews sent at the same moment, and names no photo for it', async () => {
		const { service, reviews, assets } = build();
		// The other one was saved between the first look and this one's step.
		reviews.findByUserAndProduct.mockResolvedValueOnce(null).mockResolvedValueOnce(review as never);
		expect((await statusOf(service.submit('c1', submit))).status).toBe(409);
		expect(assets.change).not.toHaveBeenCalled();
		expect(reviews.create).not.toHaveBeenCalled();
	});

	it('answers a review sent in already with the review, unless it has gone', async () => {
		const { service, reviews } = build();
		reviews.findById.mockResolvedValueOnce(review as never).mockResolvedValueOnce(null as never);
		expect(await service.submitted('r1')).toBe(review);
		await expect(service.submitted('r1')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('still writes alt text when the product has gone', async () => {
		const { service, assets } = build({ product: null });
		const photo = {
			id: 'm1',
			purpose: 'review',
			uploadedBy: { type: 'customer', id: 'c1' },
			processing: { state: 'ready' },
			text: { alt: {}, title: {}, caption: {} },
		};
		assets.findManyByIds.mockResolvedValue([photo]);
		await service.submit('c1', { ...(submit as object), imageAssetIds: ['m1'] } as never);
		expect(assets.change).toHaveBeenCalledWith('m1', {
			text: { alt: { en: 'customer photo', bn: 'গ্রাহকের ছবি' } },
		});
	});

	it('shows moderators photo previews, public or signed', async () => {
		const { service, assets } = build();
		assets.findManyByIds.mockResolvedValue([
			{
				id: 'm1',
				visibility: 'public',
				derivatives: [
					derivative('review_thumb', 100),
					derivative('review_thumb', 200),
					derivative('review_full'),
				],
			},
			{ id: 'm2', visibility: 'private', derivatives: [derivative('review_full')] },
		]);
		const page = await service.adminList({ page: 1, pageSize: 20 } as never);
		expect(page.items[0]).toMatchObject({ productName: 'Red', customerName: 'Asha Roy' });
		expect(page.items[0]?.photos).toEqual([
			{
				assetId: 'm1',
				thumbUrl: 'https://cdn.test/k/review_thumb/200',
				fullUrl: 'https://cdn.test/k/review_full/100',
			},
			{ assetId: 'm2', thumbUrl: null, fullUrl: 'https://signed.test' },
		]);
	});

	it('falls back to the email, then to nothing', async () => {
		const email = build({ product: null });
		email.customers.findById.mockResolvedValue({ email: 'a@example.test' });
		expect((await email.service.adminList({} as never)).items[0]).toMatchObject({
			productName: null,
			customerName: 'a@example.test',
		});
		const gone = build();
		gone.customers.findById.mockResolvedValue(null);
		expect((await gone.service.adminList({} as never)).items[0]?.customerName).toBeNull();
	});

	it('approves, keeping the photos, with who, what, before and after in the edit log', async () => {
		const { service, reviews, transactions, outbox, log } = build();
		await service.moderate('a1', 'r1', { decision: 'approve', note: 'Good' } as never);
		// The product's stars change, so its search entry is asked for.
		expect(outbox.request).toHaveBeenCalledWith(['p1'], expect.any(Date));
		expect(transactions.withTransaction).toHaveBeenCalledTimes(1);
		expect(reviews.moderate).toHaveBeenCalledWith(expect.objectContaining({ status: 'approved', note: 'Good' }));
		expect(reviews.moderate.mock.calls[0]?.[0 as never]).not.toHaveProperty('imageAssetIds');
		expect(reviews.recomputeAggregate).toHaveBeenCalledWith('p1');
		expect(log.append).toHaveBeenCalledTimes(1);
		expect(log.append.mock.calls[0]?.[0]).toMatchObject({
			action: 'review.approve',
			actorUserId: 'a1',
			entityType: 'review',
			entityId: 'r1',
			diffs: [
				{ field: 'status', before: 'pending', after: 'approved' },
				{ field: 'note', before: null, after: 'Good' },
			],
			metadata: { productId: 'p1', orderId: 'o1', rating: 5 },
		});
	});

	it('says in the edit log how many photos a rejection took off', async () => {
		const { service, log } = build();
		await service.moderate('a1', 'r1', { decision: 'reject', note: null } as never);
		expect(log.append.mock.calls[0]?.[0]).toMatchObject({
			action: 'review.reject',
			diffs: [
				{ field: 'status', before: 'pending', after: 'rejected' },
				{ field: 'photos', before: 1, after: 0 },
			],
		});
	});

	it('rejects, dropping the photos, without a transaction manager too', async () => {
		const { service, reviews } = build({ transactional: false });
		await service.moderate('a1', 'r1', { decision: 'reject' } as never);
		expect(reviews.moderate).toHaveBeenCalledWith(
			expect.objectContaining({ status: 'rejected', note: undefined, imageAssetIds: [] }),
		);
	});

	it('refuses a second review of the same product', async () => {
		const refused = await statusOf(build({ own: review }).service.submit('c1', submit));
		expect(refused.status).toBe(409);
	});

	it('lists approved reviews with a short author name and public photos only', async () => {
		const { service, assets } = build();
		assets.findManyByIds.mockResolvedValue([
			{ id: 'm1', visibility: 'public', derivatives: [derivative('review_thumb')], text: { alt: { en: 'Red' } } },
			{ id: 'm2', visibility: 'private', derivatives: [derivative('review_thumb')], text: { alt: {} } },
		]);
		const page = await service.publicList({ productSlug: 'red', page: 1, pageSize: 10 });
		expect(page.summary).toEqual({ average: 5, count: 1, buckets: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 1 } });
		expect(page.items[0]).toMatchObject({ authorName: 'Asha R.', body: 'Lovely' });
		expect(page.items[0]?.photos.map((photo) => photo.assetId)).toEqual(['m1']);
		expect(page.items[0]?.photos[0]?.alt).toBe('Red');
	});

	it('answers an unknown product, or one without an aggregate, with an empty summary', async () => {
		const gone = await build({ product: null }).service.publicList({ productSlug: 'x', page: 2, pageSize: 5 });
		expect(gone).toMatchObject({ items: [], total: 0, page: 2, pageSize: 5, summary: { count: 0 } });
		const fresh = build();
		fresh.reviews.getAggregate.mockResolvedValue(null);
		expect((await fresh.service.publicList({ productSlug: 'red', page: 1, pageSize: 10 })).summary.count).toBe(0);
	});

	it('tells the customer whether they can review, must wait, or already did', async () => {
		expect(await build().service.mine('c1', 'p1')).toEqual({ state: 'can_review', orderId: 'o1' });
		expect(await build({ orderId: null }).service.mine('c1', 'p1')).toEqual({ state: 'needs_delivery' });
		const own = { ...review, rating: 4, title: null, body: 'Ok', status: 'pending', imageAssetIds: [] };
		expect(await build({ own }).service.mine('c1', 'p1')).toMatchObject({
			state: 'reviewed',
			review: { id: 'r1', rating: 4, status: 'pending', photos: [] },
		});
	});

	it('lets only the author edit, back to moderation, dropping removed photos', async () => {
		const approved = { ...review, status: 'approved', imageAssetIds: ['m1', 'm2'] };
		const { service, reviews, assets } = build({ review: approved });
		const edit = { rating: 3, title: null, body: 'Changed', imageAssetIds: ['m1'] };
		expect(await service.update('c1', 'r1', edit)).toMatchObject({ status: 'pending' });
		expect(reviews.updateByAuthor).toHaveBeenCalledWith(
			expect.objectContaining({ reviewId: 'r1', userId: 'c1', imageAssetIds: ['m1'] }),
		);
		expect(assets.findManyByIds).toHaveBeenCalledWith(['m2']);
		expect(reviews.recomputeAggregate).toHaveBeenCalledWith('p1');
		await expect(build().service.update('someone', 'r1', edit)).rejects.toMatchObject({
			response: { issues: [{ code: 'review_not_found' }] },
		});
		await expect(build({ review: null }).service.update('c1', 'r1', edit)).rejects.toMatchObject({
			response: { issues: [{ code: 'review_not_found' }] },
		});
	});

	const withoutPhotos = { rating: 3, title: null, body: 'Changed', imageAssetIds: [] };
	const rejected = { decision: 'reject' } as never;
	it.each([
		['the author drops', (made: ReturnType<typeof build>) => made.service.update('c1', 'r1', withoutPhotos)],
		['a moderator rejects', (made: ReturnType<typeof build>) => made.service.moderate('a1', 'r1', rejected)],
	])('asks for the files of a photo %s after the step that removes its record', async (_who, save) => {
		const made = build({ review: { ...review, status: 'approved', imageAssetIds: ['m2'] } });
		const [thumb, original] = [derivative('review_thumb'), 'media/m2/original.jpg'];
		const photo = asset({ id: 'm2', purpose: 'review', originalStorageKey: original, derivatives: [thumb] });
		made.assets.findManyByIds.mockResolvedValue([photo]);
		const files = { keys: [original, thumb.storageKey], urls: [`https://cdn.test/${thumb.storageKey}`] };
		made.queue.enqueue.mockRejectedValueOnce(new Error('Redis is away'));
		made.reviews.recomputeAggregate.mockImplementationOnce(async () => {
			// Still in the step: written down, and the queue has not been asked.
			expect([...made.follows.waiting.rows.values()]).toMatchObject([{ kind: 'media_job', files }]);
			expect(made.queue.enqueue).not.toHaveBeenCalled();
			return {} as never;
		});
		await save(made);
		expect(made.assets.hardDelete).toHaveBeenCalledExactlyOnceWith('m2');
		expect(made.queue.enqueue).toHaveBeenCalledExactlyOnceWith(withItsRow({ type: 'delete-objects', ...files }));
		// The queue didn't take it: it waits, and the edit is saved.
		expect(made.follows.waiting.rows.size).toBe(1);
	});

	it('refuses a new photo it cannot attach, and an edit that vanished', async () => {
		const edit = { rating: 3, title: null, body: 'B', imageAssetIds: ['m1', 'new'] };
		expect((await statusOf(build().service.update('c1', 'r1', edit))).status).toBe(422);
		const vanished = build({ transactional: false });
		vanished.reviews.updateByAuthor.mockResolvedValue(null as never);
		await expect(vanished.service.update('c1', 'r1', { ...edit, imageAssetIds: ['m1'] })).rejects.toMatchObject({
			response: { issues: [{ code: 'review_not_found' }] },
		});
		expect(vanished.reviews.recomputeAggregate).not.toHaveBeenCalled();
	});

	it('refuses an unknown review, or one that vanished mid-way', async () => {
		await expect(
			build({ review: null }).service.moderate('a1', 'r1', { decision: 'approve' } as never),
		).rejects.toMatchObject({ response: { issues: [{ code: 'review_not_found' }] } });
		const vanished = build({ moderated: null });
		await expect(vanished.service.moderate('a1', 'r1', { decision: 'approve' } as never)).rejects.toMatchObject({
			response: { issues: [{ code: 'review_not_found' }] },
		});
		expect(vanished.reviews.recomputeAggregate).not.toHaveBeenCalled();
		// Deleted between the two readings: there is nothing left of it to refuse, and no photo is touched.
		const deleted = build({ moderated: null });
		deleted.reviews.findById.mockResolvedValueOnce(review).mockResolvedValue(null);
		await expect(deleted.service.moderate('a1', 'r1', { decision: 'reject' } as never)).rejects.toMatchObject({
			response: { issues: [{ code: 'review_not_found' }] },
		});
		expect(deleted.assets.findManyByIds).toHaveBeenCalledExactlyOnceWith([]);
	});
});

describe('ContentBlocksService', () => {
	const banner = (overrides: Record<string, unknown> = {}) => ({
		id: 'm1',
		purpose: 'banner',
		visibility: 'public',
		width: 100,
		height: 50,
		deletedAt: null,
		processing: { state: 'ready' },
		text: { alt: {}, title: {}, caption: {} },
		derivatives: [derivative('banner')],
		dominantColor: null,
		thumbHash: null,
		...overrides,
	});
	const input = (overrides: Record<string, unknown> = {}) =>
		({
			ownerType: 'home',
			ownerId: null,
			position: 'hero',
			slot: 'main',
			images: { desktop: 'm1', tablet: null, phone: null },
			containsText: false,
			localeImages: {},
			heading: {},
			subheading: {},
			ctaLabel: {},
			link: null,
			alt: { en: 'A', bn: 'B' },
			status: 'draft',
			startsAt: null,
			endsAt: null,
			expectedUpdatedAt: null,
			...overrides,
		}) as never;
	const build = (found: unknown[] = [banner()], existing: unknown = null) => {
		const blocks = {
			list: vi.fn(async () => ['block']),
			findByKey: vi.fn(async () => existing),
			save: vi.fn(async (block: object) => ({ ...block, updatedAt: '2027-01-02T04:30:00.000Z' })),
			deleteByKey: vi.fn(async () => {}),
			listLive: vi.fn(async () => [] as unknown[]),
		};
		const assets = { findManyByIds: vi.fn(async () => found), restore: vi.fn(async () => {}) };
		const settings = { get: vi.fn(async () => null as unknown), set: vi.fn(async () => {}) };
		const storage = { getUrl: (key: string) => `https://cdn.test/${key}` };
		const service = new ContentBlocksService(
			blocks as never,
			assets as never,
			settings as never,
			storage as never,
			LanguageStore.fixed(['en', 'bn']),
		);
		return { service, blocks, assets, settings };
	};

	it('lists by owner', async () => {
		expect(await build().service.list({ ownerType: 'home' } as never)).toEqual(['block']);
	});

	it.each([
		['missing', []],
		['deleted but not by the banner rule', [banner({ purpose: 'product' })]],
		['not ready', [banner({ processing: { state: 'queued' } })]],
		['deleted', [banner({ deletedAt: 'x' })]],
	])('refuses an image that is %s', async (_label, found) => {
		expect((await statusOf(build(found).service.upsert(input(), null))).status).toBe(422);
	});

	it('takes a photo given a banner version later, whatever it was first uploaded for (media step 4d)', async () => {
		const version = (profileKey: string) => ({
			id: `${profileKey}.as_is`,
			profileKey,
			profileVersion: 1,
			fill: 'as_is',
			state: 'ready',
			createdAt: '2026-11-16T00:00:00.000Z',
		});
		const reused = banner({ purpose: 'product', versions: [version('product_3x4'), version('banner_keep_shape')] });
		await expect(build([reused]).service.upsert(input(), null)).resolves.toMatchObject({ key: expect.any(String) });
		const plain = banner({ purpose: 'product', versions: [version('product_3x4')] });
		expect((await statusOf(build([plain]).service.upsert(input(), null))).status).toBe(422);
	});

	it('needs alt text in every language to go live', async () => {
		const refused = await statusOf(
			build().service.upsert(input({ status: 'active', alt: { en: 'A', bn: ' ' } }), null),
		);
		expect(refused).toMatchObject({
			status: 422,
			body: {
				issues: [{ code: 'alt_missing', message: 'Add alt text for: বাংলা.', params: { languages: 'বাংলা' } }],
			},
		});
		await expect(build().service.upsert(input({ status: 'active' }), null)).resolves.toMatchObject({
			key: expect.any(String),
		});
		expect(await statusOf(build().service.upsert(input({ status: 'active', alt: {} }), null))).toMatchObject({
			status: 422,
			body: { issues: [{ code: 'alt_missing', params: { languages: 'English, বাংলা' } }] },
		});
	});

	it('keeps the version each picture was chosen with, for its own pictures only (R4-1, step 4d)', async () => {
		const { service, blocks } = build([banner()]);
		const saved = await service.upsert(
			input({ imageVersions: { m1: 'banner_keep_shape.as_is', other: 'x.y' } }),
			null,
		);
		expect(saved.imageVersions).toEqual({ m1: 'banner_keep_shape.as_is' });
		expect(blocks.save).toHaveBeenCalledWith(
			expect.objectContaining({ imageVersions: { m1: 'banner_keep_shape.as_is' } }),
			undefined,
		);
	});

	it('keeps the id of the block it replaces', async () => {
		const saved = await build([banner()], { id: 'cbk_old' }).service.upsert(input(), null);
		expect(saved.id).toBe('cbk_old');
		expect((await build().service.upsert(input(), null)).id).toMatch(/^cbk_/);
	});

	it('refuses a form filled from an older banner, or from a slot that had none yet, and answers with the new copy', async () => {
		const at = '2027-01-01T04:30:00.000Z';
		const { service, blocks } = build([banner()], { id: 'cbk_old', updatedAt: at });
		const older = { status: 409, body: { issues: [{ path: 'expectedUpdatedAt', code: 'stale_revision' }] } };
		for (const expectedUpdatedAt of [null, '2026-12-31T04:30:00.000Z'])
			expect(await statusOf(service.upsert(input({ expectedUpdatedAt }), null))).toMatchObject(older);
		expect(blocks.save).not.toHaveBeenCalled();
		const saved = await service.upsert(input({ expectedUpdatedAt: at }), null);
		expect(saved).toMatchObject({ id: 'cbk_old', updatedAt: '2027-01-02T04:30:00.000Z' });
		expect(saved).not.toHaveProperty('expectedUpdatedAt');
	});

	it('removes, and refuses a stranger', async () => {
		await expect(build().service.remove('k', null)).rejects.toMatchObject({
			response: { issues: [{ code: 'banner_not_found' }] },
		});
		const { service, blocks } = build([], { id: 'x' });
		await service.remove('k', null);
		expect(blocks.deleteByKey).toHaveBeenCalledWith('k', undefined);
	});

	it('reads and sets the hero layout', async () => {
		const { service, settings } = build();
		expect(await service.heroLayout()).toBe('hero_full');
		settings.get.mockResolvedValue({ heroLayout: 'hero_split' });
		expect(await service.heroLayout()).toBe('hero_split');
		expect(await service.setHeroLayout('hero_full' as never, null)).toBe('hero_full');
		expect(settings.set).toHaveBeenCalledWith('storefront.home', { heroLayout: 'hero_full' }, undefined);
	});

	const block = (overrides: Record<string, unknown> = {}) => ({
		key: 'k',
		position: 'hero',
		slot: 'main',
		containsText: false,
		images: { desktop: 'm1', tablet: 'm1', phone: null },
		localeImages: {},
		heading: { en: 'H', bn: 'T' },
		subheading: { en: 'S' },
		ctaLabel: {},
		link: null,
		alt: { en: 'A', bn: 'B' },
		...overrides,
	});

	it('resolves live banners for a language, with fallbacks', async () => {
		const { service, blocks } = build();
		blocks.listLive.mockResolvedValue([block()]);
		const response = await service.storefront({ ownerType: 'home', locale: 'bn' } as never);
		expect(response.heroLayout).toBe('hero_full');
		expect(response.banners[0]).toMatchObject({ heading: 'T', subheading: 'S', ctaLabel: null, alt: 'B' });
		expect(response.banners[0]?.images.tablet).not.toBeNull();
		expect(response.banners[0]?.images.phone).toBeNull();
		expect(blocks.listLive).toHaveBeenCalledWith(expect.objectContaining({ ownerId: null }));
	});

	it('drops a banner with no desktop image, and uses the English alt', async () => {
		const { service, blocks } = build();
		blocks.listLive.mockResolvedValue([
			block({ images: { desktop: 'gone', tablet: null, phone: null } }),
			block({ alt: { en: 'A' }, key: 'k2' }),
			block({ alt: {}, key: 'k3' }),
		]);
		const response = await service.storefront({ ownerType: 'category', ownerId: 'c1', locale: 'bn' } as never);
		expect(response.banners.map((row) => row.alt)).toEqual(['A', '']);
	});

	it('uses the art for the language and drops live text when the art carries it', async () => {
		const { service, blocks } = build([banner(), banner({ id: 'm2' })]);
		blocks.listLive.mockResolvedValue([
			block({ containsText: true, localeImages: { bn: { desktop: 'm2', tablet: null, phone: null } } }),
		]);
		const bn = await service.storefront({ ownerType: 'home', locale: 'bn' } as never);
		expect(bn.banners[0]).toMatchObject({ heading: null, subheading: null });
		expect(bn.banners[0]?.images.desktop.assetId).toBe('m2');
		const en = await service.storefront({ ownerType: 'home', locale: 'en' } as never);
		expect(en.banners[0]?.images.desktop.assetId).toBe('m1');
	});
});

describe('YouTubeService', () => {
	const video = {
		videoId: 'dQw4w9WgXcQ',
		title: 'T',
		thumbnailUrl: 'u',
		publishedAt: 'p',
		kind: 'short',
		durationSeconds: 48,
	};
	const build = (stored: unknown = null, feed: unknown = null, getUrl = (key: string) => `cdn/${key}`) => {
		const youtube = { findVideo: vi.fn(async () => video as unknown) };
		const settings = {
			get: vi.fn(async (key: string) => (key === 'youtube' ? stored : feed)),
			set: vi.fn(async () => {}),
		};
		const queue = { enqueue: vi.fn(async () => {}) };
		return {
			service: new YouTubeService(youtube as never, settings as never, queue as never, { getUrl }),
			youtube,
			settings,
			queue,
		};
	};
	const stored = {
		channelHandle: '@a',
		channelId: 'UC',
		uploadsPlaylistId: 'UU',
		displayCount: 2,
		railPlacements: ['home'],
	};

	it('validates a pasted link', async () => {
		const { service, youtube } = build();
		expect(await service.validate('https://youtu.be/dQw4w9WgXcQ')).toEqual({
			videoId: 'dQw4w9WgXcQ',
			title: 'T',
			thumbnailUrl: 'u',
			kind: 'short',
			durationSeconds: 48,
			publishedAt: 'p',
		});
		expect((await statusOf(service.validate('not a link at all'))).status).toBe(422);
		youtube.findVideo.mockResolvedValue(null);
		expect((await statusOf(service.validate('dQw4w9WgXcQ'))).status).toBe(404);
	});

	it('reads defaults, and forgets the playlist when the handle changes', async () => {
		expect((await build().service.getSettings()).channelHandle).toBe('@SahaTextile');
		const { service } = build(stored);
		expect(await service.updateSettings({ channelHandle: '@b' } as never, null)).toMatchObject({
			channelId: null,
			uploadsPlaylistId: null,
		});
		expect(await service.updateSettings({ channelHandle: '@a', displayCount: 3 } as never, null)).toMatchObject({
			channelId: 'UC',
			displayCount: 3,
		});
		expect((await service.updateSettings({ displayCount: 4 } as never, null)).uploadsPlaylistId).toBe('UU');
	});

	it('serves the rail only where it is switched on, and cut to the display count', async () => {
		expect(await build(stored).service.rail('product')).toEqual({ videos: [] });
		expect(await build(stored).service.rail('home')).toEqual({ videos: [] });
		// A saved address from another bucket (a copied database) is never shown: the key decides.
		const feedVideo = (id: string, posterKey: string | null = null) => ({
			videoId: id,
			thumbnailUrl: `yt/${id}`,
			posterUrl: posterKey ? `https://other.test/${posterKey}` : null,
			posterKey,
		});
		const feed = { videos: [feedVideo('a', 'youtube/a.webp'), feedVideo('b'), feedVideo('c')] };
		const { service } = build(stored, feed);
		expect((await service.rail('home')).videos.map((row) => [row.thumbnailUrl, row.posterUrl])).toEqual([
			['cdn/youtube/a.webp', 'cdn/youtube/a.webp'],
			['yt/b', null],
		]);
		// No storage settings on this server: YouTube's own picture.
		const bare = build(stored, feed, () => {
			throw new Error('storage is not configured');
		}).service;
		expect((await bare.rail('home')).videos.map((row) => [row.thumbnailUrl, row.posterUrl])).toEqual([
			['yt/a', null],
			['yt/b', null],
		]);
	});

	it('tells admin when the cache was filled, how much it holds and the last error', async () => {
		expect(await build(stored).service.status()).toEqual({
			fetchedAt: null,
			lastAttemptAt: null,
			lastError: null,
			videos: 0,
			shorts: 0,
		});
		const feed = { videos: [{}, {}], shorts: [{}], fetchedAt: 'f', lastAttemptAt: 'a', lastError: 'HTTP 403' };
		expect(await build(stored, feed).service.status()).toEqual({
			fetchedAt: 'f',
			lastAttemptAt: 'a',
			lastError: 'HTTP 403',
			videos: 2,
			shorts: 1,
		});
	});

	it('queues the refresh when admin asks for it now', async () => {
		const { service, queue } = build(stored);
		await service.refreshNow();
		expect(queue.enqueue).toHaveBeenCalledWith({ type: 'youtube-refresh' });
	});

	it('serves /videos: every cached video and Short, our poster first, and the channel page', async () => {
		const empty = await build(stored).service.videos();
		expect(empty).toEqual({ videos: [], shorts: [], channelUrl: 'https://www.youtube.com/@a' });
		const { service } = build(stored, {
			videos: [{ videoId: 'v', thumbnailUrl: 'yt/v', posterUrl: null, posterKey: null }],
			shorts: [
				{ videoId: 's', thumbnailUrl: 'yt/s', posterUrl: 'https://other.test/s.webp', posterKey: 's.webp' },
			],
		});
		const page = await service.videos();
		expect(page.videos[0]?.thumbnailUrl).toBe('yt/v');
		expect(page.shorts[0]?.thumbnailUrl).toBe('cdn/s.webp');
		expect((await build(null, { videos: [] }).service.videos()).shorts).toEqual([]);
	});
});

describe('media controllers', () => {
	const principal = { userId: 'a1' } as never;

	it('hands library work to the service as the signed-in operator', async () => {
		const media = {
			library: vi.fn(async () => 'library'),
			listRoles: vi.fn(async () => 'roles'),
			updateRole: vi.fn(async () => 'role'),
			presign: vi.fn(async () => 'signed'),
			finalize: vi.fn(async () => 'final'),
			status: vi.fn(async () => 'status'),
			get: vi.fn(async () => 'item'),
			updateText: vi.fn(async () => 'text'),
			reprocess: vi.fn(async () => 'again'),
			remove: vi.fn(async () => undefined),
		};
		const controller = new AdminMediaController(media as never);
		expect(await controller.list({} as never)).toBe('library');
		expect(await controller.roles()).toBe('roles');
		expect(await controller.updateRole(principal, 'card', {} as never)).toBe('role');
		expect(await controller.presign(principal, {} as never)).toBe('signed');
		expect(media.presign).toHaveBeenCalledWith({ type: 'admin', id: 'a1' }, {});
		expect(await controller.finalize(principal, 'm')).toBe('final');
		expect(await controller.status(principal, 'm')).toBe('status');
		expect(await controller.get('m')).toBe('item');
		expect(await controller.updateText(principal, 'm', {} as never)).toBe('text');
		expect(await controller.reprocess(principal, 'm')).toBe('again');
		await controller.remove(principal, 'm');
		expect(media.remove).toHaveBeenCalledWith('a1', 'm');
	});

	it('hands banner and video work to the services', async () => {
		const blocks = {
			list: vi.fn(async () => 'blocks'),
			upsert: vi.fn(async () => 'saved'),
			remove: vi.fn(async () => undefined),
			heroLayout: vi.fn(async () => 'hero_full'),
			setHeroLayout: vi.fn(async () => 'hero_split'),
		};
		const youtube = {
			validate: vi.fn(async () => 'valid'),
			status: vi.fn(async () => 'status'),
			refreshNow: vi.fn(async () => undefined),
		};
		const brand = {
			adminView: vi.fn(async () => 'kit'),
			save: vi.fn(async () => 'kept'),
			uploadLoaderFile: vi.fn(async () => 'file'),
		};
		const controller = new AdminContentController(blocks as never, youtube as never, brand as never);
		expect(await controller.brandKit()).toBe('kit');
		// Each save says who made it, for the edit log; nobody signed in is null.
		expect(await controller.saveBrandKit({} as never, principal)).toBe('kept');
		expect(brand.save).toHaveBeenCalledWith({}, 'a1');
		expect(await controller.uploadBrandLoaderFile({ type: 'image/webp', data: 'AA==' })).toBe('file');
		expect(brand.uploadLoaderFile).toHaveBeenCalledWith({ type: 'image/webp', data: 'AA==' });
		expect(await controller.list({} as never)).toBe('blocks');
		expect(await controller.save({} as never)).toBe('saved');
		expect(blocks.upsert).toHaveBeenCalledWith({}, null);
		await controller.remove('k', principal);
		expect(blocks.remove).toHaveBeenCalledWith('k', 'a1');
		expect(await controller.heroLayout()).toEqual({ heroLayout: 'hero_full' });
		expect(await controller.setHeroLayout({ heroLayout: 'hero_split' } as never, principal)).toEqual({
			heroLayout: 'hero_split',
		});
		expect(blocks.setHeroLayout).toHaveBeenCalledWith('hero_split', 'a1');
		expect(await controller.validate({ input: 'x' } as never)).toBe('valid');
		expect(await controller.status()).toBe('status');
		await controller.refresh();
		expect(youtube.refreshNow).toHaveBeenCalledOnce();
	});

	it('looks an app up in its store, and says so when the store does not answer', async () => {
		const controller = new AdminContentController({} as never, {} as never, {} as never);
		const link = { store: 'android', url: 'https://play.google.com/store/apps/details?id=com.shop.app' } as const;
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockResolvedValueOnce(new Response('<title>Saha Textile - Apps on Google Play</title>'))
				.mockRejectedValueOnce(new Error('offline')),
		);
		try {
			expect(await controller.checkBrandAppLink(link)).toEqual({ found: true, name: 'Saha Textile' });
			await expect(controller.checkBrandAppLink(link)).rejects.toMatchObject({
				status: 503,
				response: { issues: [{ code: 'app_store_unreachable', path: 'url' }] },
			});
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('hands review moderation to the service', async () => {
		const reviews = { adminList: vi.fn(async () => 'list'), moderate: vi.fn(async () => 'done') };
		const controller = new AdminReviewsController(reviews as never);
		expect(await controller.list({} as never)).toBe('list');
		expect(await controller.moderate(principal, 'r', {} as never)).toBe('done');
		expect(reviews.moderate).toHaveBeenCalledWith('a1', 'r', {});
	});

	it('serves public media reads', async () => {
		const controller = new StorefrontMediaController(
			{ uploadRules: () => 'rules' } as never,
			{ storefront: async () => 'banners' } as never,
			{ rail: async () => 'rail', videos: async () => 'videos' } as never,
			{ storefront: async () => 'brand' } as never,
		);
		expect(await controller.brandKit()).toBe('brand');
		expect(controller.rules()).toBe('rules');
		expect(await controller.banners({} as never)).toBe('banners');
		expect(await controller.rail({ placement: 'home' } as never)).toBe('rail');
		expect(await controller.videos()).toBe('videos');
	});

	it('uses the session as the review owner, and refuses a guest', async () => {
		const media = { finalize: vi.fn(async () => 'final'), status: vi.fn(async () => 'status') };
		const reviews = {
			presignPhoto: vi.fn(async () => 'signed'),
			submit: vi.fn(async () => 'saved'),
			mine: vi.fn(async () => 'mine'),
			update: vi.fn(async () => 'edited'),
		};
		const controller = new StorefrontReviewsController(media as never, reviews as never);
		expect(await controller.mine({ userId: 'c1' } as never, { productId: 'p1' })).toBe('mine');
		expect(reviews.mine).toHaveBeenCalledWith('c1', 'p1');
		expect(await controller.update({ userId: 'c1' } as never, 'r1', {} as never)).toBe('edited');
		expect(reviews.update).toHaveBeenCalledWith('c1', 'r1', {});
		expect(() => controller.mine(undefined, { productId: 'p1' })).toThrow(UnauthorizedException);
		const shopper = { userId: 'c1' } as never;
		expect(await controller.presign(shopper, {} as never)).toBe('signed');
		expect(await controller.finalize(shopper, 'm')).toBe('final');
		expect(media.finalize).toHaveBeenCalledWith({ type: 'customer', id: 'c1' }, 'm');
		expect(await controller.status(shopper, 'm')).toBe('status');
		expect(await controller.submit(shopper, {} as never)).toBe('saved');
		expect(() => controller.submit(undefined, {} as never)).toThrow(UnauthorizedException);
	});
});

describe('CatalogReviewsController', () => {
	it('hands the public read to the service', async () => {
		const reviews = { publicList: vi.fn(async () => 'page') };
		const controller = new CatalogReviewsController(reviews as never);
		expect(await controller.list({ productSlug: 'red', page: 1, pageSize: 10 })).toBe('page');
	});
});
