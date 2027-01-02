import { Component, computed, inject, signal, type TemplateRef } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { hasLeft, wasGiven } from '@saha-textile/core-domain/payroll-rules';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Option } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { PAYROLL_KEYS, PayrollGateway } from '@core/accounts/payroll.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { sendOrBookOn } from '@features/accounts/book-on';
import { askingOverLimit } from '@features/accounts/cash-over-limit';
import { askUndo } from '@features/accounts/document-undo';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { monthLabel, payrollRefusal } from './payroll-format';
import { payingFrom } from './payroll-run-page';

import type { AdvanceSchedule, PayrollOverpayment } from '@saha-textile/contracts';

/**
 * What was paid over, as a first figure for the form: the month's net pay for the days paid beyond the days employed,
 * to the whole rupee and never above the net. The person recording it types the real figure over it.
 */
export function paidOverGuess(o: Pick<PayrollOverpayment, 'netPaise' | 'paidDays' | 'daysEmployed'>): number {
	if (o.paidDays <= 0) return 0;
	const share = Math.max(0, o.paidDays - o.daysEmployed) / o.paidDays;
	return Math.min(o.netPaise, Math.round((o.netPaise * share) / 100) * 100) / 100;
}

/** An advance's state: still being recovered, or all recovered. */
export function advanceState(a: Pick<AdvanceSchedule, 'leftPaise'>): 'recovering' | 'recovered' {
	return a.leftPaise > 0 ? 'recovering' : 'recovered';
}

/**
 * Advances and loans (accounts brief S9): everyone given an advance, and one person's schedule (each month's recovery,
 * actual from posted payrolls and planned after). Giving one pays it from cash or bank to Staff advance. Paid over
 * lists everyone a month already run paid for more days than they were employed: the money is recorded for recovery
 * (the payroll takes it back like an advance). What someone who has left still owes, of either, is received back or
 * written off: the last pay takes the whole balance within the limit on deductions, and nothing follows it. So is a
 * cash shortage someone on the roll repays in cash, which no payroll takes.
 */
@Component({
	selector: 'app-advances-page',
	imports: [
		DateBox,
		NumberDirective,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		RouterLink,
		HasPermissionDirective,
		Select2,
		ReadFailed,
	],
	templateUrl: './advances-page.html',
})
export class AdvancesPage {
	private readonly gateway = inject(PayrollGateway);
	private readonly ledger = inject(LedgerGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);

