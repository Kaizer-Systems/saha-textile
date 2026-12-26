import { describe, expect, it } from 'vitest';

import {
	COMMISSION_BAND_FIELDS,
	COMMISSION_BAND_UNITS,
	COMMISSION_FIELD_GROUPS,
	COMMISSION_NODE_MENU,
	commissionFieldGroup,
	commissionFieldKey,
	commissionOperators,
	commissionValueShape,
	duplicateCommissionStep,
	hasCommissionResult,
	newAdjust,
	newNode,
	newResult,
	newStep,
	PAID_IN_SALE_MONTH,
} from './blocks';

import type { CommissionRuleSetBody, CommissionStep } from '@saha-textile/contracts';

/** The commission rule builder's blocks as the add menus make them (Salesman and commission brief, pictures c1, c2). */

describe('the fields a commission rule looks at', () => {
	it('each sit in the group their own name begins with, and every band field has a unit', () => {
		for (const { group, fields } of COMMISSION_FIELD_GROUPS)
			for (const field of fields) expect(commissionFieldGroup(field)).toBe(group);
		expect(commissionFieldKey('salesman.monthsSinceJoining')).toBe('scm_f_salesman_monthsSinceJoining');
		for (const field of COMMISSION_BAND_FIELDS) expect(['₹', '%', '#']).toContain(COMMISSION_BAND_UNITS[field]);
	});

	it('take the operators and value of their type; a type nobody knows takes none', () => {
		expect(commissionOperators('money')).toContain('between');
		expect(commissionValueShape('money', 'between')).not.toBeNull();
		expect(commissionOperators('colour')).toEqual([]);
		expect(commissionValueShape('colour', 'is')).toBeNull();
	});
});

describe('a new block', () => {
	it('starts empty, paid in the sale’s month, so the checks ask for its figures', () => {
		expect(newResult('percent')).toEqual({ kind: 'percent', percent: null, pay: PAID_IN_SALE_MONTH });
		expect(newResult('amount')).toEqual({ kind: 'amount', amount: null, per: 'line', pay: PAID_IN_SALE_MONTH });
		expect(newResult('nothing')).toEqual({ kind: 'nothing' });
		expect(newStep()).toMatchObject({ scope: 'eachLine', node: null });
	});

	it('of each kind in the menu is a block of that kind', () => {
		const made = COMMISSION_NODE_MENU.flatMap((group) => group.kinds).map((kind) => [kind, newNode(kind)] as const);
		for (const [kind, node] of made) {
			if (kind === 'if')
				expect(node).toMatchObject({ kind, when: { join: 'all', items: [{ field: null }] }, then: null });
			else if (kind === 'bands')
				expect(node).toMatchObject({
					kind,
					field: 'line.taxableValue',
					bands: [{ from: 0, to: null, then: { result: { kind: 'percent' } } }],
				});
			else expect(node).toMatchObject({ kind: 'result', result: { kind } });
		}
		expect(new Set(made.map(([, node]) => node.id)).size).toBe(made.length);
	});

	it('that adjusts the total has its own empty figure', () => {
		expect(newAdjust('maximum')).toMatchObject({ kind: 'maximum', amount: null });
		expect(newAdjust('minimum')).toMatchObject({ kind: 'minimum', amount: null });
		expect(newAdjust('roundDown')).toMatchObject({ kind: 'roundDown', to: null });
	});
});

describe('a duplicated step', () => {
	it('is the same step with every block’s id renewed and the first one left as it was', () => {
		const step: CommissionStep = { ...newStep(), node: newNode('bands') };
		const odd = { ...step, id: '-1' };
		const copy = duplicateCommissionStep(step);
		const ids = (value: unknown): string[] =>
			[...JSON.stringify(value).matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]!);
		const plain = (value: unknown) => JSON.stringify(value).replace(/"id":"[^"]+"/g, '');
		expect(plain(copy)).toBe(plain(step));
		expect(ids(copy)).toHaveLength(ids(step).length);
		expect(ids(copy).filter((id) => ids(step).includes(id))).toEqual([]);
		expect(ids(copy).map((id) => id.split('-')[0])).toEqual(ids(step).map((id) => id.split('-')[0]));
		// An id with no name in front gets the plain block's.
		expect(duplicateCommissionStep(odd).id.startsWith('b-')).toBe(true);
	});
});

describe('whether there is anything to try', () => {
	it('is once a block gives a result', () => {
		const body = (node: CommissionStep['node']) => ({ steps: [{ ...newStep(), node }] }) as CommissionRuleSetBody;
		expect(hasCommissionResult(body(null))).toBe(false);
		expect(hasCommissionResult(body(newNode('if')))).toBe(false);
		expect(hasCommissionResult(body(newNode('percent')))).toBe(true);
	});
});
