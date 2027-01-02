import { describe, expect, it, vi } from 'vitest';

import { copyYouTubePosters } from '../src/media/youtube-posters';
import { refreshYouTubeFeed } from '../src/media/youtube-feed';

const row = (videoId: string, kind: 'video' | 'short' = 'video', posterKey: string | null = null) => ({
	videoId,
	title: videoId,
	publishedAt: '2026-11-01T00:00:00.000Z',
	thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hq.jpg`,
	posterUrl: posterKey ? `https://cdn.test/${posterKey}` : null,
	posterKey,
	kind,
	durationSeconds: 60,
});

const setup = (feed: object | null, shaFor: (bytes: Uint8Array) => string = () => 'aaaaaaaa1111') => {
	let stored = feed;
	const settings = {
		get: vi.fn(async () => stored),
		set: vi.fn(async (_key: string, value: object) => {
			stored = value;
		}),
	};
	const deps = {
		youtube: {
			downloadThumbnail: vi.fn(async (id: string) => (id.startsWith('none') ? null : new Uint8Array([1]))),
		},
		codec: {
			render: vi.fn(async (bytes: Uint8Array, spec: { width: number; height: number | null }) => ({
				bytes,
				width: spec.width,
				height: spec.height ?? 0,
				sha256: shaFor(bytes),
			})),
		},
		storage: {
			upload: vi.fn(async () => ({}) as never),
			getUrl: (key: string) => `https://cdn.test/${key}`,
			deleteMany: vi.fn(async (_keys: readonly string[]) => undefined),
		},
		cdn: { purgeUrls: vi.fn(async (_urls: readonly string[]) => undefined) },
		settings: settings as never,
	};
	return {
		deps,
		settings,
		stored: () =>
			stored as { videos: ReturnType<typeof row>[]; shorts: ReturnType<typeof row>[]; retiredPosters: unknown[] },
	};
};

describe('copyYouTubePosters', () => {
	it('does nothing before the first refresh', async () => {
		const { deps } = setup(null);
		expect(await copyYouTubePosters(deps as never)).toEqual({ copied: 0, kept: 0, removed: 0 });
	});

	it('copies each poster at its shape under a fingerprinted key, once', async () => {
		const { deps, stored } = setup({
			videos: [row('vvvvvvvvvvv')],
			shorts: [row('sssssssssss', 'short')],
			retiredPosters: [],
		});
		expect(await copyYouTubePosters(deps as never)).toEqual({ copied: 2, kept: 0, removed: 0 });
		expect(deps.codec.render.mock.calls.map(([, spec]) => [spec.width, spec.height])).toEqual([
			[960, 540],
			[540, 960],
		]);
		expect(stored().videos[0]).toMatchObject({
			posterKey: 'youtube/vvvvvvvvvvv-aaaaaaaa.webp',
			posterUrl: 'https://cdn.test/youtube/vvvvvvvvvvv-aaaaaaaa.webp',
		});
		expect(deps.storage.upload).toHaveBeenCalledWith(
			expect.objectContaining({ contentType: 'image/webp', cacheControl: 'public, max-age=31536000, immutable' }),
		);
		// The next night the same pictures keep their keys and nothing is uploaded or deleted.
		deps.storage.upload.mockClear();
		expect(await copyYouTubePosters(deps as never)).toEqual({ copied: 0, kept: 2, removed: 0 });
		expect(deps.storage.upload).not.toHaveBeenCalled();
		expect(deps.storage.deleteMany).not.toHaveBeenCalled();
	});

	it('replaces a changed picture and deletes the old copy and the posters of videos that left', async () => {
		const { deps, stored } = setup(
			{
				videos: [row('vvvvvvvvvvv', 'video', 'youtube/vvvvvvvvvvv-oldoldol.webp')],
				shorts: [],
				retiredPosters: [{ key: 'youtube/gone-1.webp', url: 'https://cdn.test/youtube/gone-1.webp' }],
			},
			() => 'newnewne9999',
		);
		expect(await copyYouTubePosters(deps as never)).toEqual({ copied: 1, kept: 0, removed: 2 });
		expect(stored().videos[0]?.posterKey).toBe('youtube/vvvvvvvvvvv-newnewne.webp');
		expect(deps.storage.deleteMany).toHaveBeenCalledWith([
			'youtube/vvvvvvvvvvv-oldoldol.webp',
			'youtube/gone-1.webp',
		]);
		expect(deps.cdn.purgeUrls).toHaveBeenCalledWith([
			'https://cdn.test/youtube/vvvvvvvvvvv-oldoldol.webp',
			'https://cdn.test/youtube/gone-1.webp',
		]);
		expect(stored()).toMatchObject({ retiredPosters: [] });
	});

	it('while storage is away the old files stay on the list, and the next refresh leaves the one shown again', async () => {
		const back = 'youtube/vvvvvvvvvvv-aaaaaaaa.webp';
		const gone = 'youtube/gone-1.webp';
		const retired = [back, gone].map((key) => ({ key, url: `https://cdn.test/${key}` }));
		const { deps, settings, stored } = setup({ videos: [], shorts: [], retiredPosters: retired });
		deps.storage.deleteMany.mockRejectedValueOnce(new Error('storage is away'));
		await expect(copyYouTubePosters(deps as never)).rejects.toThrow('storage is away');
		expect(stored().retiredPosters).toEqual(retired);
		// The video is on the channel's list again the next night.
		await settings.set('youtube.feed', { ...stored(), videos: [row('vvvvvvvvvvv')] });
		expect(await copyYouTubePosters(deps as never)).toEqual({ copied: 1, kept: 0, removed: 1 });
		expect(deps.storage.deleteMany).toHaveBeenLastCalledWith([gone]);
		expect(stored()).toMatchObject({ videos: [{ posterKey: back }], retiredPosters: [] });
	});

	it("rewrites a copied feed's addresses from this bucket, and purges this bucket's address for old files", async () => {
		// A feed copied from another environment's database: same keys, the other bucket's addresses.
		const copied = (id: string, key: string) => ({
			...row(id, 'video', key),
			posterUrl: `https://other.test/${key}`,
		});
		const { deps, stored } = setup({
			videos: [
				copied('vvvvvvvvvvv', 'youtube/vvvvvvvvvvv-aaaaaaaa.webp'),
				copied('wwwwwwwwwww', 'youtube/wwwwwwwwwww-old.webp'),
			],
			shorts: [],
			retiredPosters: [{ key: 'youtube/gone-2.webp', url: 'https://other.test/youtube/gone-2.webp' }],
		});
		expect(await copyYouTubePosters(deps as never)).toEqual({ copied: 1, kept: 1, removed: 2 });
		expect(stored().videos.map((video) => video.posterUrl)).toEqual([
			'https://cdn.test/youtube/vvvvvvvvvvv-aaaaaaaa.webp',
			'https://cdn.test/youtube/wwwwwwwwwww-aaaaaaaa.webp',
		]);
		expect(deps.storage.deleteMany).toHaveBeenCalledWith(['youtube/wwwwwwwwwww-old.webp', 'youtube/gone-2.webp']);
		expect(deps.cdn.purgeUrls).toHaveBeenCalledWith([
			'https://cdn.test/youtube/wwwwwwwwwww-old.webp',
			'https://cdn.test/youtube/gone-2.webp',
		]);
	});

	it("keeps the old copy, or YouTube's picture, when a picture cannot be fetched or decoded", async () => {
		const { deps, stored } = setup({
			videos: [row('none-picture'), row('broken-pict', 'video', 'youtube/broken-pict-keep.webp')],
			shorts: [],
		});
		deps.codec.render.mockRejectedValueOnce(new Error('not an image'));
		expect(await copyYouTubePosters(deps as never)).toMatchObject({ copied: 0 });
		expect(stored().videos.map((video) => video.posterKey)).toEqual([null, 'youtube/broken-pict-keep.webp']);
		expect(deps.storage.deleteMany).not.toHaveBeenCalled();
	});
});