	readonly money = rupees;
	readonly state = advanceState;
	/** Only an advance given has an undo here: a cash shortage and money paid over rest on other papers. */
	readonly wasGiven = wasGiven;
	readonly employeeId = toSignal(this.route.paramMap.pipe(map((p) => p.get('employeeId') ?? '')), {
		initialValue: '',
	});
	readonly list = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.advances,
		queryFn: () => firstValueFrom(this.gateway.advances()),
		enabled: !this.employeeId(),
	}));
	readonly one = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.advance(this.employeeId()),
		queryFn: () => firstValueFrom(this.gateway.advance(this.employeeId())),
		enabled: !!this.employeeId(),
	}));
	readonly employees = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.employees,
		queryFn: () => firstValueFrom(this.gateway.employees()),
	}));
	readonly chart = injectQuery(() => ({
		queryKey: LEDGER_KEYS.chart,
		queryFn: () => firstValueFrom(this.ledger.chart()),
	}));
	readonly banks = computed(() => {
		const chart = this.chart.data();
		return chart ? payingFrom(chart) : [];
	});
	readonly staff = computed(() => (this.employees.data() ?? []).filter((e) => !hasLeft(e, todayInIndia())));

	/** The list's two tabs: advances given, and money paid over for months already run. */
	readonly tab = signal<'advances' | 'paid_over'>('advances');
	readonly overpayments = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.overpayments,
		queryFn: () => firstValueFrom(this.gateway.overpayments()),
		enabled: !this.employeeId(),
	}));
	readonly recording = signal<PayrollOverpayment | null>(null);
	readonly record = signal({ amountINR: 0, perMonthINR: 0, note: '' });
	readonly settling = signal<{ employeeId: string; name: string; left: boolean } | null>(null);
	/** Its day is empty until the box puts India's today there, by the API's clock; so is an advance's below. */
	readonly settle = signal({
		how: 'collected' as 'collected' | 'written_off',
		amountINR: 0,
		on: '',
		ledgerId: '',
		reason: '',
	});
	readonly howOptions = computed<Select2Option[]>(() => [
		{ value: 'collected', label: this.transloco.translate('payroll_paid_over_collected') },
		{ value: 'written_off', label: this.transloco.translate('payroll_paid_over_written_off') },
	]);
	readonly settleReady = computed(() => {
		const s = this.settle();
		return s.amountINR > 0 && s.reason.trim().length >= 3 && !!s.on && (s.how === 'written_off' || !!s.ledgerId);
	});

	/** The person a row is about, for their version and what they still owe. */
	person(employeeId: string) {
		return this.employees.data()?.find((e) => e.id === employeeId) ?? null;
	}

	/** Whether a person's last day is behind them; someone working their notice is paid and recovered from as before. */
	gone(employeeId: string): boolean {
		const e = this.person(employeeId);
		return !!e && hasLeft(e, todayInIndia());
	}

	/** What someone who has left still owes (an advance, a loan or money paid over): received back or written off. */
	owedAfterLeaving(employeeId: string): number {
		const e = this.person(employeeId);
		return e && this.gone(employeeId) ? Math.round(e.advanceDueINR * 100) : 0;
	}

	/** What someone on the roll is to repay in cash (a cash shortage): received back or written off here as well. */
	owedInCash(employeeId: string): number {
		const e = this.person(employeeId);
		return e && !this.gone(employeeId) ? Math.round((e.repayInCashINR ?? 0) * 100) : 0;
	}

	/** The same for a row of money paid over, once it is recorded. */
	owes(o: PayrollOverpayment): number {
		return o.recordedPaise === null ? 0 : this.owedAfterLeaving(o.employeeId);
	}

	patchRecord(fields: Partial<ReturnType<AdvancesPage['record']>>): void {
		this.record.update((r) => ({ ...r, ...fields }));
	}

	patchSettle(fields: Partial<ReturnType<AdvancesPage['settle']>>): void {
		this.settle.update((s) => ({ ...s, ...fields }));
	}

	openRecord(template: TemplateRef<unknown>, o: PayrollOverpayment): void {
		this.recording.set(o);
		this.record.set({ amountINR: paidOverGuess(o), perMonthINR: 0, note: '' });
		this.modal = this.modals.open(template, { centered: true });
	}

	openSettle(template: TemplateRef<unknown>, o: Pick<PayrollOverpayment, 'employeeId' | 'name'>): void {
		const left = this.owedAfterLeaving(o.employeeId);
		this.settling.set({ employeeId: o.employeeId, name: o.name, left: left > 0 });
		const amountINR = (left || this.owedInCash(o.employeeId)) / 100;
		this.settle.set({ how: 'collected', amountINR, on: '', ledgerId: '', reason: '' });
		this.modal = this.modals.open(template, { centered: true });
	}

	private refusal(error: unknown): string {
		return payrollRefusal(error, this.transloco);
	}

	/** After money paid over is recorded or settled: the lists, the person and their schedule are read again. */
	private async done(word: string): Promise<void> {
		this.notifier.showSuccess(this.transloco.translate(word));
		await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
		this.modal?.close();
	}

	async saveRecord(): Promise<void> {
		const o = this.recording();
		if (!o) return;
		const version = this.person(o.employeeId)?.version ?? 0;
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.recordOverpayment(o.month, o.employeeId, { ...this.record(), version }));
			await this.done('payroll_paid_over_recorded');
		} catch (error) {
			this.notifier.showError(this.refusal(error));
		} finally {
			this.busy.set(false);
		}
	}

	async saveSettle(): Promise<void> {
		const o = this.settling();
		if (!o) return;
		const { ledgerId, ...rest } = this.settle();
		const version = this.person(o.employeeId)?.version ?? 0;
		this.busy.set(true);
		try {
			const write = { ...rest, ledgerId: rest.how === 'collected' ? ledgerId : null, version };
			await sendOrBookOn(this.modals, (bookOn) =>
				firstValueFrom(
					this.gateway.settleOverpayment(o.employeeId, { ...write, ...(bookOn ? { bookOn } : {}) }),
				),
			);
			await this.done('payroll_paid_over_settled');
		} catch (error) {
			// Paid back in cash at the limit on cash from one person, or refused by the books: in their own words.
			this.notifier.showError(this.refusal(error));
		} finally {
			this.busy.set(false);
		}
	}
	/** Give an advance: Employee and Paid from as theme dropdowns (brief "Dropdowns, alerts and screen polish", dd-u_adv_give). */
	readonly staffOptions = computed<Select2Option[]>(() => [
		{ value: '', label: '—' },
		...this.staff().map((e) => ({ value: e.id, label: e.name })),
	]);
	readonly bankOptions = computed<Select2Option[]>(() => [
		{ value: '', label: '—' },
		...this.banks().map((b) => ({ value: b.id, label: b.name })),
	]);
	readonly form = signal({
		employeeId: '',
		amountINR: 0,
		givenOn: '',
		ledgerId: '',
		perMonthINR: 0,
		note: '',
	});
	readonly busy = signal(false);
	private modal: NgbModalRef | null = null;

	month(m: string): string {
		return monthLabel(m, this.transloco.getActiveLang());
	}

	day(date: string): string {
		return shortDate(date);
	}

	given(a: AdvanceSchedule): number {
		return a.given.reduce((s, g) => s + g.amountPaise, 0);
	}

	patch(fields: Partial<ReturnType<AdvancesPage['form']>>): void {
		this.form.update((f) => ({ ...f, ...fields }));
	}

	open(template: TemplateRef<unknown>): void {
		this.form.set({
			employeeId: this.employeeId(),
			amountINR: 0,
			givenOn: '',
			ledgerId: '',
			perMonthINR: 0,
			note: '',
		});
		this.modal = this.modals.open(template, { centered: true });
	}

	/** Undoes an advance given by mistake, with a reason: its payment is turned round and the person doesn't owe it. */
	async undo(schedule: AdvanceSchedule, advance: AdvanceSchedule['given'][number]): Promise<void> {
		const done = await askUndo(this.modals, this.transloco, {
			title: 'payroll_advance_undo_title',
			body: 'payroll_advance_undo_body',
			params: { amount: this.money(advance.amountPaise), date: this.day(advance.givenOn), name: schedule.name },
			act: (reason) => firstValueFrom(this.gateway.undoAdvance(schedule.employeeId, advance.id, { reason })),
		});
		if (!done) return;
		await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
		this.notifier.showSuccess(this.transloco.translate('undo_done'));
	}

	async give(): Promise<void> {
		const { employeeId, ...write } = this.form();
		const version = this.employees.data()?.find((e) => e.id === employeeId)?.version ?? 0;
		this.busy.set(true);
		try {
			const send = askingOverLimit(this.modals, (cashOverLimit, bookOn: string | null) =>
				firstValueFrom(
					this.gateway.giveAdvance(employeeId, {
						...write,
						cashOverLimit,
						version,
						...(bookOn ? { bookOn } : {}),
					}),
				),
			);
			await sendOrBookOn(this.modals, send);
			this.notifier.showSuccess(this.transloco.translate('payroll_advance_given'));
			await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
			this.modal?.close();
		} catch (error) {
			this.notifier.showError(this.refusal(error));
		} finally {
			this.busy.set(false);
		}
	}
}
