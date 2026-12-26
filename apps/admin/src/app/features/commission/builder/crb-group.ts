import { Component, computed, inject, input, output } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbDropdownModule } from '@ng-bootstrap/ng-bootstrap';
import { COMMISSION_FIELD_TYPES } from '@saha-textile/core-domain/commission';
import { Select2, type Select2Option, type Select2SearchEvent } from 'ng-select2-component';

import {
	COMMISSION_FIELD_GROUPS,
	commissionFieldGroup,
	commissionFieldKey,
	commissionOperators,
	commissionValueShape,
	newCondition,
	newGroup,
} from '@core/commission/blocks';
import { CommissionPicks } from '@core/commission/commission-picks';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import type {
	CommissionCondition,
	CommissionConditionField,
	CommissionConditionGroup,
	CommissionConditionValue,
	RuleOperator,
} from '@saha-textile/contracts';

/** The lists a condition's value is picked from, read once by the builder page. */
export interface CrbLists {
	categories: Select2Option[];
	shops: Select2Option[];
	designations: Select2Option[];
	people: Select2Option[];
}
export const NO_CRB_LISTS: CrbLists = { categories: [], shops: [], designations: [], people: [] };

const PAID_BY = ['cash', 'upi', 'card', 'wallet', 'giftCard'] as const;
const NONE: string[] = [];
/** As the engine names the days (`monday`), Sunday first as a week reads in the admin's calendars. */
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

/**
 * The conditions of an "If" block in the commission rule builder (pictures c1 and c2): the shared rule builder's
 * conditions (decision S1), joined with AND or OR, groups inside groups. Each condition picks what to look at from the
 * field menu (the line, the bill, the salesman, the month: the builder's own custom menu, kept as the dropdowns brief
 * decided), an operator that suits it, and a value of the right kind. Every list is the theme dropdown; a value with
 * known choices (categories, shops, designations, people, how it was paid, the day of the week) is picked, not typed;
 * a product and a sale event are picked from the theme dropdown with its search box asking the server (`CommissionPicks`).
 * A condition the checks flagged is outlined. Edits are emitted upward as a new group; nothing here keeps state.
 */
@Component({
	selector: 'app-crb-group',
	templateUrl: './crb-group.html',
	imports: [DateBox, FormsModule, NgbDropdownModule, NumberDirective, Select2, TranslocoModule],
})
export class CrbGroup {
	private readonly transloco = inject(TranslocoService);
	private readonly picks = inject(CommissionPicks);

	readonly group = input.required<CommissionConditionGroup>();
	readonly readOnly = input(false);
	readonly errorIds = input<ReadonlySet<string>>(new Set());
	readonly lists = input<CrbLists>(NO_CRB_LISTS);
	/** True for the top group of an "If" (its first condition says IF; nested groups say Group). */
	readonly top = input(true);
	/** The add-condition and and/or controls; the top group of an "If" shows them at the block's bottom. */
	readonly controls = input(true);
	readonly groupChange = output<CommissionConditionGroup>();

	/** The language's words, so lists worked out here read again when the language changes. */
	private readonly words = toSignal(this.transloco.selectTranslation(), { initialValue: {} });
	/**
	 * Each list a theme dropdown is handed, kept until the language or the page's lists change: a dropdown given a new
	 * list on every check of the page would draw itself again each time.
	 */
	private readonly kept = computed(() => {
		this.words();
		this.lists();
		return new Map<string, Select2Option[] | null>();
	});

	readonly fieldGroups = COMMISSION_FIELD_GROUPS;
	readonly fieldKey = commissionFieldKey;
	readonly groupOf = commissionFieldGroup;
	readonly joinLabel = computed(() => (this.group().join === 'all' ? 'ship_and' : 'ship_or'));
	readonly joinOptions = computed<Select2Option[]>(() => {
		this.words();
		return [
			{ value: 'all', label: this.transloco.translate('ship_join_all') },
			{ value: 'any', label: this.transloco.translate('ship_join_any') },
		];
	});
	readonly yesNo = computed<Select2Option[]>(() => {
		this.words();
		return [
			{ value: 'yes', label: this.transloco.translate('yes') },
			{ value: 'no', label: this.transloco.translate('no') },
		];
	});

	private keep(key: string, make: () => Select2Option[] | null): Select2Option[] | null {
		const kept = this.kept();
		if (!kept.has(key)) kept.set(key, make());
		return kept.get(key) ?? null;
	}

	operatorOptions(field: CommissionConditionField): Select2Option[] {
		const type = COMMISSION_FIELD_TYPES[field];
		return this.keep(`op:${type}`, () =>
			commissionOperators(type).map((op) => ({ value: op, label: this.transloco.translate(`ship_op_${op}`) })),
		) as Select2Option[];
	}

	/** The known choices of a field's value; null when it is typed. */
	choices(field: CommissionConditionField): Select2Option[] | null {
		// A product's or a sale event's list is what its search found, the same list until the next answer.
		const searched = this.picks.kindOf(field);
		if (searched) return this.picks.options(searched);
		return this.keep(`choices:${field}`, () => this.choicesOf(field));
	}

	/** A field whose dropdown asks the server as its search box is typed in (a product, a sale event). */
	searches(field: CommissionConditionField): boolean {
		return this.picks.kindOf(field) !== null;
	}

	search(field: CommissionConditionField, event: Select2SearchEvent): void {
		const kind = this.picks.kindOf(field);
		if (kind) this.picks.ask(kind, event.search);
	}