describe('refreshYouTubeFeed posters', () => {
	it('keeps the posters of videos that stay, and retires those of videos that leave', async () => {
		const set = vi.fn(async () => {});
		const before = {
			videos: [
				row('stayingvid1', 'video', 'youtube/stayingvid1-a.webp'),
				row('leavingvid1', 'video', 'youtube/leavingvid1-b.webp'),
				// Its key is enough: the poster step deletes by key and purges this bucket's address.
				{ ...row('leavingvid2', 'video', 'youtube/leavingvid2-c.webp'), posterUrl: null },
			],
			shorts: [],
			fetchedAt: null,
			retiredPosters: [],
		};
		const settings = {
			get: async (key: string) =>
				key === 'youtube.feed'
					? before
					: {
							channelHandle: '@a',
							channelId: 'UC',
							uploadsPlaylistId: 'UU',
							displayCount: 8,
							railPlacements: [],
						},
			set,
		};
		const youtube = {
			resolveChannel: vi.fn(),
			listPlaylistVideos: async () => [
				{ videoId: 'stayingvid1', title: 't', publishedAt: 'p', thumbnailUrl: 'u' },
			],
			describeVideos: async () => [
				{
					videoId: 'stayingvid1',
					title: 't',
					publishedAt: '2026-11-02T00:00:00.000Z',
					thumbnailUrl: 'u',
					kind: 'video' as const,
					durationSeconds: 60,
				},
			],
		};
		await refreshYouTubeFeed({
			settings: settings as never,
			youtube: youtube as never,
			now: () => new Date('2026-11-03T00:00:00.000Z'),
		});
		const feed = (
			set.mock.calls.at(-1) as unknown as [string, { videos: { posterKey: string }[]; retiredPosters: unknown[] }]
		)[1];
		expect(feed.videos[0]?.posterKey).toBe('youtube/stayingvid1-a.webp');
		expect(feed.retiredPosters).toEqual([
			{ key: 'youtube/leavingvid1-b.webp', url: 'https://cdn.test/youtube/leavingvid1-b.webp' },
			{ key: 'youtube/leavingvid2-c.webp', url: 'youtube/leavingvid2-c.webp' },
		]);
	});
});
