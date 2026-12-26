import { Component, computed, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { daysOnRoll, financialYearOf } from '@saha-textile/core-domain/payroll-rules';

import { shortDate } from '@core/purchasing/purchasing-format';
import { rupees } from '@features/accounts/ledger-helpers';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import { monthLabel } from './payroll-format';

import type { EmployeeWriteInput, OpeningPaySetup, SalaryStructureWrite } from '@saha-textile/contracts';

type Opening = NonNullable<EmployeeWriteInput['openingPay']>[number];
type OpeningMonth = Opening['months'][number];
type Figure = 'paidDays' | 'pfINR' | 'esiINR' | 'ptINR' | 'tdsINR' | 'bonusWagesINR' | 'bonusProvidedINR';
type Head = keyof SalaryStructureWrite;

const HEADS: readonly Head[] = ['basic', 'da', 'hra', 'special', 'conveyance', 'other'];
const DEDUCTIONS: readonly Figure[] = ['pfINR', 'esiINR', 'ptINR', 'tdsINR'];
const FIGURES: readonly Figure[] = ['paidDays', ...DEDUCTIONS, 'bonusWagesINR', 'bonusProvidedINR'];

const grossOf = (m: OpeningMonth): number => HEADS.reduce((sum, head) => sum + (m.heads[head] ?? 0), 0);
const deductedOf = (m: OpeningMonth): number => DEDUCTIONS.reduce((sum, key) => sum + (m[key] ?? 0), 0);

/** The months as they are saved: one with no pay typed is left out, and so is a year with none. */
export function openingPayKept(list: EmployeeWriteInput['openingPay']): Opening[] {
	return (list ?? [])
		.map((o) => ({ ...o, months: o.months.filter((m) => grossOf(m) > 0) }))
		.filter((o) => o.months.length > 0);
}

/** Whether the months can be saved: each year says where its figures come from, and no month deducts more than it paid. */
export function openingPayReady(list: EmployeeWriteInput['openingPay']): boolean {
	return openingPayKept(list).every(
		(o) => o.note.trim().length >= 3 && o.months.every((m) => deductedOf(m) <= grossOf(m) + 0.005),
	);
}

/**
 * GL-1: what this company paid the person before the books start, a column a month: the salary heads, the days paid,
 * the deductions and the bonus provided. It is this employer's own pay, so the year's tax, Form 16 and the bonus count
 * it with the payrolls run here. A month with no pay typed is not saved.
 */
@Component({
	selector: 'app-opening-pay-table',
	imports: [TranslocoModule, FormsModule, RouterLink, NumberDirective],
	templateUrl: './opening-pay-table.html',
})
export class OpeningPayTable {
	private readonly transloco = inject(TranslocoService);

	readonly setup = input<OpeningPaySetup | null>(null);
	readonly joinedOn = input('');
	readonly leftOn = input<string | null>(null);
	readonly value = input<EmployeeWriteInput['openingPay']>(undefined);
	readonly valueChange = output<Opening[]>();

	readonly heads = HEADS;
	readonly figures = FIGURES;
	readonly money = rupees;

	/** The months asked for: those before the books start that the person was employed in, and any already kept. */
	readonly months = computed(() => {
		const roll = { joinedOn: this.joinedOn(), leftOn: this.leftOn() || null };
		const asked = roll.joinedOn ? (this.setup()?.months ?? []).filter((m) => daysOnRoll(m, roll) > 0) : [];
		const kept = (this.value() ?? []).flatMap((o) => o.months.map((m) => m.month));
		return [...new Set([...asked, ...kept])].sort();
	});
	private readonly byMonth = computed(
		() => new Map((this.value() ?? []).flatMap((o) => o.months.map((m) => [m.month, m] as const))),
	);
	readonly note = computed(() => this.value()?.[0]?.note ?? '');
	readonly filled = computed(() => openingPayKept(this.value()).length > 0);
	/** The first month, once it is typed and others follow it: the rest can start as a copy of it. */
	readonly copyFrom = computed(() => {
		const [first, ...rest] = this.months();
		const month = first ? this.byMonth().get(first) : undefined;
		return month && rest.length && grossOf(month) > 0 ? month : null;
	});

	name(month: string): string {
		return monthLabel(month, this.transloco.getActiveLang());
	}

	day(on: string): string {
		return shortDate(on);
	}

	head(month: string, head: Head): number {
		return this.byMonth().get(month)?.heads[head] ?? 0;
	}

	figure(month: string, key: Figure): number {
		return this.byMonth().get(month)?.[key] ?? 0;
	}

	gross(month: string): string {
		const m = this.byMonth().get(month);
		return rupees(Math.round((m ? grossOf(m) : 0) * 100));
	}

	/** A month's deductions come to more than its pay: it can't be saved. */
	over(month: string): boolean {
		const m = this.byMonth().get(month);
		return !!m && deductedOf(m) > grossOf(m) + 0.005;
	}

	private daysOf(month: string): number {
		return daysOnRoll(month, { joinedOn: this.joinedOn(), leftOn: this.leftOn() || null });
	}

	/** A month as it starts: nothing paid yet, for every day the person was employed in it. */
	private blank(month: string): OpeningMonth {
		return { month, heads: { basic: 0 }, paidDays: this.daysOf(month) };
	}

	setHead(month: string, head: Head, value: unknown): void {
		const m = this.byMonth().get(month) ?? this.blank(month);
		this.put([{ ...m, heads: { ...m.heads, [head]: Math.max(0, Number(value) || 0) } }]);
	}

	setFigure(month: string, key: Figure, value: unknown): void {
		const m = this.byMonth().get(month) ?? this.blank(month);
		this.put([{ ...m, [key]: Math.max(0, Number(value) || 0) }]);
	}

	/** Every later month like the first, each for its own days when the first was paid in full. */
	copyFirst(): void {
		const first = this.copyFrom();
		if (!first) return;
		const full = first.paidDays >= this.daysOf(first.month);
		this.put(
			this.months()
				.filter((month) => month !== first.month)
				.map((month) => ({
					...first,
					month,
					heads: { ...first.heads },
					paidDays: full ? this.daysOf(month) : Math.min(first.paidDays, this.daysOf(month)),
				})),
		);
	}

	setNote(note: string): void {
		this.valueChange.emit((this.value() ?? []).map((o) => ({ ...o, note })));
	}

	/** The months put in place of the ones held, by financial year. */
	private put(months: readonly OpeningMonth[]): void {
		const all = new Map(this.byMonth());
		for (const m of months) all.set(m.month, m);
		const held = [...all.values()].sort((a, b) => a.month.localeCompare(b.month));
		const years = [...new Set(held.map((m) => financialYearOf(m.month)))];
		this.valueChange.emit(
			years.map((year) => ({
				year,
				note: this.note(),
				months: held.filter((m) => financialYearOf(m.month) === year),
			})),
		);
	}
}
