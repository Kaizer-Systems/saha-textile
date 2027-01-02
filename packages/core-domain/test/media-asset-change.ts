import type { MediaAsset } from '@saha-textile/contracts';

import type { MediaAssetChange } from '../src/index';

/** A picture after one step's own fields are written on it, as the repository writes them. */
export const withChange = (row: MediaAsset, { processing, text, ...fields }: MediaAssetChange): MediaAsset => ({
	...row,
	...fields,
	processing: { ...row.processing, ...processing },
	text: { ...row.text, ...text },
});
