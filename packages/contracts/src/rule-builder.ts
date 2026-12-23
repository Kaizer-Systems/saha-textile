import { z } from 'zod';

/**
 * The rule builder's blocks, shared by every builder that keeps its rules in the database (Salesman and commission
 * brief, decision S1, owner 23 Dec 2026: "the shipping rule builder, its blocks made into one shared builder that
 * shipping and commission both use"). A builder brings its own fields, values, band fields and results; the blocks
 * around them — a condition, an and / or group, If / Then / Otherwise, Choose by value with its bands, and the result a
 * branch ends in — are the same shapes for each, so the admin's srb- blocks and core-domain's walk and checks serve all
 * of them. These schemas are structural only: a draft may hold an empty field, a group with no items or a branch with
 * no result; whether a rule set can go live is each builder's own check in core-domain.
 */

/** Short id for a block, unique inside its rule set; errors and the builder point at it. */
export const RuleBlockId = z.string().regex(/^[a-z0-9-]{1,40}$/);

/** How a condition compares a field with its value; each field type allows some of them (core-domain). */
export const RuleOperator = z.enum([
	'is',
	'isNot',
	'isOneOf',
	'isNotOneOf',
	'moreThan',
	'atLeast',
	'lessThan',
	'atMost',
	'between',
	'startsWith',
]);
export type RuleOperator = z.infer<typeof RuleOperator>;

export interface RuleCondition<F extends string, V> {
	kind: 'condition';
	id: string;
	field: F | null;
	op: RuleOperator | null;
	value: V | null;
}

export interface RuleConditionGroup<F extends string, V> {
	kind: 'group';
	id: string;
	/** `all`: every item must hold (AND). `any`: one is enough (OR). */
	join: 'all' | 'any';
	items: Array<RuleCondition<F, V> | RuleConditionGroup<F, V>>;
}

export interface RuleResultNode<R> {
	kind: 'result';
	id: string;
	result: R;
}

export interface RuleIfNode<F extends string, V, B extends string, R> {
	kind: 'if';
	id: string;
	when: RuleConditionGroup<F, V>;
	then: RuleNode<F, V, B, R> | null;
	/** Empty: whatever the conditions don't match gets no result (a draft may stay so; going live can't). */
	otherwise: RuleNode<F, V, B, R> | null;
}

export interface RuleBand<F extends string, V, B extends string, R> {
	id: string;
	/** Inclusive lower bound; null = no lower bound. */
	from: number | null;
	/** Exclusive upper bound; null = no upper bound. */
	to: number | null;
	then: RuleNode<F, V, B, R> | null;
}

export interface RuleBandsNode<F extends string, V, B extends string, R> {
	kind: 'bands';
	id: string;
	field: B | null;
	bands: Array<RuleBand<F, V, B, R>>;
	otherwise: RuleNode<F, V, B, R> | null;
}

export type RuleNode<F extends string, V, B extends string, R> =
	RuleResultNode<R> | RuleIfNode<F, V, B, R> | RuleBandsNode<F, V, B, R>;

/** What a builder brings to the shared blocks. */
export interface RuleBuilderParts<F extends string, V, B extends string, R> {
	field: z.ZodType<F>;
	value: z.ZodType<V>;
	bandField: z.ZodType<B>;
	result: z.ZodType<R>;
}

/** The shared blocks' schemas for one builder's fields, values, band fields and results. */
export function ruleBuilderSchemas<F extends string, V, B extends string, R>(parts: RuleBuilderParts<F, V, B, R>) {
	const Condition: z.ZodType<RuleCondition<F, V>> = z.object({
		kind: z.literal('condition'),
		id: RuleBlockId,
		field: parts.field.nullable(),
		op: RuleOperator.nullable(),
		value: parts.value.nullable(),
	}) as unknown as z.ZodType<RuleCondition<F, V>>;
	const ConditionGroup: z.ZodType<RuleConditionGroup<F, V>> = z.lazy(() =>
		z.object({
			kind: z.literal('group'),
			id: RuleBlockId,
			join: z.enum(['all', 'any']),
			items: z.array(z.union([Condition, ConditionGroup])).max(30),
		}),
	) as unknown as z.ZodType<RuleConditionGroup<F, V>>;
	const Node: z.ZodType<RuleNode<F, V, B, R>> = z.lazy(() =>
		z.union([
			z.object({ kind: z.literal('result'), id: RuleBlockId, result: parts.result }),
			z.object({
				kind: z.literal('if'),
				id: RuleBlockId,
				when: ConditionGroup,
				then: Node.nullable(),
				otherwise: Node.nullable(),
			}),
			z.object({
				kind: z.literal('bands'),
				id: RuleBlockId,
				field: parts.bandField.nullable(),
				bands: z
					.array(
						z.object({
							id: RuleBlockId,
							from: z.number().finite().nonnegative().nullable(),
							to: z.number().finite().nonnegative().nullable(),
							then: Node.nullable(),
						}),
					)
					.max(30),
				otherwise: Node.nullable(),
			}),
		]),
	) as unknown as z.ZodType<RuleNode<F, V, B, R>>;
	return { Condition, ConditionGroup, Node };
}

/** A problem a builder's checks found in a rule set, for the builder to point at (shipping and commission alike). */
export const RuleIssueView = z.object({
	code: z.string(),
	severity: z.enum(['error', 'warning']),
	blockId: z.string(),
	stepId: z.string().nullable(),
	params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
export type RuleIssueView = z.infer<typeof RuleIssueView>;
