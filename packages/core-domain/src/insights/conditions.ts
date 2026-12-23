/**
 * The chart builder's "＋ Filter": conditions joined by all, any or none, with groups inside, in the shape the
 * Accounts report builder uses. This reads them against one row of facts; the sales summaries read the same
 * conditions as a database filter in the Mongo adapter.
 */

export type InsightConditionTest =
	| 'is'
	| 'isNot'
	| 'in'
	| 'notIn'
	| 'contains'
	| 'notContains'
	| 'startsWith'
	| 'endsWith'
	| 'empty'
	| 'notEmpty'
	| 'gt'
	| 'gte'
	| 'lt'
	| 'lte'
	| 'between'
	| 'notBetween';

export interface InsightConditionRow {
	field: string;
	op: InsightConditionTest;
	values: readonly string[];
}

export interface InsightConditionTree {
	match: 'all' | 'any' | 'none';
	filters: readonly InsightConditionRow[];
	groups?: readonly InsightConditionTree[];
}

/** Every field a condition tree tests. */
export function conditionFieldsOf(group: InsightConditionTree): string[] {
	return [...group.filters.map((filter) => filter.field), ...(group.groups ?? []).flatMap(conditionFieldsOf)];
}

/** Whether one row passes one condition; text is compared without regard to case, numbers as numbers. */
function passes(raw: string | number | null, numeric: boolean, op: InsightConditionTest, values: readonly string[]) {
	const text = raw === null ? '' : String(raw).toLowerCase();
	const wanted = values.map((value) => value.trim().toLowerCase());
	const first = wanted[0] ?? '';
	const second = wanted[1] ?? '';
	const same = (value: string) => (numeric ? Number(raw) === Number(value) : text === value);
	const above = (value: string) => (numeric ? Number(raw) > Number(value) : text > value);
	const below = (value: string) => (numeric ? Number(raw) < Number(value) : text < value);
	const known = text !== '';
	const inside = known && !below(first) && !above(second);
	switch (op) {
		case 'empty':
			return !known;
		case 'notEmpty':
			return known;
		case 'is':
			return known && same(first);
		case 'isNot':
			return !known || !same(first);
		case 'in':
			return known && wanted.some(same);
		case 'notIn':
			return !known || !wanted.some(same);
		case 'contains':
			return text.includes(first);
		case 'notContains':
			return !text.includes(first);
		case 'startsWith':
			return text.startsWith(first);
		case 'endsWith':
			return text.endsWith(first);
		case 'gt':
			return known && above(first);
		case 'gte':
			return known && !below(first);
		case 'lt':
			return known && below(first);
		case 'lte':
			return known && !above(first);
		case 'between':
			return inside;
		case 'notBetween':
			return known && !inside;
	}
}

/**
 * Whether a row passes a tree. `read` gives the row's value for a field; `numeric` names the fields whose values
 * are numbers. An "any" group with nothing in it keeps every row, as the report builder's does.
 */
export function conditionsPass(
	group: InsightConditionTree,
	read: (field: string) => string | number | null,
	numeric: ReadonlySet<string>,
): boolean {
	const results = [
		...group.filters.map((filter) =>
			passes(read(filter.field), numeric.has(filter.field), filter.op, filter.values),
		),
		...(group.groups ?? []).map((inner) => conditionsPass(inner, read, numeric)),
	];
	if (group.match === 'any') return !results.length || results.some(Boolean);
	if (group.match === 'none') return !results.some(Boolean);
	return results.every(Boolean);
}
