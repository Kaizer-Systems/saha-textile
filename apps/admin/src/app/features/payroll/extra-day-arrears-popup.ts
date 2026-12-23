import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';

import { rangeWords, weekdayDate } from './attendance-words';
import { monthLabel } from './payroll-format';

import type { ArrearsOn, ExtraDayArrears } from '@saha-textile/contracts';

/** One person in the popup: their arrears on the heads, and their extra days with what topping them up adds. */
export interface ExtraArrearsPerson {
	name: string;
	headsINR: number;
	extraINR: number;
	extraDays: readonly ExtraDayArrears[];
}

const money = (inr: number) => inr.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Extra-day arrears brief (approved 3 Dec 2026, XA-D1–D5): asked when a pay rise dated back reaches a month that paid
 * an extra day from a day of the old salary. One person (Revise pay › Accept) lists its days; a cycle (Increments ›
 * Accept N selected) lists the people it applies to. Nothing is picked when it opens (XA-D1): Save waits for a pick,
 * and closes with it; Back saves nothing.
 */
@Component({
	selector: 'app-extra-day-arrears-popup',
	imports: [TranslocoModule],
	templateUrl: './extra-day-arrears-popup.html',
})
export class ExtraDayArrearsPopup {
	readonly active = inject(NgbActiveModal);
	private readonly transloco = inject(TranslocoService);

	readonly people = signal<readonly ExtraArrearsPerson[]>([]);
	/** Everyone the Save covers: one for Revise pay, the rows selected for a cycle. */
	readonly total = signal(1);
	readonly from = signal('');
	readonly paidIn = signal('');
	readonly pick = signal<ArrearsOn | null>(null);

	readonly one = computed(() => (this.total() === 1 ? (this.people()[0] ?? null) : null));
	readonly headsINR = computed(() => this.people().reduce((sum, p) => sum + p.headsINR, 0));
	readonly extraINR = computed(() => this.people().reduce((sum, p) => sum + p.extraINR, 0));
	/** The people in the cycle with no such extra days, whose arrears stay on the heads. */
	readonly others = computed(() => this.total() - this.people().length);
	readonly money = money;
	readonly day = (iso: string) => weekdayDate(iso).slice(0, -5);
	/** The run the arrears go with, in the reader's language (BN-3: English digits): "December 2026", "ডিসেম্বর 2026". */
	readonly month = (yearMonth: string) => monthLabel(yearMonth, this.transloco.getActiveLang());

	start(input: { people: readonly ExtraArrearsPerson[]; total: number; from: string; paidIn: string }): void {
		this.people.set(input.people);
		this.total.set(input.total);
		this.from.set(input.from);
		this.paidIn.set(input.paidIn);
	}

	/** A day's rules in words: "2× a day's pay", "10% of a day's pay", "Fixed ₹500". */
	rules(d: ExtraDayArrears): string {
		return d.pays
			.map((p) =>
				p.kind === 'multiple'
					? this.transloco.translate('xa_rule_times', { times: p.times })
					: p.kind === 'percent'
						? this.transloco.translate('xa_rule_percent', { percent: p.percent })
						: this.transloco.translate('xa_rule_fixed', { amount: p.amountINR.toLocaleString('en-IN') }),
			)
			.join(', ');
	}

	/** A person's days for the cycle's table: "15 Nov (2×)", the year left off (weekday names differ in length). */
	days(p: ExtraArrearsPerson): string {
		return p.extraDays
			.filter((d) => d.differenceINR > 0)
			.map((d) => `${rangeWords(d.day, '').slice(0, -5)} (${this.rules(d)})`)
			.join(', ');
	}

	save(): void {
		const pick = this.pick();
		if (pick) this.active.close(pick);
	}
}
