import { Component, computed, inject, input, output } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { Select2, type Select2Option, type Select2UpdateValue } from 'ng-select2-component';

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
	imports: [TranslocoModule, Select2],
	templateUrl: './conditions.html',
})
export class InsConditions {
	private readonly transloco = inject(TranslocoService);
	/**
	 * The admin's words once they have loaded, and again after every language switch. The dropdowns' labels are built
	 * from them: following only the language left the keys themselves (`ins_dim_kind`) in a dropdown drawn before the
	 * words arrived, as on a page opened straight from its address (the theme dropdowns of d47c83d92).
	 */
	private readonly loaded = toSignal(this.transloco.selectTranslation(), { initialValue: null });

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

	/** The three lists as theme dropdowns (brief "Dropdowns, alerts and screen polish", + Filter). */
	readonly matchOptions = computed<Select2Option[]>(() => this.options(this.matches, 'report_match_'));
	readonly fieldOptions = computed<Select2Option[]>(() =>
		this.options(
			this.fields().map((field) => field.key),
			'ins_dim_',
		),
	);
	readonly opOptions = computed<Record<'number' | 'text', Select2Option[]>>(() => ({
		number: this.options(NUMBER_TESTS, 'report_op_'),
		text: this.options(TEXT_TESTS, 'report_op_'),
	}));

	private options(values: readonly string[], prefix: string): Select2Option[] {
		this.loaded();
		return values.map((value) => ({ value, label: this.transloco.translate(prefix + value) }));
	}

	/** Whether a field compares numbers or matches words. */
	kindOf(field: string): 'number' | 'text' {
		return this.fields().find((item) => item.key === field)?.numeric ? 'number' : 'text';
	}

	/** The tests a field offers: numbers compare, words match parts of words. */
	testsFor(field: string): readonly InsightConditionOp[] {
		return this.kindOf(field) === 'number' ? NUMBER_TESTS : TEXT_TESTS;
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

	pickMatch(value: Select2UpdateValue): void {
		if (typeof value === 'string' && value !== this.value().match)
			this.setMatch(value as InsightConditionGroup['match']);
	}

	pickField(at: number, value: Select2UpdateValue): void {
		if (typeof value === 'string' && value !== (this.value().filters[at] as InsightCondition).field)
			this.setField(at, value);
	}

	pickOp(at: number, value: Select2UpdateValue): void {
		if (typeof value === 'string' && value !== (this.value().filters[at] as InsightCondition).op)
			this.setCondition(at, { op: value as InsightConditionOp });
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
