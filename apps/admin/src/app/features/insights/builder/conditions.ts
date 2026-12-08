import { Component, computed, input, output } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';

import { type ConditionField, NUMBER_TESTS, TEXT_TESTS } from '@core/insights/insights-constants';

import type { InsightCondition, InsightConditionGroup, InsightConditionOp } from '@saha-textile/contracts';

/** Tests that need no value typed. */
export const NO_VALUE_TESTS: readonly InsightConditionOp[] = ['empty', 'notEmpty'];
/** Tests that take several values, typed with commas between. */
const LIST_TESTS: readonly InsightConditionOp[] = ['in', 'notIn', 'between', 'notBetween'];
/** Most levels a group nests (as the Accounts report builder's). */
export const MAX_DEPTH = 3;

/** A condition's typed values: several for "in" and "between", split at commas; one otherwise. */
export function typedValues(op: InsightConditionOp, typed: string): string[] {
	// Empty entries stay while typing ("a," is on its way to "a, b"); `pruneConditions` drops them.
	return LIST_TESTS.includes(op) ? typed.split(',').map((value) => value.trim()) : [typed.trim()];
}

/** A condition worth sending: one that needs no value, or has one. */
const kept = (condition: InsightCondition) =>
	NO_VALUE_TESTS.includes(condition.op) || condition.values.some((value) => value !== '');

/** The tree without empty conditions and empty groups; null when nothing is left to test. */
export function pruneConditions(group: InsightConditionGroup | null): InsightConditionGroup | null {
	if (!group) return null;
	const filters = group.filters
		.filter(kept)
		.map((condition) => ({ ...condition, values: condition.values.filter((value) => value !== '') }));
	const groups = (group.groups ?? []).flatMap((inner) => {
		const pruned = pruneConditions(inner);
		return pruned ? [pruned] : [];
	});
	if (!filters.length && !groups.length) return null;
	return { match: group.match, filters, ...(groups.length ? { groups } : {}) };
}

/**
 * "＋ Filter" of the chart builder: the Accounts report builder's conditions, joined by all, any or none, with
 * groups inside, nested up to three deep. A group holds its own conditions and groups; this component draws one
 * group and, inside it, the groups below it.
 */
@Component({
	selector: 'app-ins-conditions',
	imports: [TranslocoModule],
	templateUrl: './conditions.html',
})
export class InsConditions {
	readonly fields = input.required<readonly ConditionField[]>();
	readonly value = input.required<InsightConditionGroup>();
	/** 1 for the group at the top. */
	readonly depth = input(1);
	readonly changed = output<InsightConditionGroup>();
	readonly removed = output<void>();

	readonly matches = ['all', 'any', 'none'] as const;
	readonly canNest = computed(() => this.depth() < MAX_DEPTH);
	readonly noValue = (op: InsightConditionOp) => NO_VALUE_TESTS.includes(op);
	readonly listy = (op: InsightConditionOp) => LIST_TESTS.includes(op);

	/** The tests a field offers: numbers compare, words match parts of words. */
	testsFor(field: string): readonly InsightConditionOp[] {
		return this.fields().find((item) => item.key === field)?.numeric ? NUMBER_TESTS : TEXT_TESTS;
	}

	private first(): InsightCondition {
		return { field: (this.fields()[0] as ConditionField).key, op: 'is', values: [''] };
	}

	private patch(change: (group: InsightConditionGroup) => InsightConditionGroup): void {
		this.changed.emit(change(this.value()));
	}

	setMatch(match: InsightConditionGroup['match']): void {
		this.patch((group) => ({ ...group, match }));
	}

	addCondition(): void {
		this.patch((group) => ({ ...group, filters: [...group.filters, this.first()] }));
	}

	setCondition(at: number, change: Partial<InsightCondition>): void {
		this.patch((group) => ({
			...group,
			filters: group.filters.map((condition, index) => (index === at ? { ...condition, ...change } : condition)),
		}));
	}

	/** A new field keeps the test only when the field takes it; the typed values stay. */
	setField(at: number, field: string): void {
		const op = (this.value().filters[at] as InsightCondition).op;
		this.setCondition(at, { field, op: this.testsFor(field).includes(op) ? op : 'is' });
	}

	typed(at: number, text: string): void {
		this.setCondition(at, { values: typedValues((this.value().filters[at] as InsightCondition).op, text) });
	}

	removeCondition(at: number): void {
		this.patch((group) => ({ ...group, filters: group.filters.filter((_, index) => index !== at) }));
	}

	addGroup(): void {
		this.patch((group) => ({
			...group,
			groups: [...(group.groups ?? []), { match: 'any', filters: [this.first()] }],
		}));
	}

	setGroup(at: number, inner: InsightConditionGroup): void {
		this.patch((group) => ({
			...group,
			groups: (group.groups ?? []).map((item, index) => (index === at ? inner : item)),
		}));
	}

	removeGroup(at: number): void {
		this.patch((group) => ({ ...group, groups: (group.groups ?? []).filter((_, index) => index !== at) }));
	}
}
