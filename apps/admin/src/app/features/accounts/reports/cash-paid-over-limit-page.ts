import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router, RouterLink, type Params } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { financialYearMonths } from '@saha-textile/core-domain/payroll-rules';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { escapeHtml, shortDate } from '@core/purchasing/purchasing-format';
import { rupees } from '@features/accounts/ledger-helpers';
import { monthLabel } from '@features/payroll/payroll-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { Table } from '@shared/ui/table/table';

import { openingYear, yearChoices } from '../year-close-page';

import type { IBaseRow, ITableConfig } from '@data-access/interfaces/table.interface';
import type { CashPaidOverLimitReport } from '@saha-textile/contracts';

type Payment = CashPaidOverLimitReport['rows'][number]['payments'][number];
/** A page and what it opens on. */
interface Opens {
	path: string[];
	query?: Params;
}
type PaymentRow = IBaseRow & {
	opens: Opens;
	payee: string;
	date: string;
	dayTotal: string;
	payment: string;
	amount: string;
	answer: string;
	by: string;
};

/**
 * Where each kind of payment is seen: its bill, its voucher, the list of petty expenses, the claim, the month's payroll
 * (for a bonus, the last month of its year, whose page has the bonus card), or the person's advances.
 */
const OPENS: Record<Payment['kind'], (payment: Payment) => Opens> = {
	supplierBill: ({ id }) => ({ path: ['/purchase-entries', id] }),
	paymentVoucher: ({ id }) => ({ path: ['/accounts/payment-vouchers', id] }),
	pettyExpense: () => ({ path: ['/cash/petty'] }),
	expenseClaim: ({ id }) => ({ path: ['/cash/claims', id] }),
	payroll: ({ id }) => ({ path: ['/payroll/runs'], query: { month: id } }),
	bonus: ({ what }) => ({
		path: ['/payroll/runs'],
		query: { month: financialYearMonths(what).at(-1) },
	}),
	staffAdvance: ({ id }) => ({ path: ['/payroll/advances', id] }),
};

/**
 * Accounts › Reports › Cash paid above the limit (audit A-70), for the CA: every person paid more cash in a day than
 * the income-tax limit of that day, each payment with its answer (an exception, or paid anyway and not deductible), who
 * gave it and when. Built like Form 3CD quantities: the shared table (cards below desktop width), the theme dropdown
 * and the pages' alert lines.
 */
@Component({
	selector: 'app-cash-paid-over-limit-page',
	imports: [PageWrapper, TranslocoModule, RouterLink, Select2, Table],
	templateUrl: './cash-paid-over-limit-page.html',
})
export class CashPaidOverLimitPage {
	private readonly gateway = inject(ReportsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly router = inject(Router);
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	readonly day = shortDate;
	readonly inr = (value: number) => rupees(Math.round(value * 100));
	/** The books years offered, as Close the year offers them; the page opens on the last one ended. */
	readonly years = yearChoices();
	readonly yearOptions: Select2Data = this.years.map((year) => ({ value: year, label: year }));
	readonly year = signal(openingYear(this.years));
	readonly report = injectQuery(() => ({
		queryKey: REPORT_KEYS.cashPaidOverLimit(this.year()),
		queryFn: () => firstValueFrom(this.gateway.cashPaidOverLimit(this.year())),
	}));

	pickYear(event: Select2UpdateEvent): void {
		const year = String(event.value ?? '');
		if (this.years.includes(year)) this.year.set(year);
	}

	open(row: PaymentRow): void {
		void this.router.navigate(row.opens.path, { queryParams: row.opens.query });
	}

	private answerText(payment: Payment): string {
		if (payment.answer === 'exception') return payment.exception ?? '';
		return this.transloco.translate(
			payment.answer === 'not_deductible' ? 'cash_not_deductible' : 'cash_paid_not_answered',
		);
	}

	/** What a payment was for: the bill or expense's own words, or the salary's month, the bonus's year, an advance. */
	private whatText({ kind, what }: Payment): string {
		if (kind === 'payroll')
			return this.transloco.translate('cash_paid_salary', { month: monthLabel(what, this.lang()) });
		if (kind === 'bonus') return this.transloco.translate('cash_paid_bonus', { year: what });
		if (kind !== 'staffAdvance') return what;
		return [this.transloco.translate('cash_paid_staff_advance'), what].filter(Boolean).join(' · ');
	}

	readonly table = computed<ITableConfig<PaymentRow>>(() => {
		this.lang();
		const words = (key: string, params: Record<string, string> = {}) => this.transloco.translate(key, params);
		const lines = (...parts: (string | null)[]) =>
			parts
				.filter((part): part is string => !!part)
				.map(escapeHtml)
				.join('<br>');
		const rows = (this.report.data()?.rows ?? []).flatMap((row, person) =>
			row.payments.map((payment, i) => ({
				// A payment has no key of its own here: one bonus or one month's pay went to several people.
				id: `${person}:${i}`,
				opens: OPENS[payment.kind](payment),
				payee: lines(row.payee, row.pan),
				date: this.day(row.day),
				dayTotal: lines(this.inr(row.paidINR), words('cash_paid_limit_was', { limit: this.inr(row.limitINR) })),
				payment: lines(
					payment.number,
					this.whatText(payment),
					payment.asset ? words('cash_paid_for_asset') : null,
				),
				amount: this.inr(payment.amountINR),
				answer: escapeHtml(this.answerText(payment)),
				by: lines(payment.answeredBy, payment.answeredAt ? this.day(payment.answeredAt) : null) || '—',
			})),
		);
		return {
			// Columns sized to what they hold; below desktop width each payment is a small card.
			columns: [
				{ title: 'cash_paid_to', dataField: 'payee', holds: 'name', html: true },
				{ title: 'date', dataField: 'date', holds: 'date' },
				{ title: 'cash_paid_that_day', dataField: 'dayTotal', holds: 'money', align: 'end', html: true },
				{ title: 'cash_paid_payment', dataField: 'payment', holds: 'text', html: true },
				{ title: 'amount', dataField: 'amount', holds: 'money', align: 'end' },
				{ title: 'cash_paid_answer', dataField: 'answer', holds: 'text', html: true },
				{ title: 'cash_paid_answered_by', dataField: 'by', holds: 'person', html: true },
			],
			data: rows,
			total: rows.length,
		};
	});
}
