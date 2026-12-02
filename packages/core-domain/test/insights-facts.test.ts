import { describe, expect, it } from 'vitest';

import {
	ageBandOf,
	conditionFieldsOf,
	conditionsPass,
	factKey,
	foldFacts,
	type InsightConditionRow,
	type InsightConditionTree,
	type InsightFact,
	type InsightFactQuery,
	priceBandOf,
} from '../src/index';

const NUMERIC = new Set(['hour', 'ageDays']);
const test = (
	row: Record<string, string | number | null>,
	op: InsightConditionRow['op'],
	field: string,
	...values: string[]
) => conditionsPass({ match: 'all', filters: [{ field, op, values }] }, (name) => row[name] ?? null, NUMERIC);

describe('conditions', () => {
	const row = { state: 'WB', city: 'Kolkata', hour: 19, blank: '' };

	it.each([
		['is', 'state', ['wb'], true],
		['is', 'state', ['KA'], false],
		['is', 'hour', ['19'], true],
		['is', 'blank', [''], false],
		['isNot', 'state', ['KA'], true],
		['isNot', 'state', ['WB'], false],
		['isNot', 'missing', ['WB'], true],
		['in', 'state', ['KA', ' wb '], true],
		['in', 'state', ['KA'], false],
		['in', 'missing', ['KA'], false],
		['notIn', 'state', ['KA'], true],
		['notIn', 'state', ['WB'], false],
		['contains', 'city', ['kol'], true],
		['contains', 'city', ['xyz'], false],
		['notContains', 'city', ['xyz'], true],
		['startsWith', 'city', ['Kol'], true],
		['endsWith', 'city', ['ata'], true],
		['endsWith', 'city', ['kol'], false],
		['empty', 'blank', [], true],
		['empty', 'state', [], false],
		['notEmpty', 'state', [], true],
		['notEmpty', 'missing', [], false],
		['gt', 'hour', ['18'], true],
		['gt', 'hour', ['19'], false],
		['gt', 'missing', ['1'], false],
		['gte', 'hour', ['19'], true],
		['lt', 'hour', ['20'], true],
		['lt', 'hour', ['19'], false],
		['lte', 'hour', ['19'], true],
		['lte', 'hour', ['18'], false],
		['gt', 'city', ['a'], true],
		['between', 'hour', ['18', '20'], true],
		['between', 'hour', ['20', '22'], false],
		['between', 'missing', ['a', 'z'], false],
		['notBetween', 'hour', ['20', '22'], true],
		['notBetween', 'hour', ['18', '20'], false],
		['notBetween', 'missing', ['1', '2'], false],
	] as const)('%s on %s %j is %s', (op, field, values, expected) => {
		expect(test(row, op, field, ...values)).toBe(expected);
	});

	it('joins by all, any or none, with groups inside, and an empty "any" keeps every row', () => {
		const read = (name: string) => ({ state: 'WB', hour: 19 })[name as 'state'] ?? null;
		const yes: InsightConditionRow = { field: 'state', op: 'is', values: ['WB'] };
		const no: InsightConditionRow = { field: 'state', op: 'is', values: ['KA'] };
		const tree = (
			match: InsightConditionTree['match'],
			filters: InsightConditionRow[],
			groups?: InsightConditionTree[],
		) => ({ match, filters, groups }) as InsightConditionTree;
		expect(conditionsPass(tree('all', [yes, no]), read, NUMERIC)).toBe(false);
		expect(conditionsPass(tree('any', [yes, no]), read, NUMERIC)).toBe(true);
		expect(conditionsPass(tree('none', [no]), read, NUMERIC)).toBe(true);
		expect(conditionsPass(tree('none', [yes]), read, NUMERIC)).toBe(false);
		expect(conditionsPass(tree('any', []), read, NUMERIC)).toBe(true);
		expect(conditionsPass(tree('all', [yes], [tree('any', [no], [tree('none', [no])])]), read, NUMERIC)).toBe(true);
		expect(conditionsPass(tree('all', [yes], [tree('all', [no])]), read, NUMERIC)).toBe(false);
	});

	it('names every field a tree tests', () => {
		expect(
			conditionFieldsOf({
				match: 'all',
				filters: [{ field: 'a', op: 'is', values: [] }],
				groups: [{ match: 'any', filters: [{ field: 'b', op: 'is', values: [] }] }],
			}),
		).toEqual(['a', 'b']);
	});
});

