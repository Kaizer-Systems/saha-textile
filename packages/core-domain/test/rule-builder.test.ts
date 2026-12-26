import type { RuleNode } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	RULE_OPERATORS_BY_TYPE,
	checkRuleNode,
	idCounter,
	impossibleRuleCondition,
	ruleConditionHolds,
	ruleGroupHolds,
	ruleValueMatchesShape,
	ruleValueShape,
	walkRuleTree,
	type RuleFacts,
	type RuleIssue,
} from '../src/rule-builder/index';

/** The shared rule builder (Salesman and commission brief, decision S1): what shipping and commission both use. */

type F = 'day' | 'n' | 'tags';
const facts = (values: Partial<Record<F, unknown>>): RuleFacts<F> => ({
	types: { day: 'date', n: 'number', tags: 'text' },
	read: (field) => (values[field] ?? null) as never,
});

describe('shared rule builder: conditions', () => {
	it('compares days: on, on or after, on or before, between two days (a festival)', () => {
		expect(RULE_OPERATORS_BY_TYPE.date).toEqual(['is', 'atLeast', 'atMost', 'between']);
		expect(ruleValueShape('date', 'is')).toBe('date');
		expect(ruleValueShape('date', 'between')).toBe('dateRange');
		expect(ruleValueShape('date', 'moreThan')).toBeNull();
		expect(ruleValueMatchesShape('2026-10-01', 'date')).toBe(true);
		expect(ruleValueMatchesShape('1 Oct', 'date')).toBe(false);
		// Shaped like a day, but no calendar has it.
		expect(ruleValueMatchesShape('2026-02-31', 'date')).toBe(false);
		expect(ruleValueMatchesShape(['2026-10-01', '2026-10-31'], 'dateRange')).toBe(true);
		expect(ruleValueMatchesShape(['2026-10-01'], 'dateRange')).toBe(false);
		expect(ruleValueMatchesShape('x', 'dateRange')).toBe(false);
		const on = facts({ day: '2026-10-15' });
		const cond = (op: 'is' | 'atLeast' | 'atMost' | 'between', value: unknown) =>
			ruleConditionHolds({ kind: 'condition', id: 'c', field: 'day', op, value }, on);
		expect(cond('is', '2026-10-15')).toBe(true);
		expect(cond('atLeast', '2026-10-16')).toBe(false);
		expect(cond('atMost', '2026-10-15')).toBe(true);
		expect(cond('between', ['2026-10-01', '2026-10-31'])).toBe(true);
		expect(cond('between', ['2026-11-01', '2026-11-30'])).toBe(false);
	});

	it('an empty group or a field with no fact never holds', () => {
		expect(ruleGroupHolds({ kind: 'group', id: 'g', join: 'all', items: [] }, facts({}))).toBe(false);
		expect(
			ruleGroupHolds<F, unknown>(
				{
					kind: 'group',
					id: 'g',
					join: 'any',
					items: [
						{ kind: 'condition', id: 'a', field: 'n', op: 'moreThan', value: 1 },
						{
							kind: 'group',
							id: 'g2',
							join: 'all',
							items: [{ kind: 'condition', id: 'b', field: 'tags', op: 'is', value: 'x' }],
						},
					],
				},
				facts({ tags: ['X'] }),
			),
		).toBe(true);
	});
});

describe('shared rule builder: the walk', () => {
	const tree: RuleNode<F, unknown, 'n', string> = {
		kind: 'if',
		id: 'if',
		when: {
			kind: 'group',
			id: 'g',
			join: 'all',
			items: [{ kind: 'condition', id: 'c', field: 'tags', op: 'is', value: 'silk' }],
		},
		then: {
			kind: 'bands',
			id: 'b',
			field: 'n',
			bands: [
				{ id: 'b1', from: null, to: 10, then: { kind: 'result', id: 'r1', result: 'low' } },
				{ id: 'b2', from: 10, to: null, then: { kind: 'result', id: 'r2', result: 'high' } },
			],
			otherwise: { kind: 'result', id: 'r0', result: 'none' },
		},
		otherwise: {
			kind: 'if',
			id: 'if2',
			when: { kind: 'group', id: 'g2', join: 'all', items: [] },
			then: null,
			otherwise: { kind: 'result', id: 'r3', result: 'else' },
		},
	};
	const walk = (values: Partial<Record<F, unknown>>) => {
		const f = facts(values);
		return walkRuleTree(
			tree,
			{ holds: (g) => ruleGroupHolds(g, f), bandValue: (field) => f.read(field) },
			['s'],
			's',
		);
	};

	it('names the band taken and the Otherwise it fell to, the innermost decision', () => {
		expect(walk({ tags: 'silk', n: 12 })).toMatchObject({
			result: 'high',
			band: 2,
			otherwise: false,
			path: ['s', 'if', 'then', 'b', 'b2', 'r2'],
		});
		expect(walk({ tags: 'silk' })).toMatchObject({ result: 'none', band: null, otherwise: true });
		expect(walk({ tags: 'cotton' })).toMatchObject({
			result: 'else',
			otherwise: true,
			path: ['s', 'if', 'otherwise', 'if2', 'otherwise', 'r3'],
		});
		expect(walkRuleTree(null, { holds: () => true, bandValue: () => null }, ['s'], 's')).toEqual({
			result: null,
			path: ['s'],
			emptyAt: 's',
			band: null,
			otherwise: false,
		});
	});
});

describe('shared rule builder: checks', () => {
	it('counts duplicate ids and finds impossible date and number conditions', () => {
		const { seeId, duplicateIds } = idCounter();
		seeId('a');
		seeId('a');
		seeId('b');
		expect(duplicateIds()).toEqual([{ code: 'duplicate_block_id', severity: 'error', blockId: 'a', stepId: null }]);
		const counts = new Set(['n']);
		expect(impossibleRuleCondition('date', 'between', ['2026-12-01', '2026-11-01'], 'day', counts)).toBe(true);
		expect(impossibleRuleCondition('date', 'between', ['2026-11-01', '2026-12-01'], 'day', counts)).toBe(false);
		expect(impossibleRuleCondition('date', 'is', '2026-11-01', 'day', counts)).toBe(false);
		expect(impossibleRuleCondition('number', 'lessThan', 1, 'n', counts)).toBe(true);
		expect(impossibleRuleCondition('money', 'between', [5, -1], 'x', counts)).toBe(true);
		expect(impossibleRuleCondition('pincode', 'between', [-5, -1], 'x', counts)).toBe(false);
	});

	it('checks a tree the way every builder does, with the builder’s own result checks', () => {
		const issues: RuleIssue[] = [];
		const results: string[] = [];
		checkRuleNode<F, unknown, 'n', string>(
			{
				kind: 'bands',
				id: 'b',
				field: 'n',
				bands: [{ id: 'b1', from: 5, to: 10, then: { kind: 'result', id: 'r', result: 'x' } }],
				otherwise: null,
			},
			{
				stepId: 's',
				types: { day: 'date', n: 'number', tags: 'text' },
				outOfScope: (field) => field === 'n',
				canBeEmpty: () => false,
				impossible: () => false,
				checkResult: (result) => results.push(result),
				seeId: () => undefined,
				issues,
			},
		);
		expect(results).toEqual(['x']);
		expect(issues.map((i) => i.code)).toEqual(['line_fact_needs_loop', 'bands_uncovered']);
	});
});
