import { BUNDLE_CATEGORY_MAX, BUNDLE_TAKE_MAX } from '@saha-textile/contracts/values';

import type { BundleLevel } from '@saha-textile/contracts';

/** A refusal as a word key and the limit its words name. */
export interface SetRefusal {
	key: string;
	params: Record<string, string>;
}

/** The most a number may be, for the words that name it: a request check sends its code and no figure. */
const MOST: Readonly<Record<string, number>> = {
	bundle_category_limit: BUNDLE_CATEGORY_MAX,
	bundle_take_range: BUNDLE_TAKE_MAX,
};

/**
 * What the save of a set refuses, in words: the codes of its request check (`bundle_…` in contracts'
 * `product-bundle.ts`). Null for any other message.
 */
export function setRefusalKey(message: string): SetRefusal | null {
	if (!/^bundle_[a-z_]+$/.test(message)) return null;
	const most = MOST[message];
	return { key: `prod_problem_${message}`, params: most === undefined ? {} : { max: String(most) } };
}

const whole = (value: number, most: number): boolean => Number.isInteger(value) && value >= 1 && value <= most;

/** The most a shopper may take from a level: what is picked for it, and never above the set's limit. */
export const mostTaken = ({ source, items }: BundleLevel): number =>
	source.kind === 'items' ? Math.min(Math.max(items.length, 1), BUNDLE_TAKE_MAX) : BUNDLE_TAKE_MAX;

/** Why the save would refuse how many the shopper takes from a level; null when it would not. */
export function takeRefusal({ source, items, take }: BundleLevel): SetRefusal | null {
	if (!whole(take, BUNDLE_TAKE_MAX)) return setRefusalKey('bundle_take_range');
	const over = source.kind === 'items' && items.length > 0 && take > items.length;
	return over ? setRefusalKey('bundle_takes_too_many') : null;
}

/** Why the save would refuse how many products a category fills a level with; null when it would not. */
export const categoryLimitRefusal = ({ source }: BundleLevel): SetRefusal | null =>
	source.kind === 'category' && !whole(source.limit, BUNDLE_CATEGORY_MAX)
		? setRefusalKey('bundle_category_limit')
		: null;
