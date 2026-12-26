import type { ProductTagChange } from '@saha-textile/contracts';

/**
 * What was put on and what was taken off between the tags a form opened with and the ones it holds now. A save sends
 * this and never the whole list, so a tag someone else put on the product meanwhile stays, and one they took off does
 * not come back.
 */
export const tagChange = (before: readonly string[], now: readonly string[]): ProductTagChange => ({
	putOn: now.filter((id) => !before.includes(id)),
	takeOff: before.filter((id) => !now.includes(id)),
});

/** Tags as they stand, with a change made earlier laid on them: a draft of changes opened again. */
export const withTagChange = (tags: readonly string[], change: ProductTagChange): string[] => [
	...tags.filter((id) => !change.takeOff.includes(id)),
	...change.putOn.filter((id) => !tags.includes(id)),
];
