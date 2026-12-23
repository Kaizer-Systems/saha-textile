import type { RuleConditionGroup, RuleNode } from '@saha-textile/contracts';

import type { RuleFactValue } from './conditions';

/** Where the decision tree led for one line or cart: its result (null: nothing), the blocks taken, and why. */
export interface RuleWalk<R> {
	result: R | null;
	/** The blocks taken, outermost first (`then`, `otherwise` and band ids name the branch). */
	path: string[];
	/** The block that had no result, when `result` is null. */
	emptyAt: string;
	/** The innermost decision: the 1-based band taken, or an Otherwise; neither when an If's Then decided. */
	band: number | null;
	otherwise: boolean;
}

/** How a builder answers the tree's questions for the line or cart in hand. */
export interface RuleWalker<F extends string, V, B extends string> {
	holds(group: RuleConditionGroup<F, V>): boolean;
	bandValue(field: B): RuleFactValue;
}

/** Marks the walk's innermost decision, unless a deeper one already did. */
const decided = <R>(walked: RuleWalk<R>, mark: Partial<Pick<RuleWalk<R>, 'band' | 'otherwise'>>): RuleWalk<R> =>
	walked.band === null && !walked.otherwise ? { ...walked, ...mark } : walked;

/**
 * Follows the decision tree (the shared builder's If / Otherwise and Choose by value blocks): top to bottom, the first
 * branch that matches decides. A band runs from its From value up to, not including, its To value.
 */
export function walkRuleTree<F extends string, V, B extends string, R>(
	node: RuleNode<F, V, B, R> | null,
	walker: RuleWalker<F, V, B>,
	path: string[],
	parentId: string,
): RuleWalk<R> {
	if (node === null) return { result: null, path, emptyAt: parentId, band: null, otherwise: false };
	const here = [...path, node.id];
	switch (node.kind) {
		case 'result':
			return { result: node.result, path: here, emptyAt: node.id, band: null, otherwise: false };
		case 'if':
			return walker.holds(node.when)
				? walkRuleTree(node.then, walker, [...here, 'then'], `${node.id}:then`)
				: decided(walkRuleTree(node.otherwise, walker, [...here, 'otherwise'], `${node.id}:otherwise`), {
						otherwise: true,
					});
		case 'bands': {
			const value = node.field === null ? null : walker.bandValue(node.field);
			if (typeof value === 'number') {
				const index = node.bands.findIndex(
					(b) => (b.from === null || value >= b.from) && (b.to === null || value < b.to),
				);
				const band = node.bands[index];
				if (band)
					return decided(walkRuleTree(band.then, walker, [...here, band.id], band.id), { band: index + 1 });
			}
			return decided(walkRuleTree(node.otherwise, walker, [...here, 'otherwise'], `${node.id}:otherwise`), {
				otherwise: true,
			});
		}
	}
}
