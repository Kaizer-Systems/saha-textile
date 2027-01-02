import type { MediaAsset } from '@saha-textile/contracts';
import type { MediaAssetChange, MediaAssetRepository } from '@saha-textile/core-domain';

const given = <T extends object>(part: T | undefined): Partial<T> =>
	Object.fromEntries(Object.entries(part ?? {}).filter(([, value]) => value !== undefined)) as Partial<T>;

/** The repository's `change` over a test's own pictures: only what is named is written, and only from the states given. */
export const changeIn =
	(pictures: Map<string, MediaAsset>): MediaAssetRepository['change'] =>
	async (id, { processing, text, ...fields }: MediaAssetChange, from) => {
		const row = pictures.get(id);
		if (!row || (from && !from.includes(row.processing.state))) return null;
		const next: MediaAsset = {
			...row,
			...given(fields),
			processing: { ...row.processing, ...given(processing) },
			text: { ...row.text, ...given(text) },
		};
		pictures.set(id, next);
		return next;
	};
