import { Component, computed, effect, inject, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { Select2, type Select2Data } from 'ng-select2-component';

import { booksRefusalKey } from '@core/accounts/books-refusal';
import { dateText } from '@core/date-rules/date-text';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import { CounterDesk } from './counter-desk';
import { leafBooksText, leafReturnText } from './leaf-words';

import type { CounterPaperPlan } from '@saha-textile/contracts';

/** A month that can't take the leaf, as the books' own refusal of it is called. */
const SHUT: Record<NonNullable<CounterPaperPlan['why']>, string> = {
	gst_filed: 'gst_filed',
	month_locked: 'period_locked',
	month_closed: 'period_closed_for_staff',
};

/**
 * "The paper invoice" on Create order while a sale is entered from a paper book (date rules, version 2, picture 3,
 * approved 26 Dec 2026): the book, the leaf's number and the day written on it, a warning when another bill looks the
 * same, and where the leaf goes when its own month is shut.
 */
@Component({
	selector: 'app-counter-paper',
	templateUrl: './counter-paper.html',
	imports: [TranslocoModule, FormsModule, Select2, NumberDirective, DateBox],
})
export class CounterPaper {
	private readonly desk = inject(CounterDesk);
	private readonly transloco = inject(TranslocoService);
	readonly paper = this.desk.paper;
	private readonly dayBox = viewChild(DateBox);

	readonly books = computed<Select2Data>(() =>
		this.paper.books().map((book) => ({ value: book.id, label: `${book.firstNumber} – ${book.lastNumber}` })),
	);
	private readonly say = (key: string, params?: Record<string, string>) => this.transloco.translate(key, params);

	/** The bill that has the same shop, day and amount. */
	readonly repeat = computed(() => {
		const plan = this.desk.leafPlan();
		return (
			plan?.repeat && {
				number: plan.repeat.number,
				amount: this.desk.rupees(this.desk.total()),
				day: dateText(this.paper.day()),
			}
		);
	});
	/** Where the leaf goes, when the books or the return take it elsewhere than on its own day. */
	readonly where = computed(() => {
		const plan = this.desk.leafPlan();
		if (!plan) return null;
		const sold = { day: this.paper.day(), plan };
		const [books, gst] = [leafBooksText(sold, this.say), leafReturnText(sold, this.say)];
		return books || gst ? { books, gst } : null;
	});
	/** Why the leaf can't be entered: the leaf itself, or no month that can take it. */
	readonly problem = computed(() => {
		const plan = this.desk.leafPlan();
		const shut = plan && !plan.booksOn && plan.why ? booksRefusalKey(`voucher_problem:${SHUT[plan.why]}`) : null;
		return this.paper.problem() ?? shut;
	});

	constructor() {
		effect(() => this.paper.dayStands.set(this.dayBox()?.invalid() === false));
	}
}
