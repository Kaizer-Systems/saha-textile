import type { RuleCondition, RuleConditionGroup, RuleNode, RuleOperator } from '@saha-textile/contracts';

import { ruleValueMatchesShape, ruleValueShape, type RuleFieldType } from './conditions';

/**
 * The shared rule builder's checks on a decision tree (decision S1): the same for shipping and commission. Errors block
 * "Save and make active"; a draft can still be saved. Each issue names the block it is about, so the builder can point
 * at it, and carries a code the admin translates. A builder adds the checks of its own results.
 */
export type RuleTreeIssueCode =
	| 'branch_no_result'
	| 'group_empty'
	| 'condition_incomplete'
	| 'condition_operator'
	| 'condition_value'
	| 'condition_impossible'
	| 'line_fact_needs_loop'
	| 'bands_field_missing'
	| 'bands_empty'
	| 'band_range'
	| 'bands_gap'
	| 'bands_overlap'
	| 'bands_uncovered'
	| 'bands_value_missing'
	| 'duplicate_block_id';

export interface RuleIssue<C extends string = string> {
	code: C;
	severity: 'error' | 'warning';
	/** The block the issue is about (a step, decision, band, condition, result or adjustment id). */
	blockId: string;
	/** The step it sits in; null for adjustments and whole-body issues. */
	stepId: string | null;
	params?: Record<string, string | number>;
}

/** What a builder gives the shared checks for one step. */
export interface RuleTreeChecks<F extends string, V, B extends string, R> {
	stepId: string;
	types: Readonly<Record<F, RuleFieldType>>;
	/** A field this step can't read (a line's fact in a whole-cart step). */
	outOfScope(field: F | B): boolean;
	/** Whether a field may have no value (a line without an MRP): such a line falls outside every band. */
	canBeEmpty(field: B): boolean;
	/** A condition that can never hold (a discount above 100 %, a backwards range). */
	impossible(type: RuleFieldType, op: RuleOperator, value: V, field: F): boolean;
	/** The builder's own checks of a result. */
	checkResult(result: R, blockId: string): void;
	seeId(id: string): void;
	issues: RuleIssue[];
}

/** Counts every block id; a builder reports the ones seen twice with `duplicateIds`. */
export function idCounter(): { seeId: (id: string) => void; duplicateIds: () => RuleIssue<'duplicate_block_id'>[] } {
	const ids = new Map<string, number>();
	return {
		seeId: (id) => {
			ids.set(id, (ids.get(id) ?? 0) + 1);
		},
		duplicateIds: () =>
			[...ids]
				.filter(([, count]) => count > 1)
				.map(([id]) => ({ code: 'duplicate_block_id', severity: 'error', blockId: id, stepId: null })),
	};
}

export function checkRuleNode<F extends string, V, B extends string, R>(
	node: RuleNode<F, V, B, R>,
	checks: RuleTreeChecks<F, V, B, R>,
): void {
	const { stepId, issues } = checks;
	checks.seeId(node.id);
	const child = (next: RuleNode<F, V, B, R> | null, branchId: string, which: string): void => {
		if (next === null)
			issues.push({
				code: 'branch_no_result',
				severity: 'error',
				blockId: branchId,
				stepId,
				params: { branch: which },
			});
		else checkRuleNode(next, checks);
	};
	switch (node.kind) {
		case 'result':
			checks.checkResult(node.result, node.id);
			return;
		case 'if':
			checkRuleGroup(node.when, checks, true);
			child(node.then, node.id, 'then');
			child(node.otherwise, node.id, 'otherwise');
			return;
		case 'bands': {
			if (node.field === null)
				issues.push({ code: 'bands_field_missing', severity: 'error', blockId: node.id, stepId });
			else if (checks.outOfScope(node.field)) {
				issues.push({
					code: 'line_fact_needs_loop',
					severity: 'error',
					blockId: node.id,
					stepId,
					params: { field: node.field },
				});
			}
			if (node.bands.length === 0)
				issues.push({ code: 'bands_empty', severity: 'error', blockId: node.id, stepId });
			for (const band of node.bands) {
				checks.seeId(band.id);
				if (band.from !== null && band.to !== null && band.from >= band.to) {
					issues.push({
						code: 'band_range',
						severity: 'error',
						blockId: band.id,
						stepId,
						params: { from: band.from, to: band.to },
					});
				}
				child(band.then, band.id, 'band');
			}
			const sorted = [...node.bands].sort((a, b) => (a.from ?? -Infinity) - (b.from ?? -Infinity));
			// Each band against the one before it (reduce hands both over as bands, never undefined).
			if (sorted.length > 0)
				sorted.reduce((prev, cur) => {
					const prevTo = prev.to ?? Infinity;
					const curFrom = cur.from ?? -Infinity;
					if (curFrom > prevTo)
						issues.push({
							code: 'bands_gap',
							severity: 'error',
							blockId: cur.id,
							stepId,
							params: { from: prevTo, to: curFrom },
						});
					if (curFrom < prevTo)
						issues.push({
							code: 'bands_overlap',
							severity: 'error',
							blockId: cur.id,
							stepId,
							params: { from: curFrom, to: prevTo },
						});
					return cur;
				});
			const first = sorted[0];
			const last = sorted[sorted.length - 1];
			// Where the bands stop short: below the first band's start (above 0), above the last band's end.
			const below = first !== undefined && first.from !== null && first.from > 0 ? first.from : null;
			const above = last !== undefined && last.to !== null ? last.to : null;
			if (node.otherwise === null && node.field !== null && checks.canBeEmpty(node.field)) {
				// Named before the values the bands stop short of: its Otherwise answers for those too.
				issues.push({
					code: 'bands_value_missing',
					severity: 'error',
					blockId: node.id,
					stepId,
					params: { field: node.field },
				});
			} else if ((below !== null || above !== null) && node.otherwise === null) {
				issues.push({
					code: 'bands_uncovered',
					severity: 'error',
					blockId: node.id,
					stepId,
					params: { below: below ?? -1, above: above ?? -1 },
				});
			}
			if (node.otherwise !== null) checkRuleNode(node.otherwise, checks);
			return;
		}
	}
}