	private choicesOf(field: CommissionConditionField): Select2Option[] | null {
		const lists = this.lists();
		const t = (key: string) => this.transloco.translate(key);
		switch (field) {
			case 'line.category':
			case 'line.mainCategory':
				// A reader who can't read the categories types an id, as for a product.
				return lists.categories.length ? lists.categories : null;
			case 'line.soldBy':
				return [
					{ value: 'piece', label: t('ship_sold_by_piece') },
					{ value: 'metre', label: t('ship_sold_by_metre') },
				];
			case 'bill.paidBy':
				return PAID_BY.map((value) => ({ value, label: t(`ord_method_${value}`) }));
			case 'bill.store':
				return lists.shops.length ? lists.shops : null;
			case 'salesman.designation':
				return lists.designations.length ? lists.designations : null;
			case 'salesman.person':
				return lists.people.length ? lists.people : null;
			case 'month.dayOfWeek':
				return WEEKDAYS.map((value, index) => ({ value, label: this.weekday(index) }));
			default:
				return null;
		}
	}

	/** A weekday's name in the reader's language; 7 January 2024 was a Sunday. */
	private weekday(index: number): string {
		const lang = this.transloco.getActiveLang() === 'bn' ? 'bn-IN' : 'en-GB';
		return new Date(Date.UTC(2024, 0, 7 + index)).toLocaleDateString(lang, { weekday: 'long', timeZone: 'UTC' });
	}

	/**
	 * What the value box shows: yes/no, a number, a range, a day, two days, a text, a comma list, or a pick from the
	 * field's choices (one, or several for "is one of").
	 */
	shape(condition: CommissionCondition): string | null {
		if (!condition.field || !condition.op) return null;
		const base = commissionValueShape(COMMISSION_FIELD_TYPES[condition.field], condition.op);
		if (base === null) return null;
		if (this.choices(condition.field)) return base === 'list' ? 'choices' : 'choice';
		return base;
	}

	replace(index: number, item: CommissionCondition | CommissionConditionGroup | null): void {
		const items = [...this.group().items];
		if (item === null) items.splice(index, 1);
		else items[index] = item;
		this.groupChange.emit({ ...this.group(), items });
	}

	setJoin(join: 'all' | 'any'): void {
		this.groupChange.emit({ ...this.group(), join });
	}

	addCondition(): void {
		this.groupChange.emit({ ...this.group(), items: [...this.group().items, newCondition()] });
	}

	addGroup(): void {
		const join = this.group().join === 'all' ? 'any' : 'all';
		this.groupChange.emit({ ...this.group(), items: [...this.group().items, newGroup(join)] });
	}

	setField(index: number, condition: CommissionCondition, field: CommissionConditionField): void {
		const type = COMMISSION_FIELD_TYPES[field];
		// Every field type has operators; the first is where a new condition starts.
		const op = commissionOperators(type)[0] as RuleOperator;
		this.replace(index, { ...condition, field, op, value: type === 'boolean' ? true : null });
	}

	setOperator(index: number, condition: CommissionCondition, op: RuleOperator): void {
		if (!condition.field || op === condition.op) return;
		const type = COMMISSION_FIELD_TYPES[condition.field];
		const keep = !!condition.op && commissionValueShape(type, condition.op) === commissionValueShape(type, op);
		this.replace(index, { ...condition, op, value: keep ? condition.value : null });
	}

	setValue(index: number, condition: CommissionCondition, value: CommissionConditionValue | null): void {
		this.replace(index, { ...condition, value });
	}

	/** Several picked from a field's choices; none picked is no value yet. */
	setChoices(index: number, condition: CommissionCondition, picked: unknown): void {
		const list = Array.isArray(picked) ? picked.map(String) : [];
		this.setValue(index, condition, list.length ? list : null);
	}

	/** Comma-separated words as a list, blanks dropped. */
	listOf(text: string): string[] | null {
		const list = text
			.split(',')
			.map((part) => part.trim())
			.filter(Boolean);
		return list.length ? list : null;
	}

	listText(value: CommissionConditionValue | null): string {
		return Array.isArray(value) ? value.join(', ') : typeof value === 'string' ? value : '';
	}

	/** The same list each time, so a theme dropdown is not handed a new value on every check of the page. */
	selectedList(value: CommissionConditionValue | null): string[] {
		return Array.isArray(value) ? (value as string[]) : NONE;
	}

	numberOf(text: unknown): number | null {
		const n = Number(text);
		return text === '' || text === null || !Number.isFinite(n) ? null : n;
	}

	rangeOf(value: CommissionConditionValue | null): [number | null, number | null] {
		return Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'number')
			? [value[0] as number, value[1] as number]
			: [null, null];
	}

	setRange(index: number, condition: CommissionCondition, side: 0 | 1, text: unknown): void {
		const range = this.rangeOf(condition.value);
		range[side] = this.numberOf(text);
		this.setValue(index, condition, range[0] !== null && range[1] !== null ? [range[0], range[1]] : null);
	}

	/** The two days of a "between" on a date; a half-filled pair is kept on the screen until both are there. */
	private readonly halfDays = new Map<string, [string, string]>();

	daysOf(condition: CommissionCondition): [string, string] {
		const value = condition.value;
		if (Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'string'))
			return [value[0] as string, value[1] as string];
		return this.halfDays.get(condition.id) ?? ['', ''];
	}

	setDay(index: number, condition: CommissionCondition, side: 0 | 1, day: string): void {
		const days = [...this.daysOf(condition)] as [string, string];
		days[side] = day;
		this.halfDays.set(condition.id, days);
		this.setValue(index, condition, days[0] && days[1] ? [days[0], days[1]] : null);
	}

	asCondition(item: CommissionCondition | CommissionConditionGroup): CommissionCondition {
		return item as CommissionCondition;
	}

	asGroup(item: CommissionCondition | CommissionConditionGroup): CommissionConditionGroup {
		return item as CommissionConditionGroup;
	}
}
