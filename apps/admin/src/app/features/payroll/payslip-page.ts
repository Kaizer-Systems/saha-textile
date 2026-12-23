import { Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { PAYROLL_KEYS, PayrollGateway } from '@core/accounts/payroll.gateway';
import { apiProblem, saveBlob, shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';

import { monthLabel } from './payroll-format';

import type { CommissionEarningCounts, PayslipCommissionSales } from '@saha-textile/contracts';

/**
 * A payslip (accounts brief S6): earnings for the days worked, deductions with the wages PF was worked out on and which
 * advance recovery this is, the net pay in words, where it was paid, and the rule versions used, so a reprint never
 * changes. Printed on the active payslip format (Settings › Document formats, brief 25 PS4). The month's Sales
 * commission is one of the earnings, a take-back with no commission to take it from is one of the deductions, and a
 * note says what is still on hold for later months (Salesman and commission brief, picture d3).
 */
@Component({
	selector: 'app-payslip-page',
	imports: [PageWrapper, TranslocoModule, RouterLink],
	templateUrl: './payslip-page.html',
})
export class PayslipPage {
	private readonly gateway = inject(PayrollGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly route = inject(ActivatedRoute);
	private readonly notifier = inject(NotificationService);

	readonly month = toSignal(this.route.paramMap.pipe(map((p) => p.get('month') ?? '')), { initialValue: '' });
	readonly employeeId = toSignal(this.route.paramMap.pipe(map((p) => p.get('employeeId') ?? '')), {
		initialValue: '',
	});
	readonly money = rupees;
	readonly payslip = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.payslip(this.month(), this.employeeId()),
		queryFn: () => firstValueFrom(this.gateway.payslip(this.month(), this.employeeId())),
		enabled: !!this.month() && !!this.employeeId(),
	}));
	readonly monthText = computed(() => monthLabel(this.month(), this.transloco.getActiveLang()));

	day(date: string | null): string {
		return shortDate(date);
	}

	/** Sales commission still on hold, month by month: "₹1,666.67 (June 2026), ₹247.62 (July 2026)". */
	onHoldWords(parts: ReadonlyArray<{ month: string; paise: number }>): string {
		const lang = this.transloco.getActiveLang();
		return parts.map((part) => `${rupees(part.paise)} (${monthLabel(part.month, lang)})`).join(', ');
	}

	/** "2 Feb" from a day: the admin's short date without its year. */
	private dayMonth(day: string): string {
		return shortDate(day).replace(/\s*\d{4}$/, '');
	}

	/** "a, b and c" in the reader's language. */
	private listed(parts: readonly string[]): string {
		if (parts.length < 2) return parts.join('');
		return this.transloco.translate('payroll_commission_list_and', {
			first: parts.slice(0, -1).join(', '),
			last: parts[parts.length - 1] as string,
		});
	}

	/**
	 * Picture d3's small line under Sales commission: "Sales of 2 Feb and 14 Mar (paid after 90 and 60 days), less
	 * ₹20.00 taken back for a return". Up to three sale days (or waits) are each named; more read as first to last.
	 */
	salesWords(sales: PayslipCommissionSales): string {
		const t = (key: string, params?: Record<string, string>) => this.transloco.translate(key, params);
		const days = sales.saleDays.map((day) => this.dayMonth(day));
		const waits = [...sales.waitDays].map(String);
		const few = 3;
		const parts: string[] = [];
		if (days.length > few)
			parts.push(
				t('payroll_commission_sales_range', { from: days[0] as string, to: days[days.length - 1] as string }),
			);
		else if (days.length) parts.push(t('payroll_commission_sales_of', { days: this.listed(days) }));
		if (waits.length > few) {
			const sorted = [...sales.waitDays].sort((a, b) => a - b);
			parts.push(
				`(${t('payroll_commission_paid_after_range', { from: String(sorted[0]), to: String(sorted[sorted.length - 1]) })})`,
			);
		} else if (waits.length) parts.push(`(${t('payroll_commission_paid_after', { days: this.listed(waits) })})`);
		const line = parts.join(' ');
		if (!sales.takenBackPaise) return line;
		const { returns, salesmanChanges } = sales.takenBackFor;
		const why =
			returns && salesmanChanges ? 'both' : salesmanChanges ? 'salesman' : returns > 1 ? 'returns' : 'return';
		const less = t(`payroll_commission_less_${why}`, {
			amount: rupees(sales.takenBackPaise),
			count: String(returns),
		});
		return line ? `${line}, ${less}` : less;
	}

	/**
	 * Picture d3's note, its second sentence: "Commission is salary: TDS is worked on it with the rest; it is not
	 * counted in PF wages or bonus wages", said from how the run's payroll rules counted it, never from words fixed here.
	 */
	countsWords(counts: CommissionEarningCounts): string {
		const t = (key: string, params?: Record<string, string>) => this.transloco.translate(key, params);
		const wages =
			counts.pfWages && counts.bonusWages ? 'both' : counts.pfWages ? 'pf' : counts.bonusWages ? 'bonus' : 'none';
		return t('payroll_commission_counts', {
			tds: t(counts.tds ? 'payroll_commission_tds_yes' : 'payroll_commission_tds_no'),
			wages: t(`payroll_commission_wages_${wages}`),
		});
	}

	/** The payslip's PDF; a refusal (no active payslip format, the run gone) is named, as the run page names it. */
	async print(): Promise<void> {
		try {
			const blob = await firstValueFrom(this.gateway.payslipsPdf(this.month(), this.employeeId()));
			saveBlob(`payslip-${this.month()}.pdf`, blob);
		} catch (error) {
			this.notifier.showError(this.transloco.translate(`payroll_problem_${apiProblem(error, 'failed')}`));
		}
	}
}