function checkRuleGroup<F extends string, V, B extends string, R>(
	group: RuleConditionGroup<F, V>,
	checks: RuleTreeChecks<F, V, B, R>,
	top: boolean,
): void {
	checks.seeId(group.id);
	if (group.items.length === 0)
		checks.issues.push({
			code: 'group_empty',
			severity: 'error',
			blockId: group.id,
			stepId: checks.stepId,
			params: { top: top ? 1 : 0 },
		});
	for (const item of group.items) {
		if (item.kind === 'group') checkRuleGroup(item, checks, false);
		else checkRuleCondition(item, checks);
	}
}

function checkRuleCondition<F extends string, V, B extends string, R>(
	condition: RuleCondition<F, V>,
	checks: RuleTreeChecks<F, V, B, R>,
): void {
	const { stepId, issues } = checks;
	checks.seeId(condition.id);
	const { field, op, value } = condition;
	if (field === null || op === null || value === null) {
		issues.push({ code: 'condition_incomplete', severity: 'error', blockId: condition.id, stepId });
		return;
	}
	if (checks.outOfScope(field)) {
		issues.push({
			code: 'line_fact_needs_loop',
			severity: 'error',
			blockId: condition.id,
			stepId,
			params: { field },
		});
	}
	const type = checks.types[field];
	const shape = ruleValueShape(type, op);
	if (shape === null) {
		issues.push({
			code: 'condition_operator',
			severity: 'error',
			blockId: condition.id,
			stepId,
			params: { field, op },
		});
		return;
	}
	if (!ruleValueMatchesShape(value, shape)) {
		issues.push({
			code: 'condition_value',
			severity: 'error',
			blockId: condition.id,
			stepId,
			params: { field, op },
		});
		return;
	}
	if (checks.impossible(type, op, value, field)) {
		issues.push({
			code: 'condition_impossible',
			severity: 'error',
			blockId: condition.id,
			stepId,
			params: { field, op },
		});
	}
}

/**
 * Conditions on numbers that can never hold, the same for every builder: a backwards range, a percent above 100 or
 * below nothing, a count or amount below zero, a backwards date range. `counts` are the fields that count things (a
 * count can't be less than 1 and still be there).
 */
export function impossibleRuleCondition(
	type: RuleFieldType,
	op: RuleOperator,
	value: unknown,
	field: string,
	counts: ReadonlySet<string>,
): boolean {
	if (op === 'between') {
		const [lo, hi] = value as [number | string, number | string];
		if (lo > hi) return true;
		if (type === 'percent' && (lo as number) > 100) return true;
		return typeof hi === 'number' && hi < 0 && type !== 'pincode';
	}
	if (typeof value !== 'number') return false;
	if (type === 'percent') {
		if ((op === 'moreThan' && value >= 100) || (op === 'atLeast' && value > 100) || (op === 'is' && value > 100))
			return true;
		if ((op === 'lessThan' && value <= 0) || (op === 'atMost' && value < 0)) return true;
	}
	if (type === 'number' || type === 'money' || type === 'grams') {
		if ((op === 'lessThan' && value <= 0) || (op === 'atMost' && value < 0) || (op === 'is' && value < 0))
			return true;
		if (counts.has(field) && op === 'lessThan' && value <= 1) return true;
	}
	return false;
}
