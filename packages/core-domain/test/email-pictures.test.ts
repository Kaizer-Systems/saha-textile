import { describe, expect, it } from 'vitest';

import {
	derivativeStorageKey,
	emailPictureCutoff,
	emailPictureUrl,
	emailPicturesLeaving,
	isEmailPictureKey,
	keptAfterReplace,
	publicKeys,
	remakePhotosStoppedAtFirstHome,
	storedKeys,
} from '../src/index';

import type { ImageDerivative, MediaAsset } from '@saha-textile/contracts';

/** Email pictures are kept for good (Media brief R4-3, R6-1; media step 3f). */
const file = (storageKey: string, role: string, versionId: string | null = null): ImageDerivative => ({
	role,
	storageKey,
	width: 300,
	height: 400,
	byteSize: 20_000,
	format: role === 'email_thumb' ? 'image/jpeg' : 'image/webp',
	roleVersion: 1,
	versionId,
});
const EMAIL_NEW = 'media/email/med_e/red-banarasi-300w-1f3a9c2e.jpg';
const EMAIL_OLD = 'media/med_e/red-banarasi-email-thumb-300w-0a1b2c3d.jpg';
const CARD = 'media/med_e/product-3x4-white/red-banarasi-card-400w-9f8e7d6c.webp';
const photo = {
	id: 'med_e',
	kind: 'image',
	visibility: 'public',
	originalStorageKey: 'media/med_e/original.jpg',
	derivatives: [
		file(EMAIL_NEW, 'email_thumb'),
		file(EMAIL_OLD, 'email_thumb'),
		file(CARD, 'card', 'product_3x4.white'),
	],
	renditions: [],
	hlsPlaylistKey: null,
	keptFiles: [],
	replacing: null,
} as unknown as MediaAsset;

describe('email pictures (media step 3f)', () => {
	it('are written under their own prefix', () => {
		expect(
			derivativeStorageKey({
				assetId: 'med_e',
				slug: 'red-banarasi',
				role: 'email_thumb',
				width: 300,
				sha256: '1f3a9c2e00',
				format: 'image/jpeg',
			}),
		).toBe(EMAIL_NEW);
		expect(
			derivativeStorageKey({
				assetId: 'med_e',
				slug: 'red-banarasi',
				role: 'share',
				width: 1200,
				sha256: '1f3a9c2e00',
				format: 'image/jpeg',
			}),
		).toBe('media/med_e/red-banarasi-share-1200w-1f3a9c2e.jpg');
	});

	it('are known by that prefix, or by their role in an older name', () => {
		expect(isEmailPictureKey(EMAIL_NEW)).toBe(true);
		expect(isEmailPictureKey(EMAIL_OLD)).toBe(true);
		expect(isEmailPictureKey(CARD)).toBe(false);
		expect(isEmailPictureKey('media/med_e/original.jpg')).toBe(false);
	});

	it('are never deleted with the photo, never cleared from the CDN with it, and never kept-then-swept after a Replace', () => {
		expect(storedKeys(photo)).toEqual(['media/med_e/original.jpg', CARD]);
		expect(publicKeys(photo)).toEqual([CARD]);
		const kept = keptAfterReplace(
			photo,
			{ derivatives: [], originalStorageKey: 'media/med_e/original-2.jpg' },
			new Date(),
		);
		expect(kept?.keys).toEqual([CARD, 'media/med_e/original.jpg']);
	});

	it('are recorded when they leave their photo: all of them when it is deleted, the old ones when it is replaced', () => {
		const now = new Date('2026-11-16T10:00:00.000Z');
		const named = { ...photo, displayName: 'Red Banarasi.jpg', slug: 'red-banarasi' };
		expect(emailPicturesLeaving(named, new Set(), 'deleted', now, 'adm_1')).toEqual([
			expect.objectContaining({
				key: EMAIL_NEW,
				assetId: 'med_e',
				photoName: 'Red Banarasi.jpg',
				why: 'deleted',
				goneBy: 'adm_1',
				width: 300,
				bytes: 20_000,
				sentCount: 0,
				lastSentAt: null,
			}),
			expect.objectContaining({ key: EMAIL_OLD, why: 'deleted' }),
		]);
		// A Replace that makes the same email picture again (same bytes, same address) leaves only the other one.
		expect(
			emailPicturesLeaving(named, new Set([EMAIL_NEW, CARD]), 'replaced', now, null).map((row) => row.key),
		).toEqual([EMAIL_OLD]);
	});

	it('are filtered by when they were last sent', () => {
		const now = new Date('2026-11-16T10:00:00.000Z');
		expect(emailPictureCutoff('over_2y', now)).toBe('2024-11-16T10:00:00.000Z');
		expect(emailPictureCutoff('over_1y', now)).toBe('2025-11-16T10:00:00.000Z');
		// 29 February has no day a year back: its month's last one, not 1 March.
		expect(emailPictureCutoff('over_1y', new Date('2028-02-29T10:00:00.000Z'))).toBe('2027-02-28T10:00:00.000Z');
		// 01:30 on 1 March in India, still 29 February in UTC.
		expect(emailPictureCutoff('over_2y', new Date('2028-02-29T20:00:00.000Z'))).toBe('2026-02-28T20:00:00.000Z');
	});

	it('give an email its photo: the largest email picture, else a card picture, else nothing', () => {
		const url = (key: string) => `https://cdn.example/${key}`;
		const shown = {
			...photo,
			width: 1200,
			height: 1600,
			text: { alt: {} },
			derivatives: [
				{ ...file('email/med_e/red-150w-aaaaaaaa.jpg', 'email_thumb'), width: 150 },
				file(EMAIL_NEW, 'email_thumb'),
				file(CARD, 'card'),
			],
		} as unknown as MediaAsset;
		expect(emailPictureUrl(shown, url)).toBe(`https://cdn.example/${EMAIL_NEW}`);
		const cardOnly = { ...shown, derivatives: [file(CARD, 'card')] } as MediaAsset;
		expect(emailPictureUrl(cardOnly, url, null)).toBe(`https://cdn.example/${CARD}`);
		expect(emailPictureUrl({ ...shown, derivatives: [file('media/x/zoom.webp', 'zoom')] } as MediaAsset, url)).toBe(
			'',
		);
		// Not public, or not processed yet: nothing to show.
		expect(emailPictureUrl({ ...shown, visibility: 'private' } as MediaAsset, url)).toBe('');
	});
});

describe('photos that stopped at their first home', () => {
	it('are all sent to be made again, a batch after another', async () => {
		const ids = Array.from({ length: 1_000 }, (_, at) => `med_${String(at).padStart(4, '0')}`);
		const sent: unknown[] = [];
		const asked: Array<string | null> = [];
		const count = await remakePhotosStoppedAtFirstHome({
			stopped: async (after, limit) => {
				asked.push(after);
				return ids.filter((id) => after === null || id > after).slice(0, limit);
			},
			queue: { enqueue: async (job: unknown) => void sent.push(job) } as never,
		});
		expect(count).toBe(1_000);
		expect(sent).toHaveLength(1_000);
		expect(sent[0]).toEqual({ type: 'reprocess', assetId: 'med_0000', reason: 'primary' });
		expect(asked.length).toBeGreaterThan(1);
		expect(asked[0]).toBeNull();
	});

	it('sends nothing when none stopped', async () => {
		await expect(
			remakePhotosStoppedAtFirstHome({
				stopped: async () => [],
				queue: { enqueue: async () => undefined } as never,
			}),
		).resolves.toBe(0);
	});
});