describe('facts', () => {
	const fact = (over: Partial<InsightFact> = {}): InsightFact => ({
		day: '2026-11-10',
		path: ['k1', 'c1'],
		dims: { product: 'p1', supplier: 's1' },
		attrs: { supplier: 'Das' },
		values: { stockPieces: 2 },
		...over,
	});
	const query = {
		measure: 'stockPieces',
		dim: 'kind',
		split: null,
		today: '2026-11-29',
		kindLevel: 1,
		numeric: NUMERIC,
	};

	it('puts age into bands', () => {
		expect([0, 30, 31, 90, 91, 180, 181].map(ageBandOf)).toEqual([
			'0_30',
			'0_30',
			'31_90',
			'31_90',
			'91_180',
			'91_180',
			'over_180',
		]);
	});

	it('finds the group a fact falls in', () => {
		const at = { today: '2026-11-29', kindLevel: 2 };
		expect(factKey(fact(), 'kind', at)).toBe('c1');
		expect(factKey(fact(), 'kind', { ...at, kindLevel: 5 })).toBe('c1');
		expect(factKey(fact({ path: [] }), 'kind', at)).toBeNull();
		expect(factKey(fact(), 'category', at)).toBe('c1');
		expect(factKey(fact({ path: [] }), 'category', at)).toBeNull();
		expect(factKey(fact(), 'month', at)).toBe('2026-11');
		expect(factKey(fact(), 'day', at)).toBe('2026-11-10');
		expect(factKey(fact({ day: null }), 'day', at)).toBeNull();
		expect(factKey(fact({ day: null }), 'month', at)).toBeNull();
		expect(factKey(fact(), 'ageBand', at)).toBe('0_30');
		expect(factKey(fact({ day: null }), 'ageBand', at)).toBeNull();
		expect(factKey(fact(), 'supplier', at)).toBe('s1');
		expect(factKey(fact(), 'location', at)).toBeNull();
	});

	it('adds figures by group and split, and keeps only the facts that pass the conditions', () => {
		const facts = [
			fact(),
			fact({ values: { stockPieces: 3 } }),
			fact({ path: ['k2'], day: '2025-01-01', attrs: { supplier: 'Roy' }, values: { stockPieces: 5 } }),
			fact({ path: ['k2'], day: null, attrs: { supplier: 'Roy' }, values: {} }),
		];
		expect(foldFacts(facts, query)).toEqual([
			{ key: 'k1', split: null, value: 5 },
			{ key: 'k2', split: null, value: 5 },
		]);
		expect(foldFacts(facts, { ...query, dim: 'month', split: 'supplier' })).toEqual([
			{ key: '2026-11', split: 's1', value: 5 },
			{ key: '2025-01', split: 's1', value: 5 },
			{ key: null, split: 's1', value: 0 },
		]);
		const old = { match: 'all', filters: [{ field: 'ageDays', op: 'gt', values: ['365'] }] } as const;
		expect(foldFacts(facts, { ...query, conditions: old })).toEqual([{ key: 'k2', split: null, value: 5 }]);
		const named = { match: 'all', filters: [{ field: 'supplier', op: 'is', values: ['das'] }] } as const;
		expect(foldFacts(facts, { ...query, conditions: named })).toEqual([{ key: 'k1', split: null, value: 5 }]);
		const byMonth = { match: 'all', filters: [{ field: 'month', op: 'is', values: ['2026-11'] }] } as const;
		expect(foldFacts(facts, { ...query, conditions: byMonth })).toEqual([{ key: 'k1', split: null, value: 5 }]);
		const unnamed = { match: 'all', filters: [{ field: 'location', op: 'empty', values: [] }] } as const;
		expect(foldFacts(facts, { ...query, conditions: unnamed }).length).toBe(2);
		const aged = { match: 'any', filters: [{ field: 'ageBand', op: 'is', values: ['over_180'] }] } as const;
		expect(foldFacts(facts, { ...query, conditions: aged })).toEqual([{ key: 'k2', split: null, value: 5 }]);
	});

	it('keeps only the facts the filter bar describes, and leaves out what it leaves out', () => {
		const facts = [
			fact({ dims: { product: 'p1', supplier: 's1', colour: 'red', priceBand: 'under_1500' } }),
			fact({ path: ['k1', 'c2'], dims: { product: 'p2', supplier: 's2', colour: 'blue' } }),
			fact({ path: ['k2'], dims: { product: 'p3', supplier: 's1', colour: 'red' }, values: { stockPieces: 5 } }),
		];
		const fold = (over: Partial<InsightFactQuery>) => foldFacts(facts, { ...query, dim: 'product', ...over });
		expect(fold({ filters: { kind: 'k1' } }).map((group) => group.key)).toEqual(['p1', 'p2']);
		expect(fold({ filters: { category: 'c2' } }).map((group) => group.key)).toEqual(['p2']);
		expect(fold({ filters: { category: 'k1', colour: 'red' } }).map((group) => group.key)).toEqual(['p1']);
		expect(fold({ filters: { supplier: 's1', priceBand: 'under_1500' } }).map((group) => group.key)).toEqual([
			'p1',
		]);
		expect(fold({ filters: {}, exclude: ['colour:red'] }).map((group) => group.key)).toEqual(['p2']);
		expect(fold({ exclude: ['category:c1', 'kind:k2'] }).map((group) => group.key)).toEqual(['p2']);
		expect(fold({ filters: { kind: 'k2' }, exclude: [] })).toEqual([{ key: 'p3', split: null, value: 5 }]);
	});

	it('names the band a price falls in', () => {
		expect([1499, 1500, 2999.5, 4999, 7999, 8000].map(priceBandOf)).toEqual([
			'under_1500',
			'1500_3000',
			'1500_3000',
			'3000_5000',
			'5000_8000',
			'over_8000',
		]);
	});
});
