import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { dayAfter, monthEnd } from '@saha-textile/core-domain/days';
import { QueryClient, injectQuery, keepPreviousData } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { PAYROLL_KEYS, PayrollGateway } from '@core/accounts/payroll.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import { ExtraDayArrearsPopup } from './extra-day-arrears-popup';
import { injectPayFrom } from './pay-from';
import { monthShortLabel, payrollRefusal } from './payroll-format';

import type {
	ArrearsOn,
	EmployeeView,
	SalaryHead,
	SalaryRevisionInputValue,
	SalaryRevisionPreview,
} from '@saha-textile/contracts';

type Structure = EmployeeView['structure'];
export type RevisionKind = 'percent' | 'amount' | 'ctc' | 'heads';

/** The first day of the month after today's: where a revision usually starts. */
export const nextMonthStart = (today: string): string => dayAfter(monthEnd(today));

/**
 * Revise pay (brief 26 SR2, approved 2026-11-26): four ways in (a %, an amount, a new CTC kept locked, or head by
 * head), the breakup worked out by the API as it is typed (now, new and the change), any head typed over after, the
 * arrears and the checks; a decrease needs the person's agreement; Accept saves the new salary from its day.
 */
@Component({
	selector: 'app-revise-pay-popup',
	imports: [NumberDirective, TranslocoModule, FormsModule, DateBox, Select2, Select2OptionDirective],
	templateUrl: './revise-pay-popup.html',
})
export class RevisePayPopup {
	readonly active = inject(NgbActiveModal);
	private readonly gateway = inject(PayrollGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly modals = inject(NgbModal);

	/** A month in words in the reader's language (BN-3: English digits), "Oct 2026" or "অক্টোঃ 2026". */
	readonly monthWords = (yearMonth: string) => monthShortLabel(yearMonth, this.transloco.getActiveLang());
	readonly employee = signal<EmployeeView | null>(null);
	readonly kind = signal<RevisionKind>('percent');
	readonly pct = signal(8);
	readonly amount = signal(0);
	readonly per = signal<'month' | 'year'>('month');
	readonly ctcYear = signal(0);
	/** Head by head: the heads as typed. */
	readonly heads = signal<Structure>({ basic: 0, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 });
	/** Heads typed over after the figures appear. */
	readonly typed = signal<Partial<Record<SalaryHead, number>>>({});
	readonly lockCtc = signal(true);
	readonly from = injectPayFrom(nextMonthStart);
	private readonly fromBox = viewChild<DateBox>('fromBox');
	readonly reason = signal('');
	readonly agreed = signal(false);
	readonly busy = signal(false);

	start(e: EmployeeView): void {
		this.employee.set(e);
		this.ctcYear.set(e.ctcYearINR ?? 0);
		this.heads.set({ ...e.structure });
	}

	/** The revision as the API takes it. */
	readonly input = computed((): SalaryRevisionInputValue => {
		const kind = this.kind();
		const way =
			kind === 'percent'
				? { kind, pct: this.pct() }
				: kind === 'amount'
					? { kind, monthINR: this.per() === 'year' ? this.amount() / 12 : this.amount() }
					: kind === 'ctc'
						? { kind, yearINR: this.ctcYear() }
						: { kind, structure: this.heads() };
		return {
			way,
			from: this.from(),
			typed: kind === 'heads' ? {} : this.typed(),
			lockCtc: this.lockCtc(),
			reason: this.reason().trim() || 'Revision',
			agreed: this.agreed(),
		};
	});

	/** Whether what is typed can be worked out at all (a new CTC must be above nothing, the day one it may start on). */
	readonly ready = computed(
		() =>
			!!this.employee() &&
			!!this.from() &&
			!this.fromBox()?.invalid() &&
			(this.kind() !== 'ctc' || this.ctcYear() > 0),
	);

	readonly preview = injectQuery(() => ({
		queryKey: [...PAYROLL_KEYS.all, 'revision', this.employee()?.id ?? '', JSON.stringify(this.input())],
		queryFn: () => firstValueFrom(this.gateway.revisionPreview(this.employee()?.id ?? '', this.input())),
		enabled: this.ready(),
		placeholderData: keepPreviousData,
	}));

	readonly blocking = computed(() => (this.preview.data()?.checks ?? []).some((c) => c.blocking));

	/** Each check with its words; a day inside a month says what the month is paid, and the days to pick instead. */
	readonly checks = computed(() => {
		const inside = this.preview.data()?.insideMonth;
		return (this.preview.data()?.checks ?? []).map((c) => ({
			...c,
			...((c.code === 'cut_inside_month' || c.code === 'rise_inside_month') && inside
				? this.insideWords(c.code, inside)
				: { key: `rev_check_${c.code}`, words: { amount: c.inr.toLocaleString('en-IN') } }),
		}));
	});

	/** With no 1st left to start on (the person leaves before the next one) the check is said shortly. */
	private insideWords(
		code: 'cut_inside_month' | 'rise_inside_month',
		inside: NonNullable<SalaryRevisionPreview['insideMonth']>,
	) {
		const cut = code === 'cut_inside_month';
		const rupees = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
		const lang = this.transloco.getActiveLang();
		// A cut may start on either 1st; a rise that leaves the days before it alone starts on the next one.
		const starts = inside.starts.filter((day) => cut || day > inside.from).map((day) => shortDate(day));
		const long = cut && inside.daysBefore === 1 ? 'rev_cut_inside_month_one' : `rev_${code}`;
		return {
			key: starts.length ? long : `rev_check_${code}`,
			words: {
				amount: rupees(Math.abs(inside.fullINR - inside.byDaysINR)),
				month: this.monthWords(inside.from.slice(0, 7)),
				from: shortDate(inside.from),
				full: rupees(inside.fullINR),
				byDays: rupees(inside.byDaysINR),
				before: String(inside.daysBefore),
				start: new Intl.ListFormat(lang, { type: 'disjunction' }).format(starts),
			},
		};
	}

	setKind(kind: RevisionKind): void {
		this.kind.set(kind);
		this.typed.set({});
	}

	/** A head typed in the New column: over the worked-out figure, or (head by head) the head itself. */
	setHead(head: SalaryHead, value: unknown): void {
		const n = Math.max(0, Number(value) || 0);
		if (this.kind() === 'heads') this.heads.update((h) => ({ ...h, [head]: n }));
		else this.typed.update((t) => ({ ...t, [head]: n }));
	}

	/**
	 * Extra-day arrears brief (3 Dec 2026): a rise dated back to a month that paid an extra day from a day's pay asks how
	 * to pay its arrears first; Back leaves the rise unsaved.
	 */
	private async arrearsChoice(e: EmployeeView): Promise<ArrearsOn | null | undefined> {
		const arrears = this.preview.data()?.arrears;
		if (!arrears?.extraINR) return null;
		const popup = this.modals.open(ExtraDayArrearsPopup, { centered: true, size: 'lg' });
		(popup.componentInstance as ExtraDayArrearsPopup).start({
			people: [{ name: e.name, headsINR: arrears.inr, extraINR: arrears.extraINR, extraDays: arrears.extraDays }],
			total: 1,
			from: this.from(),
			paidIn: arrears.paidIn,
		});
		return popup.result.then(
			(pick: ArrearsOn) => pick,
			() => undefined,
		);
	}

	async accept(): Promise<void> {
		const e = this.employee();
		if (!e) return;
		const arrearsOn = await this.arrearsChoice(e);
		if (arrearsOn === undefined) return;
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.gateway.reviseSalary(e.id, {
					...this.input(),
					reason: this.reason().trim(),
					...(arrearsOn ? { arrearsOn } : {}),
				}),
			);
			await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
			// Closed with its answer first: a success message dismisses every open pop-up.
			this.active.close(true);
			this.notifier.showSuccess(this.transloco.translate('rev_accepted'));
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
