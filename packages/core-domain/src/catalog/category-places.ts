import type { Category } from '@saha-textile/contracts';

/** Where a category stands: the categories above it from the top down, the same line with itself last, and how deep. */
export type CategoryPlace = Pick<Category, 'id' | 'ancestors' | 'path' | 'depth'>;

export interface CategoryPlaces {
	/** The place of every category, by its id. One in or under a circle has none. */
	places: ReadonlyMap<string, CategoryPlace>;
	/** Categories that stand under one another, each circle once, from one of them up to the one under it. */
	circles: string[][];
	/** Categories whose own parent is not there; their line starts with themselves. */
	parentGone: string[];
}

/**
 * Works out where every category stands from its parent alone. `ancestors`, `path` and `depth` are copies of what the
 * parents say, kept on each category so a price or a delivery charge finds its line in one read. This is the one place
 * they are worked out: a category's save follows it for itself and every category under it in the same transaction, and
 * a release step puts right what an older save left behind.
 */
export function categoryPlaces(categories: ReadonlyArray<Pick<Category, 'id' | 'parentId'>>): CategoryPlaces {
	const parentOf = new Map(categories.map((row) => [row.id, row.parentId]));
	const places = new Map<string, CategoryPlace>();
	const circles: string[][] = [];
	for (const { id } of categories) {
		const line: string[] = [];
		let next: string | null | undefined = id;
		while (next && parentOf.has(next) && !line.includes(next)) {
			line.push(next);
			next = parentOf.get(next);
		}
		if (next && line.includes(next)) {
			// Back at itself: in a circle. Back at another: only under one.
			if (next === id && !circles.some((circle) => circle.includes(id))) circles.push(line);
			continue;
		}
		const path = line.reverse();
		places.set(id, { id, ancestors: path.slice(0, -1), path, depth: path.length - 1 });
	}
	return {
		places,
		circles,
		parentGone: categories.flatMap((row) => (row.parentId && !parentOf.has(row.parentId) ? [row.id] : [])),
	};
}

const sameLine = (a: readonly string[], b: readonly string[]): boolean =>
	a.length === b.length && a.every((id, index) => id === b[index]);

/** The places of the categories whose stored copy says something else than their parents do. */
export function placesToCorrect(
	categories: readonly CategoryPlace[],
	places: ReadonlyMap<string, CategoryPlace>,
): CategoryPlace[] {
	return categories.flatMap((row) => {
		const place = places.get(row.id);
		const right =
			!place ||
			(row.depth === place.depth && sameLine(row.ancestors, place.ancestors) && sameLine(row.path, place.path));
		return right ? [] : [place];
	});
}
