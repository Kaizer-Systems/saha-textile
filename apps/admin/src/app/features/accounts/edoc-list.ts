import { DecimalPipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { addDays, dayAfter, monthEnd, monthPlus, yearBefore } from '@saha-textile/core-domain/days';
import { istDay } from '@saha-textile/core-domain/purchasing';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { EDOC_KEYS, EDocsGateway } from '@core/edocs/edocs.gateway';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { EWayBillActionsView, ewbWhen } from '@shared/ui/ewb-actions/ewb-actions';
import { PeriodPicker } from '@shared/ui/period-picker/period-picker';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import type { DashboardPeriodQuery, EWayBillEnding } from '@saha-textile/contracts';

type Tab = 'active' | 'endsSoon' | 'ended' | 'cancelled';

/** The date range of a period choice (the shared period picker's presets), counted from today in India. */
export function periodRange(q: DashboardPeriodQuery, now = new Date()): { from?: string; to?: string } {
	const today = istDay(now);
	const month = today.slice(0, 7);
	const quarter = monthPlus(month, -((Number(month.slice(5)) - 1) % 3));
	switch (q.period) {
		case 'custom':
			return { from: q.from, to: q.to };
		case 'last_30_days':
			return { from: addDays(today, -29), to: today };
		case 'last_month':
			return { from: `${monthPlus(month, -1)}-01`, to: monthEnd(monthPlus(month, -1)) };
		case 'current_quarter':
			return { from: `${quarter}-01`, to: today };
		case 'last_quarter':
			return { from: `${monthPlus(quarter, -3)}-01`, to: monthEnd(monthPlus(quarter, -1)) };
		default:
			return { from: dayAfter(yearBefore(today)), to: today };
	}
}

/**
 * Accounts › E-invoices and Accounts › E-way bills (accounts brief addendum 2, EI12–EI13; AE1–AE9 approved
 * 2026-11-23): every IRN or e-way bill, how it was made, with the period and a search. "Needed" and
 * "Failed" arrive with the tax invoices issued at dispatch (D1), which they count from.
 */
@Component({
	selector: 'app-edoc-list',
	imports: [
		WholeNumbersPipe,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		PeriodPicker,
		AdminDatePipe,
		DecimalPipe,
		EWayBillActionsView,
		ReadFailed,
	],
	templateUrl: './edoc-list.html',
})
export class EDocListPage {
	private readonly gateway = inject(EDocsGateway);
	readonly kind = toSignal(
		inject(ActivatedRoute).data.pipe(map((d) => (d['kind'] as 'eInvoice' | 'eWayBill') ?? 'eInvoice')),
		{
			initialValue: 'eInvoice' as const,
		},
	);
	readonly tab = signal<Tab>('active');
	readonly search = signal('');
	readonly range = signal<{ from?: string; to?: string }>(periodRange({ period: 'last_12_months' }));
	readonly page = signal(1);
	readonly tabs = computed<Tab[]>(() =>
		this.kind() === 'eInvoice' ? ['active', 'cancelled'] : ['active', 'endsSoon', 'ended', 'cancelled'],
	);

	readonly query = injectQuery(() => ({
		queryKey: [...EDOC_KEYS.documents(this.kind()), this.tab(), this.search(), this.range(), this.page()],
		queryFn: () =>
			firstValueFrom(
				this.gateway.documents({
					kind: this.kind(),
					status: this.tab() === 'cancelled' ? 'cancelled' : 'active',
					// E-way bills' Active, Ends within a day and Ended are split by the server, so each pages correctly.
					...(this.kind() === 'eWayBill' && this.tab() !== 'cancelled'
						? { validity: this.tab() === 'active' ? 'current' : this.tab() }
						: {}),
					...this.range(),
					...(this.search().trim() ? { q: this.search().trim() } : {}),
					page: this.page(),
				}),
			),
	}));

	/** EW5: bills ending soon, or just ended, whose goods are still on their way; each warning offers Extend. */
	readonly endingQuery = injectQuery(() => ({
		queryKey: EDOC_KEYS.ewbEnding,
		queryFn: () => firstValueFrom(this.gateway.eWayBillsEnding()),
		enabled: this.kind() === 'eWayBill',
	}));
	readonly ending = computed(() => (this.kind() === 'eWayBill' ? (this.endingQuery.data() ?? []) : []));
	readonly when = ewbWhen;

	/** Ended already, but still within the 8 hours it can be extended. */
	ended(e: EWayBillEnding): boolean {
		return !!e.document.validUntil && Date.parse(e.document.validUntil) <= Date.now();
	}

	/** After an Extend from a warning, the warnings and the list read again. */
	refresh(): void {
		void this.endingQuery.refetch();
		void this.query.refetch();
	}

	readonly rows = computed(() => this.query.data()?.rows ?? []);
	readonly pages = computed(() => Math.max(1, Math.ceil((this.query.data()?.total ?? 0) / 25)));

	setTab(tab: Tab): void {
		this.tab.set(tab);
		this.page.set(1);
	}

	setPeriod(q: DashboardPeriodQuery): void {
		this.range.set(periodRange(q));
		this.page.set(1);
	}

	shortIrn(irn: string | null): string {
		return irn ? `${irn.slice(0, 4)}…${irn.slice(-4)}` : '—';
	}
}
