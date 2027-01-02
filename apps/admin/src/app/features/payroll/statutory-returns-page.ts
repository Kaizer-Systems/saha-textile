import { Component, computed, inject, signal, type TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Option } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { PAYROLL_KEYS, PayrollGateway } from '@core/accounts/payroll.gateway';
import { saveBlob, shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { sendOrBookOn } from '@features/accounts/book-on';
import { askUndo } from '@features/accounts/document-undo';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { translateCount } from '@shared/pipes/language.pipes';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { currentMonth } from './attendance-page';
import { yearOf } from './employees-page';
import { monthLabel, payrollRefusal, periodLabel, returnName, splitReturns } from './payroll-format';
import { stateName } from './payroll-rules-page';
import { BANK_GROUPS, payingFrom } from './payroll-run-page';

import type { LateContribution, StatutoryReturn } from '@saha-textile/contracts';

/**
 * Statutory returns (accounts brief S7): PF ECR, ESI, professional tax and the labour welfare fund each month, TDS on
 * salary each quarter; each with its due day, the file its portal takes, and a filed mark with the portal's reference.
 * A monthly return is paid here too: Record payment takes the challan (the day, the bank, its number, what it pays of
 * the return, and any interest and damages); several challans may pay one return. Paid late lists the employees' own
 * PF and ESI of a financial year with the day each was due and the day it was paid.
 */
@Component({
	selector: 'app-statutory-returns-page',
	imports: [
		DateBox,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		HasPermissionDirective,
		Select2,
		NumberDirective,
		ReadFailed,
	],
	templateUrl: './statutory-returns-page.html',
})
export class StatutoryReturnsPage {
	private readonly gateway = inject(PayrollGateway);
	private readonly ledger = inject(LedgerGateway);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);

	readonly money = rupees;
	readonly tab = signal<'due' | 'filed' | 'late'>('due');
	readonly returns = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.statutory,
		queryFn: () => firstValueFrom(this.gateway.statutory()),
	}));
	readonly split = computed(() => splitReturns(this.returns.data() ?? []));
	readonly shown = computed(() => {
		const tab = this.tab();
		return tab === 'late' ? [] : this.split()[tab];
	});

	/** Record payment: the bank accounts a challan is paid from (a fund or a State is never paid in cash). */
	readonly chart = injectQuery(() => ({
		queryKey: LEDGER_KEYS.chart,
		queryFn: () => firstValueFrom(this.ledger.chart()),
	}));
	readonly bankOptions = computed<Select2Option[]>(() => {
		const chart = this.chart.data();
		return [
			{ value: '', label: '—' },
			...(chart ? payingFrom(chart, BANK_GROUPS) : []).map((b) => ({ value: b.id, label: b.name })),
		];
	});
	readonly paying = signal<StatutoryReturn | null>(null);
	/** Its day is empty until the box puts India's today there, by the API's clock; so is Filed on below. */
	readonly payment = signal({
		paidOn: '',
		reference: '',
		amountINR: 0,
		paidFromLedgerId: '',
		interestINR: 0,
		damagesINR: 0,
	});
	/** A challan needs its number and its bank, and pays something: of the return, or interest or damages alone. */
	readonly payReady = computed(() => {
		const p = this.payment();
		return (
			!!p.reference.trim() && !!p.paidFromLedgerId && p.amountINR + p.interestINR + p.damagesINR > 0 && !!p.paidOn
		);
	});

	/** Paid late: this financial year and the one before. */
	readonly years = [
		yearOf(currentMonth()),
		yearOf(`${Number(currentMonth().slice(0, 4)) - 1}${currentMonth().slice(4)}`),
	];
	readonly yearOptions: Select2Option[] = this.years.map((year) => ({ value: year, label: year }));
	readonly lateYear = signal(this.years[0] as string);
	readonly late = injectQuery(() => ({
		queryKey: [...PAYROLL_KEYS.statutory, 'late', this.lateYear()],
		queryFn: () => firstValueFrom(this.gateway.statutoryLate(this.lateYear())),
		enabled: this.tab() === 'late',
	}));
	readonly filing = signal<StatutoryReturn | null>(null);
	readonly reference = signal('');
	readonly filedOn = signal('');
	readonly busy = signal(false);
	private modal: NgbModalRef | null = null;

	period(r: StatutoryReturn): string {
		return periodLabel(r, this.transloco.getActiveLang());
	}

	name(r: StatutoryReturn): string {
		return returnName(r, this.transloco);
	}

	readonly stateName = stateName;

	filingName(): string {
		const r = this.filing();
		if (!r) return '';
		const name = this.name(r);
		return r.stateCode ? `${name} · ${stateName(r.stateCode)}` : name;
	}

	day(date: string | null): string {
		return shortDate(date);
	}

	/** A month in the reader's words, for the Paid late list. */
	month(period: string): string {
		return monthLabel(period, this.transloco.getActiveLang());
	}

	/** What a return's challans have still to pay. */
	left(r: StatutoryReturn): number {
		return Math.max(0, r.amountPaise - (r.paidPaise ?? 0));
	}

	payingName(): string {
		const r = this.paying();
		if (!r) return '';
		const name = this.name(r);
		return `${r.stateCode ? `${name} · ${stateName(r.stateCode)}` : name} · ${this.period(r)}`;
	}

	/** A late row's last column: on time, not paid yet, or the days late. */
	lateness(row: LateContribution): string {
		if (!row.daysLate)
			return this.transloco.translate(row.paidOn ? 'payroll_statutory_on_time' : 'payroll_statutory_not_paid');
		const days = translateCount(this.transloco, 'days_late', row.daysLate);
		return row.paidOn ? days : `${this.transloco.translate('payroll_statutory_not_paid')} · ${days}`;
	}

	patchPayment(fields: Partial<ReturnType<StatutoryReturnsPage['payment']>>): void {
		this.payment.update((p) => ({ ...p, ...fields }));
	}

	/** Record payment opens on what is still payable, today by the API's clock, with no challan typed. */
	openPay(template: TemplateRef<unknown>, r: StatutoryReturn): void {
		this.paying.set(r);
		this.payment.set({
			paidOn: '',
			reference: '',
			amountINR: this.left(r) / 100,
			paidFromLedgerId: '',
			interestINR: 0,
			damagesINR: 0,
		});
		this.modal = this.modals.open(template, { centered: true });
	}

	async recordPayment(): Promise<void> {
		const r = this.paying();
		if (!r || r.kind === 'tds') return;
		this.busy.set(true);
		try {
			const { kind, period, stateCode } = r;
			const write = { ...this.payment(), stateCode };
			await sendOrBookOn(this.modals, (bookOn) =>
				firstValueFrom(this.gateway.payStatutory(kind, period, { ...write, ...(bookOn ? { bookOn } : {}) })),
			);
			this.notifier.showSuccess(this.transloco.translate('payroll_statutory_paid_saved'));
			await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.statutory });
			this.modal?.close();
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}

	async download(r: StatutoryReturn): Promise<void> {
		try {
			const file = await firstValueFrom(this.gateway.statutoryFile(r.kind, r.period, r.stateCode));
			saveBlob(file.fileName, new Blob([file.text], { type: 'text/plain;charset=utf-8' }));
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		}
	}

	open(template: TemplateRef<unknown>, r: StatutoryReturn): void {
		this.filing.set(r);
		this.reference.set('');
		this.filedOn.set('');
		this.modal = this.modals.open(template, { centered: true });
	}

	async markFiled(): Promise<void> {
		const r = this.filing();
		if (!r) return;
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.gateway.markFiled(r.kind, r.period, {
					reference: this.reference(),
					filedOn: this.filedOn(),
					stateCode: r.stateCode,
				}),
			);
			this.notifier.showSuccess(this.transloco.translate('payroll_statutory_marked'));
			await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.statutory });
			this.modal?.close();
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}

	/** NB-01: a payment recorded wrongly is undone here; its challan can then be recorded again. */
	async undoPayment(row: StatutoryReturn): Promise<void> {
		const reference = row.paymentReference;
		if (!reference || row.kind === 'tds') return;
		const done = await askUndo(this.modals, this.transloco, {
			title: 'undo_statutory_title',
			body: 'undo_statutory_body',
			params: { reference },
			act: (reason) =>
				firstValueFrom(
					this.gateway.undoStatutoryPayment(row.kind, row.period, {
						reason,
						reference,
						stateCode: row.stateCode ?? null,
					}),
				),
		});
		if (!done) return;
		await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.statutory });
		this.notifier.showSuccess(this.transloco.translate('undo_done'));
	}
}
