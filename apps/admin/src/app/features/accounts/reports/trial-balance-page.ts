import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { downloadCsv, shortDate } from '@core/purchasing/purchasing-format';
import { unreadOf } from '@core/state/opened-record';
import { chartTree, rupees, type ChartNode } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { indent } from './statement-page';

import type { ChartOfAccounts } from '@saha-textile/contracts';

export interface TrialRow {
	name: string;
	depth: number;
	debitPaise: number;
	creditPaise: number;
}

/**
 * U4's rows: each top group's balance (debit positive), or at ledger level every ledger with a balance under its group.
 * A balance goes in Debit when positive, Credit when negative; zero balances are left out.
 */
export function trialRows(
	chart: ChartOfAccounts,
	balances: Readonly<Record<string, number>>,
	level: 'group' | 'ledger',
): TrialRow[] {
	const side = (paise: number) => ({ debitPaise: Math.max(0, paise), creditPaise: Math.max(0, -paise) });
	const rows: TrialRow[] = [];
	const walk = (nodes: ChartNode[], depth: number) => {
		for (const node of nodes) {
			if (!node.balancePaise && level === 'group') continue;
			if (level === 'group') {
				rows.push({ name: node.group.name, depth, ...side(node.balancePaise) });
				continue;
			}
			const ledgers = node.ledgers.filter((l) => l.balancePaise);
			if (!ledgers.length && !node.groups.some((g) => g.balancePaise)) continue;
			rows.push({ name: node.group.name, depth, debitPaise: 0, creditPaise: 0 });
			for (const l of ledgers) rows.push({ name: l.ledger.name, depth: depth + 1, ...side(l.balancePaise) });
			walk(node.groups, depth + 1);
		}
	};
	walk(chartTree(chart, balances), 0);
	return rows;
}

/** Trial balance (accounts brief U4): group level, or every ledger under its group, as at a day; debits equal credits. */
@Component({
	selector: 'app-trial-balance-page',
	imports: [DateBox, PageWrapper, ReadFailed, TranslocoModule, ExportMenu, Select2, Select2OptionDirective],
	templateUrl: './trial-balance-page.html',
})
export class TrialBalancePage {
	private readonly ledger = inject(LedgerGateway);
	private readonly transloco = inject(TranslocoService);

	readonly indent = indent;
	readonly money = (paise: number) => (paise ? rupees(paise) : '');
	readonly asAt = signal(todayInIndia());
	readonly level = signal<'group' | 'ledger'>('group');
	readonly chart = injectQuery(() => ({
		queryKey: LEDGER_KEYS.chart,
		queryFn: () => firstValueFrom(this.ledger.chart()),
	}));
	/** V-18: the year's figures, earlier years' profit carried, and a year's last day read before its closing. */
	readonly balances = injectQuery(() => ({
		queryKey: LEDGER_KEYS.trialBalance(this.asAt()),
		queryFn: () => firstValueFrom(this.ledger.trialBalance(this.asAt())),
		enabled: /^\d{4}-\d{2}-\d{2}$/.test(this.asAt()),
	}));
	/** The accounts or their balances couldn't be read: without both there are no rows. */
	readonly unread = computed(() => unreadOf(this.chart, this.balances));
	readonly rows = computed(() => {
		const chart = this.chart.data();
		const balances = this.balances.data()?.balances;
		return chart && balances ? trialRows(chart, balances, this.level()) : [];
	});
	readonly totals = computed(() =>
		this.rows().reduce((sum, r) => ({ debit: sum.debit + r.debitPaise, credit: sum.credit + r.creditPaise }), {
			debit: 0,
			credit: 0,
		}),
	);

	day(date: string): string {
		return shortDate(date);
	}

	/** EX1: the trial balance as the screen shows it, for the Export menu. */
	readonly exportSource = (): ExportSource => ({
		fileName: `trial-balance-${this.asAt()}`,
		title: this.transloco.translate('trial_balance_as_at', { date: this.asAt() }),
		header: ['', this.transloco.translate('accounts_debit'), this.transloco.translate('accounts_credit')],
		rows: this.rows().map((r) => [
			`${'  '.repeat(r.depth)}${r.name}`,
			r.debitPaise / 100 || null,
			r.creditPaise / 100 || null,
		]),
		kinds: { 1: 'money', 2: 'money' },
		area: 'accounts',
		whole: true,
	});

	download(): void {
		downloadCsv(
			`trial-balance_${this.asAt()}.csv`,
			['', this.transloco.translate('accounts_debit'), this.transloco.translate('accounts_credit')],
			this.rows().map((r) => [
				`${'  '.repeat(r.depth)}${r.name}`,
				r.debitPaise / 100 || null,
				r.creditPaise / 100 || null,
			]),
		);
	}
}
