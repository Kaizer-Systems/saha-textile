import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { SOURCE_CONDITION_FIELDS } from '@core/insights/insights-constants';

import { InsConditions, pruneConditions, typedValues } from './conditions';

import type { InsightConditionGroup } from '@saha-textile/contracts';

/** "＋ Filter": the conditions editor and what it sends. */

const fields = SOURCE_CONDITION_FIELDS.sales;
const group = (over: Partial<InsightConditionGroup> = {}): InsightConditionGroup => ({
	match: 'all',
	filters: [{ field: 'state', op: 'is', values: ['WB'] }],
	...over,
});

function setup(value: InsightConditionGroup, depth = 1) {
	TestBed.resetTestingModule();
	TestBed.overrideComponent(InsConditions, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(InsConditions);
	fixture.componentRef.setInput('fields', fields);
	fixture.componentRef.setInput('value', value);
	fixture.componentRef.setInput('depth', depth);
	fixture.detectChanges();
	const changes: InsightConditionGroup[] = [];
	const removed: number[] = [];
	fixture.componentInstance.changed.subscribe((next) => changes.push(next));
	fixture.componentInstance.removed.subscribe(() => removed.push(1));
	return { editor: fixture.componentInstance, changes, removed };
}

describe('typed values', () => {
	it('splits a list at the commas and keeps one value whole', () => {
		expect(typedValues('in', ' a, b ,')).toEqual(['a', 'b', '']);
		expect(typedValues('between', '1,9')).toEqual(['1', '9']);
		expect(typedValues('is', ' a, b ')).toEqual(['a, b']);
	});
});

describe('pruneConditions', () => {
	it('drops empty tests and empty groups, and empty entries of a list', () => {
		expect(pruneConditions(null)).toBeNull();
		expect(pruneConditions(group({ filters: [{ field: 'state', op: 'is', values: [''] }] }))).toBeNull();
		expect(
			pruneConditions(
				group({
					filters: [
						{ field: 'state', op: 'in', values: ['WB', ''] },
						{ field: 'city', op: 'notEmpty', values: [] },
						{ field: 'city', op: 'is', values: [''] },
					],
					groups: [
						group({ filters: [{ field: 'hour', op: 'is', values: [''] }] }),
						group({ match: 'none', groups: [group()] }),
					],
				}),
			),
		).toEqual({
			match: 'all',
			filters: [
				{ field: 'state', op: 'in', values: ['WB'] },
				{ field: 'city', op: 'notEmpty', values: [] },
			],
			groups: [{ match: 'none', filters: [{ field: 'state', op: 'is', values: ['WB'] }], groups: [group()] }],
		});
		expect(pruneConditions({ match: 'any', filters: [], groups: [group()] })).toEqual({
			match: 'any',
			filters: [],
			groups: [group()],
		});
	});
});

describe('the conditions editor', () => {
	it('offers words their tests and numbers theirs', () => {
		const { editor } = setup(group());
		expect(editor.testsFor('state')).toContain('contains');
		expect(editor.testsFor('state')).not.toContain('gt');
		expect(editor.testsFor('hour')).toContain('between');
		expect(editor.testsFor('hour')).not.toContain('contains');
		expect(editor.testsFor('nope')).toContain('contains');
		expect(editor.noValue('empty')).toBe(true);
		expect(editor.noValue('is')).toBe(false);
		expect(editor.listy('in')).toBe(true);
		expect(editor.listy('is')).toBe(false);
		expect(editor.canNest()).toBe(true);
		expect(setup(group(), 3).editor.canNest()).toBe(false);
	});

	it('changes how the tests join, adds, edits and removes tests', () => {
		const { editor, changes } = setup(group());
		editor.setMatch('any');
		expect(changes.at(-1)?.match).toBe('any');
		editor.addCondition();
		expect(changes.at(-1)?.filters).toHaveLength(2);
		expect(changes.at(-1)?.filters[1]).toEqual({ field: 'state', op: 'is', values: [''] });
		editor.setCondition(0, { values: ['KA'] });
		expect(changes.at(-1)?.filters[0]?.values).toEqual(['KA']);
		editor.typed(0, 'x');
		expect(changes.at(-1)?.filters[0]?.values).toEqual(['x']);
		editor.removeCondition(0);
		expect(changes.at(-1)?.filters).toEqual([]);
	});

	it('changes only the test asked for', () => {
		const { editor, changes } = setup(
			group({
				filters: [
					{ field: 'state', op: 'is', values: ['WB'] },
					{ field: 'city', op: 'is', values: ['x'] },
				],
			}),
		);
		editor.setCondition(1, { values: ['MH'] });
		expect(changes.at(-1)?.filters.map((item) => item.values)).toEqual([['WB'], ['MH']]);
	});

	it('keeps the test when a new field takes it, and falls back to "is" when not', () => {
		const { editor, changes } = setup(group({ filters: [{ field: 'state', op: 'contains', values: ['w'] }] }));
		editor.setField(0, 'city');
		expect(changes.at(-1)?.filters[0]).toEqual({ field: 'city', op: 'contains', values: ['w'] });
		editor.setField(0, 'hour');
		expect(changes.at(-1)?.filters[0]?.op).toBe('is');
	});

	it('adds, changes and removes groups inside', () => {
		const { editor, changes } = setup(group());
		editor.addGroup();
		expect(changes.at(-1)?.groups).toEqual([
			{ match: 'any', filters: [{ field: 'state', op: 'is', values: [''] }] },
		]);
		const inner = setup(group({ groups: [group(), group({ match: 'none' })] }));
		inner.editor.setGroup(1, group({ match: 'any' }));
		expect(inner.changes.at(-1)?.groups?.map((item) => item.match)).toEqual(['all', 'any']);
		inner.editor.removeGroup(0);
		expect(inner.changes.at(-1)?.groups?.map((item) => item.match)).toEqual(['none']);
		const bare = setup(group());
		bare.editor.setGroup(0, group());
		bare.editor.removeGroup(0);
		expect(bare.changes.at(-1)?.groups).toEqual([]);
	});
});
