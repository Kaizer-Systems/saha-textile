import { Component, computed, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';
import { Select2, Select2OptionDirective } from 'ng-select2-component';

import { monthNameText } from '@core/date-rules/date-text';

import { LIMIT_PERS, RULE_TEST_DAYS, stateCodes } from './rule-columns';

import type { RuleTestDate, TaxRuleEntry, TaxRuleList } from '@saha-textile/contracts';

type CountUnit = NonNullable<TaxRuleEntry['count']>['unit'];
/** What a law value is: a count in a unit, a month, a window, a row, a day after a period, an amount, or none of these. */
export type ValueKind = 'days' | CountUnit | 'month' | 'window' | 'row' | 'due' | 'amount' | 'plain';

const UNITS: readonly CountUnit[] = [
	'months',
	'years',
	'working_days',
	'km_per_day',
	'days_before_year_start',
	'return_periods',
];
const KINDS: readonly ValueKind[] = ['days', ...UNITS, 'month', 'window', 'row', 'due', 'amount', 'plain'];
/** An entry with no value of its own: what every kind starts from, so a value of another kind never stays behind. */
const NO_VALUE = {
	days: undefined,
	count: undefined,
	month: undefined,
	window: undefined,
	tableRow: undefined,
	due: null,
	limitINR: null,
	limitPer: null,
} as const satisfies Partial<TaxRuleEntry>;
/** The whole numbers each box takes, as the rule entry's own schema does. */
const BOUNDS = { days: [1, 3660], count: [0, 100_000], row: [1, 99], fromDay: [1, 31], daysAfter: [0, 366] } as const;

/** What a new document line starts as: a line people may untick, so nothing is locked before somebody says so. */
export const NEW_FIELD = { documents: 'gst', line: 'legalName', print: 'ticked' } as const satisfies NonNullable<
	TaxRuleEntry['field']
>;

const isUnit = (kind: ValueKind): kind is CountUnit => (UNITS as readonly string[]).includes(kind);

/** What kind of value an entry holds, in the order its table cell reads it. */
export function valueKindOf(entry: TaxRuleEntry): ValueKind {
	if (entry.due) return 'due';
	if (entry.days != null) return 'days';
	if (entry.count) return entry.count.unit;
	if (entry.month) return 'month';
	if (entry.window) return 'window';
	if (entry.tableRow) return 'row';
	return entry.limitINR === null ? 'plain' : 'amount';
}

/**
 * The open entry's own fields in the three lists that are neither charges, sections nor limits (SA-05): a law value's
 * kind and value, an HSN rate's price band, and what a document line prints, with the States it is for and the day the
 * law tests it on. Every choice is the entry's own data; the builder keeps it with the draft.
 */
@Component({
	selector: 'app-rule-value-fields',
	templateUrl: './rule-value-fields.html',
	imports: [FormsModule, Select2, Select2OptionDirective, TranslocoModule],
})
export class RuleValueFields {
	readonly entry = input.required<TaxRuleEntry>();
	readonly list = input.required<TaxRuleList>();
	readonly disabled = input(false);
	readonly changed = output<Partial<TaxRuleEntry>>();

	readonly kinds = KINDS;
	readonly pers = LIMIT_PERS;
	readonly testDays: readonly RuleTestDate[] = RULE_TEST_DAYS;
	readonly bounds = BOUNDS;
	readonly months = Array.from({ length: 12 }, (_, at) => at + 1);
	readonly lines: readonly NonNullable<TaxRuleEntry['field']>['line'][] = [
		'legalName',
		'name',
		'address',
		'state',
		'gstin',
		'phone',
		'email',
		'shopsEstablishment',
		'pan',
	];
	readonly documents: readonly NonNullable<TaxRuleEntry['field']>['documents'][] = ['gst'];
	readonly prints: readonly NonNullable<TaxRuleEntry['field']>['print'][] = ['locked', 'ticked'];

	readonly kind = computed(() => valueKindOf(this.entry()));
	/** The one number of a kind that has one, with what its box takes. */
	readonly number = computed(() => {
		const { days, count, tableRow } = this.entry();
		if (this.kind() === 'days') return { value: days as number, bounds: BOUNDS.days };
		if (this.kind() === 'row') return { value: tableRow as number, bounds: BOUNDS.row };
		return count && this.kind() === count.unit ? { value: count.value, bounds: BOUNDS.count } : null;
	});
	/** A rate can be a year's too, as a partner's interest is: what it counts stays in reach. */
	readonly counts = computed(
		() => this.kind() === 'amount' || (this.kind() === 'plain' && this.entry().limitPer !== null),
	);

	monthName(month: number): string {
		return monthNameText(`2000-${String(month).padStart(2, '0')}`);
	}

	/** Another kind of value: what the last one held goes. A number goes along, as near as the new box takes it. */
	setKind(kind: ValueKind): void {
		const typed = this.number()?.value;
		const number = (least: number, most: number) => Math.min(most, Math.max(least, typed ?? least));
		const value = (): Partial<TaxRuleEntry> => {
			if (isUnit(kind)) return { count: { unit: kind, value: number(...BOUNDS.count) } };
			switch (kind) {
				case 'days':
					return { days: number(...BOUNDS.days) };
				case 'month':
					return { month: 1 };
				case 'window':
					return { window: { fromDayOfLastMonth: 1, daysAfterYearEnd: 0 } };
				case 'row':
					return { tableRow: number(...BOUNDS.row) };
				case 'due':
					return {
						due: {
							returnType: 'GSTR-3B',
							scheme: null,
							day: 1,
							monthsAfter: 1,
							// The States the entry was for stay with it: a due date keeps its own list of them.
							states: this.entry().states ?? [],
							period: null,
						},
					};
				case 'amount':
					return { limitINR: 0 };
				default:
					return {};
			}
		};
		const { due, states } = this.entry();
		const kept = due?.states.length ? due.states : states;
		this.changed.emit({ ...NO_VALUE, states: kind === 'due' ? undefined : kept, ...value() });
	}

	/** A whole number typed: kept when the box takes it, else the box shows the one that stands. */
	private whole(box: HTMLInputElement, [least, most]: readonly [number, number], stands: number): number | null {
		const typed = box.value.trim() === '' ? Number.NaN : Number(box.value);
		if (Number.isInteger(typed) && typed >= least && typed <= most) return typed;
		box.value = String(stands);
		return null;
	}

	setNumber(box: HTMLInputElement): void {
		const now = this.number();
		const typed = now && this.whole(box, now.bounds, now.value);
		if (typed === null) return;
		const kind = this.kind();
		if (isUnit(kind)) this.changed.emit({ count: { unit: kind, value: typed } });
		else this.changed.emit(kind === 'days' ? { days: typed } : { tableRow: typed });
	}

	setWindow(box: HTMLInputElement, part: 'fromDayOfLastMonth' | 'daysAfterYearEnd'): void {
		const window = this.entry().window as NonNullable<TaxRuleEntry['window']>;
		const bounds = part === 'fromDayOfLastMonth' ? BOUNDS.fromDay : BOUNDS.daysAfter;
		const typed = this.whole(box, bounds, window[part]);
		if (typed !== null) this.changed.emit({ window: { ...window, [part]: typed } });
	}

	/** An amount typed in rupees; an amount is never empty, so an empty box shows the one that stands. */
	setAmount(box: HTMLInputElement): void {
		const typed = box.value.trim() === '' ? Number.NaN : Number(box.value);
		if (typed >= 0 && Number.isFinite(typed)) this.changed.emit({ limitINR: typed });
		else box.value = String(this.entry().limitINR);
	}

	/** The State codes typed ("05, 12"), read back as they were understood; none is every State. */
	setStates(box: HTMLInputElement): void {
		const states = stateCodes(box.value);
		box.value = states.join(', ');
		this.changed.emit({ states: states.length ? states : undefined });
	}

	/** One end of the price band; with neither, the rate holds at any price. */
	setBand(end: 'aboveINR' | 'upToINR', value: number | string | null): void {
		const typed = value === '' || value === null ? null : Math.max(0, Number(value));
		const { aboveINR = null, upToINR = null, priceBasis = 'tax_included_unit_price' } = this.entry().hsnRate ?? {};
		const band = { aboveINR, upToINR, priceBasis, [end]: typed };
		this.changed.emit({ hsnRate: band.aboveINR === null && band.upToINR === null ? null : band });
	}

	/** What a document line prints; an entry without one yet starts as the first line, ticked. */
	setField(change: Partial<NonNullable<TaxRuleEntry['field']>>): void {
		this.changed.emit({ field: { ...(this.entry().field ?? NEW_FIELD), ...change } });
	}
}
