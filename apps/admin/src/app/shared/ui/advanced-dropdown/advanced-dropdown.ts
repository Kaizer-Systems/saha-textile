import { ChangeDetectionStrategy, Component, ElementRef, input, output, viewChild } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';

import { ClickOutsideDirective } from '@shared/directives/out-side-directive';

import { DropdownList } from './dropdown-list/dropdown-list';
import { childrenOf, type DropdownOption, type DropdownOptionId, labelOf } from './dropdown-option';

/** Ids are compared as text: the catalogue's ids are words such as `cat_2051`, not numbers. */
const sameId = (one: unknown, other: unknown): boolean => String(one) === String(other);

@Component({
	selector: 'app-advanced-dropdown',
	templateUrl: './advanced-dropdown.html',
	styleUrls: ['./advanced-dropdown.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [ClickOutsideDirective, ReactiveFormsModule, DropdownList, TranslocoModule],
})
export class AdvancedDropdown<T extends DropdownOption = DropdownOption> {
	readonly dropdownContainer = viewChild.required<ElementRef>('dropdownContainer');
	readonly toggleButton = viewChild<ElementRef>('toggleButton');
	readonly items = viewChild<ElementRef>('items');

	readonly selectSingle = input<boolean>(false);
	readonly displayKey = input<string>('name');
	readonly subArrayKey = input<string>('');
	readonly options = input<readonly T[]>([]);
	/** The ids already chosen; compared as text. */
	readonly selectedOption = input<readonly unknown[]>([]);
	readonly position = input<string>('bottom');

	readonly selectedItem = output<DropdownOptionId<T>[]>();

	public isOpen = false;
	public optionsData: readonly T[] = [];
	public selectedPills: T[] = [];
	public selectedIds: DropdownOptionId<T>[] = [];
	public breadCrumbValues: T[] = [];
	public term = new FormControl('');

	/** The choice the page last handed over, and the one that stands: that one, or what was picked since. */
	private given?: readonly unknown[];
	private wanted: readonly unknown[] = [];

	constructor() {
		this.term.valueChanges.subscribe((data) => {
			if (data) {
				const term = data.toLowerCase();
				this.optionsData = this.options().filter((item) => this.hasValue(item, term));
			} else {
				this.optionsData = this.options();
			}
		});
	}

	/**
	 * A new choice from the page is shown in the order it came: a product's first category is its main one. Only a
	 * press is told to the page, never this: a page that heard a saved choice row by row took each half list for a pick,
	 * and a sale lost the rules of the categories still to come. When only the list itself is read again, what was
	 * picked meanwhile stays.
	 */
	ngOnChanges() {
		this.optionsData = this.options();
		if (this.selectedOption() !== this.given) {
			this.given = this.selectedOption();
			this.wanted = this.given ?? [];
		}
		// A page whose rows are still on their way hands over nothing at all.
		const rows = this.flat(this.options() ?? []);
		this.show(this.wanted.flatMap((id) => rows.find((row) => sameId(row.id, id)) ?? []));
	}

	/** The rows and every row under them. */
	private flat(rows: readonly T[]): T[] {
		return rows.flatMap((row) => [row, ...this.flat(this.children(row))]);
	}

	/** New lists each time, so whoever holds the last one can compare the two. */
	private show(rows: T[]): void {
		this.selectedPills = rows;
		this.selectedIds = rows.map((row) => row.id as DropdownOptionId<T>);
	}

	private pick(rows: T[]): void {
		this.show(rows);
		this.wanted = this.selectedIds;
		this.selectedItem.emit(this.selectedIds);
	}

	/** A row matches the search (`term`, lower case) when its label does, or any row under it. */
	hasValue(item: T, term: string): boolean {
		return (
			this.label(item).toLowerCase().includes(term) ||
			this.children(item).some((child) => this.hasValue(child, term))
		);
	}

	label(item: T): string {
		return labelOf(item, this.displayKey());
	}

	children(item: T): T[] {
		return childrenOf(item, this.subArrayKey());
	}

	toggleDropdown(_event: Event) {
		this.isOpen = !this.isOpen;
		let selector = this.dropdownContainer().nativeElement.querySelector('.dropdown-open');
		if (this.position() == 'bottom') {
			selector.style.bottom = 'auto';
			selector.style.top = '100%';
		} else {
			selector.style.bottom = '100%';
			selector.style.top = 'auto';
		}
	}

	/** A press picks a row, or takes it off when it is picked already; a box for one row holds the last one pressed. */
	onSelect(data: T) {
		if (this.selectSingle()) this.pick([data]);
		else if (this.selectedPills.some((row) => sameId(row.id, data.id))) this.removeItem(data);
		else this.pick([...this.selectedPills, data]);
	}

	removeItem(data: T) {
		this.pick(this.selectedPills.filter((row) => !sameId(row.id, data.id)));
	}

	subItemClicked(data: T) {
		this.isOpen = true;
		const children = this.children(data);
		if (!children.length) return;
		this.breadCrumbValues.push(data);
		this.optionsData = children;
	}

	changeTo(data: T) {
		const subArrayKey = this.subArrayKey();
		if (subArrayKey) {
			this.optionsData = this.children(data);
			this.breadCrumbValues.splice(
				this.breadCrumbValues.indexOf(data) + 1,
				this.breadCrumbValues.length - this.breadCrumbValues.indexOf(data),
			);
		}
	}

	clearOptions() {
		this.optionsData = this.options();
		this.breadCrumbValues = [];
	}

	clickOutside(): void {
		this.isOpen = false;
	}
}
