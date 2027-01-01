import type { ResolvedBundle } from './bundle-reader';

/** One photo of a set, and the piece it is taken from (null for the set's own styled photo). */
export interface BundlePhoto {
	assetId: string;
	fromKey: string | null;
}

/** The photos a set shows: the styled photo first, then each level's included pieces' main photos, in level order (A5). */
export function bundlePhotos(resolved: Pick<ResolvedBundle, 'bundle' | 'levels'>): BundlePhoto[] {
	const out: BundlePhoto[] = [];
	const styled = resolved.bundle.styledPhoto?.assetId;
	if (styled) out.push({ assetId: styled, fromKey: null });
	for (const level of resolved.levels) {
		for (const item of level.items.slice(0, level.take)) {
			if (!item.imageAssetId || out.some((row) => row.assetId === item.imageAssetId)) continue;
			out.push({ assetId: item.imageAssetId, fromKey: item.key });
		}
	}
	return out;
}
