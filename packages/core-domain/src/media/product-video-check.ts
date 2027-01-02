import type { ProductRepository } from '../ports/catalog.repository';
import type { YouTubePort } from '../ports/youtube.port';

/** `videos.list` answers at most 50 ids per call (1 quota unit). */
const BATCH = 50;

/**
 * The weekly product-video check (video page brief, 2026-11-10). Asks YouTube about every
 * video on every product, 50 at a time. One it no longer plays gets `unavailableSince`, so the
 * product page hides it and admin shows it as gone; one that plays again is cleared. Only
 * the marks are written: whatever is saved to a product while YouTube answers stays.
 */
export const checkProductVideos = async (deps: {
	products: Pick<ProductRepository, 'listWithVideos' | 'markVideos'>;
	youtube: Pick<YouTubePort, 'describeVideos'>;
	now: () => Date;
}): Promise<{ checked: number; gone: number; back: number; products: number }> => {
	const products = await deps.products.listWithVideos();
	const ids = [...new Set(products.flatMap((product) => product.videos.map((video) => video.videoId)))];
	const playable = new Set<string>();
	for (let at = 0; at < ids.length; at += BATCH) {
		const found = await deps.youtube.describeVideos(ids.slice(at, at + BATCH));
		for (const video of found) playable.add(video.videoId);
	}
	const marks = products.flatMap((product) =>
		product.videos
			.filter((video) => playable.has(video.videoId) === Boolean(video.unavailableSince))
			.map(({ videoId }) => ({ productId: product.id, videoId, plays: playable.has(videoId) })),
	);
	const gone = marks.filter((mark) => !mark.plays);
	const back = marks.filter((mark) => mark.plays);
	const theirIds = (rows: typeof marks) => [...new Set(rows.map((mark) => mark.videoId))];
	if (gone.length > 0) await deps.products.markVideos(theirIds(gone), deps.now().toISOString());
	if (back.length > 0) await deps.products.markVideos(theirIds(back), null);
	return {
		checked: ids.length,
		gone: gone.length,
		back: back.length,
		products: new Set(marks.map((mark) => mark.productId)).size,
	};
};
