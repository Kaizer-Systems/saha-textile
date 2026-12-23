import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Option } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { COMMISSION_KEYS, CommissionGateway, commissionProblemKey } from '@core/commission/commission.gateway';
import { saveBlob, shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';

import { currentMonth } from './attendance-page';
import { monthChoices } from './attendance-words';
import { monthLabel } from './payroll-format';

import type { CommissionEntryStatus, CommissionStatementRow } from '@saha-textile/contracts';

type Filter = 'all' | CommissionEntryStatus;

/** The status pill of each standing, in the admin's own pill classes (picture d2). */
const PILL: Record<CommissionEntryStatus, string> = {
	onHold: 'pending',
	due: 'success',
	paid: 'success',
	takenBack: 'awaiting_for_approval',
};

/** Rupees to the paisa, as payroll keeps commission: "₹1,914.29", a minus line "−₹20.00" (English digits always). */
export function commissionMoney(amountINR: number): string {
	const text = Math.abs(amountINR).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
	return `${amountINR < 0 ? '−' : ''}₹${text}`;
}

/** The last day of a month, `YYYY-MM-DD`. */
export function monthEnd(month: string): string {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** A statement line that earned on a bill and was cut to nothing before it was paid (a return, a changed salesman). */
export function cutToNothing(row: Pick<CommissionStatementRow, 'kind' | 'amountINR' | 'earnedINR'>): boolean {
	return row.kind === 'earned' && row.amountINR === 0 && row.earnedINR > 0;
}

/**
 * Payroll › Sales commission (Salesman and commission brief, pictures d1 and d2; owner 23 Dec 2026): for a payroll
 * month, each person's commission earned this year, on hold, due in the month, paid and taken back, with totals; and
 * one person's statement, sale by sale, with the rule and version that worked each line out, its pay date, the
 * payroll month it reaches and where it stands. My commission (S12) is the signed-in employee's own statement. The
 * server shows only the people of the shops the reader reaches. While Sales commission is off the page says so;
 * commission already earned stays and is paid on its dates (R3-5, R3-6).
 */
@Component({
	selector: 'app-commission-page',
	imports: [NgTemplateOutlet, PageWrapper, RouterLink, Select2, TranslocoModule],
	templateUrl: './commission-page.html',
})
export class CommissionPage {
	private readonly gateway = inject(CommissionGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly notifier = inject(NotificationService);

	/** My commission: the reader's own statement, with no way to the others'. */
	readonly mine = this.route.snapshot.data['mine'] === true;
	readonly employeeId = toSignal(this.route.paramMap.pipe(map((p) => p.get('employeeId') ?? '')), {
		initialValue: '',
	});
	readonly month = toSignal(
		this.route.queryParamMap.pipe(
			map((q) => {
				const asked = q.get('month');
				return asked && /^\d{4}-\d{2}$/.test(asked) ? asked : currentMonth();
			}),
		),
		{ initialValue: currentMonth() },
	);
	/** A year back and two months ahead: what is on hold now reaches a later month. */
	readonly monthOptions = computed<Select2Option[]>(() => {
		const months = monthChoices(currentMonth(), 12, 2);
		const all = months.includes(this.month()) ? months : [this.month(), ...months];
		return all.map((value) => ({ value, label: this.monthWords(value) }));
	});
	readonly canSeeAll = computed(() => !this.mine && this.auth.permissions().includes('payroll.index'));
	readonly canOpenOrders = computed(() => this.auth.permissions().includes('order.index'));

	readonly list = injectQuery(() => ({
		queryKey: COMMISSION_KEYS.month(this.month()),
		queryFn: () => firstValueFrom(this.gateway.month(this.month())),
		enabled: !this.mine && !this.employeeId(),
	}));
	readonly one = injectQuery(() => ({
		queryKey: this.mine
			? COMMISSION_KEYS.mine(this.month())
			: COMMISSION_KEYS.statement(this.employeeId(), this.month()),
		queryFn: () =>
			firstValueFrom(
				this.mine ? this.gateway.mine(this.month()) : this.gateway.statement(this.employeeId(), this.month()),
			),
		enabled: this.mine || !!this.employeeId(),
		retry: false,
	}));
	/** Why the statement can't be shown, in words (a sign-in not tied to an employee, a shop out of reach). */
	readonly problemKey = computed(() =>
		this.one.isError() ? (commissionProblemKey(this.one.error()) ?? 'ship_err_general') : null,
	);

	readonly filter = signal<Filter>('all');
	readonly filters: Filter[] = ['all', 'onHold', 'due', 'paid', 'takenBack'];
	readonly rows = computed(() => {
		const rows = this.one.data()?.rows ?? [];
		const filter = this.filter();
		return filter === 'all' ? rows : rows.filter((row) => row.standing === filter);
	});
	readonly money = commissionMoney;
	readonly day = shortDate;
	readonly cutToNothing = cutToNothing;
	readonly pill = (standing: CommissionEntryStatus) => `status-${PILL[standing]}`;

	/** A file is being made: the Print buttons wait, so a second click makes no second file. */
	readonly printing = signal(false);

	/**
	 * Print (picture d1): the statement of everyone listed, each from a new page; Print statement (d2, My commission):
	 * this person's. Both on the active commission statement format (Settings › Document formats).
	 */
	async print(): Promise<void> {
		if (this.printing()) return;
		const month = this.month();
		const whole = !this.mine && !this.employeeId();
		this.printing.set(true);
		try {
			const file = whole
				? this.gateway.statementsPdf(month)
				: this.gateway.statementPdf(this.mine ? null : this.employeeId(), month);
			saveBlob(`commission-statement${whole ? 's' : ''}-${month}.pdf`, await firstValueFrom(file));
		} catch {
			this.notifier.showError(this.transloco.translate('payroll_problem_failed'));
		} finally {
			this.printing.set(false);
		}
	}

	monthWords(month: string): string {
		return monthLabel(month, this.transloco.getActiveLang());
	}

	/** The month alone, "May", for "Due in May". */
	monthOnly(month: string): string {
		return this.monthWords(month).replace(/\s*\d{4}$/, '');
	}

	monthEndDay(): string {
		return shortDate(monthEnd(this.month()));
	}

	setMonth(month: string): void {
		if (!month || month === this.month()) return;
		void this.router.navigate([], { relativeTo: this.route, queryParams: { month }, queryParamsHandling: 'merge' });
	}

	count(filter: Filter): number {
		const counts = this.one.data()?.counts;
		return counts ? counts[filter] : 0;
	}

	/** The Sale column: the bill's day, or for a minus line the day of the return that took it back. */
	saleDay(row: CommissionStatementRow): string {
		return shortDate(row.kind === 'takeBack' ? row.payDate : row.saleDate);
	}

	/** The Bill column: the tax invoice (the order's number on a bill without one), or the credit note of a minus line. */
	bill(row: CommissionStatementRow): string {
		return (
			(row.kind === 'takeBack' ? row.takesBack?.creditNoteNumber : null) ?? row.invoiceNumber ?? row.orderNumber
		);
	}

	/** The Item column: the piece; "…, returned 9 Apr" once a return cut it; "Return of TI/…" on a minus line. */
	item(row: CommissionStatementRow): string {
		const t = (key: string, params: Record<string, string>) => this.transloco.translate(key, params);
		const billNo = row.invoiceNumber ?? row.orderNumber;
		if (row.kind === 'takeBack')
			return t(
				row.takesBack?.reason === 'salesmanChanged' ? 'scm_item_salesman_changed_of' : 'scm_item_return_of',
				{
					bill: billNo,
				},
			);
		const cut = row.cuts.at(-1);
		if (!cut) return row.itemTitle;
		return t(cut.reason === 'return' ? 'scm_item_returned' : 'scm_item_salesman_changed', {
			item: row.itemTitle,
			date: shortDate(cut.at),
		});
	}

	/** The Rule column: "V1 · band 3 · 2.5% · 90 days"; a minus line says when what it takes back was paid. */
	rule(row: CommissionStatementRow): string {
		const t = (key: string, params?: Record<string, string>) => this.transloco.translate(key, params);
		if (row.kind === 'takeBack') {
			const paid = row.takesBack?.paidMonth;
			return paid ? t('scm_rule_paid_in', { month: this.monthOnly(paid) }) : '—';
		}
		const trace = row.trace;
		const parts: string[] = [];
		if (row.ruleSetVersion !== null) parts.push(`V${row.ruleSetVersion}`);
		if (trace?.band) parts.push(t('scm_rule_band', { band: String(trace.band) }));
		else if (trace?.otherwise) parts.push(t('scm_rule_otherwise'));
		if (trace?.result === 'percent' && trace.percent !== null) parts.push(`${trace.percent}%`);
		if (trace?.result === 'amount' && trace.unitAmountINR !== null)
			parts.push(commissionMoney(trace.unitAmountINR));
		if (trace?.delayDays) parts.push(t('scm_rule_days', { days: String(trace.delayDays) }));
		return parts.length ? parts.join(' · ') : row.ruleSetName || '—';
	}

	statusWords(row: CommissionStatementRow): string {
		return row.standing === 'due'
			? this.transloco.translate('scm_due_in', { month: this.monthOnly(this.month()) })
			: this.transloco.translate(`scm_standing_${row.standing}`);
	}

	filterWords(filter: Filter): string {
		const name =
			filter === 'due'
				? this.transloco.translate('scm_due_in', { month: this.monthOnly(this.month()) })
				: this.transloco.translate(filter === 'all' ? 'scm_filter_all' : `scm_standing_${filter}`);
		return `${name} (${this.count(filter)})`;
	}
}
